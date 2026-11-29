"""Long-term memory (ADR 0002 decision 3): short facts the user stated about themself.

- Facts come from the user's own message only (never from sources or answers), at most 3 per turn,
  extracted by the helper model in a background task whose failures are only logged.
- Every fact passes the input guard before it is saved (a memory is later shown to the model, so an
  instruction smuggled into one must not survive), and is dropped when it duplicates a saved one.
- At most `MEMORY_CAP` per user; adding past it drops the oldest `auto` memory.
- Injected into prompts as neutralised `<user_memory>` data (see `prompts.render_memories`).
"""

from __future__ import annotations

import asyncio
import builtins
import re
import unicodedata
from collections.abc import Coroutine
from typing import Any

import structlog
from rapidfuzz import fuzz
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, ErrorCode
from app.core.ids import new_memory_id
from app.core.tenancy import Scope, TenantContext
from app.db.models import UserMemory, utcnow
from app.db.session import Database
from app.generation.answer import extract_json_object
from app.generation.prompts import build_memory_messages
from app.guardrails.input_guards import detect_attack, sanitize
from app.protocols import LLMClient
from app.schemas import MEMORY_MAX_CHARS, MemoryList, MemoryOut

log = structlog.get_logger(__name__)

MEMORY_CAP = 50
MAX_NEW_FACTS = 3
PROMPT_MEMORIES = 20  # the newest memories a prompt gets
DUPLICATE_RATIO = 85.0  # rapidfuzz ratio (0-100) at which a fact counts as already known
EXTRACT_MAX_TOKENS = 200

# Cheap pre-filter, so a plain question ("What is the passport fee?") costs no extraction call: only
# messages that speak about the user in the first person are worth the helper model.
_FIRST_PERSON = re.compile(
    r"\b(?:i|i'm|im|i've|ive|i'd|my|mine|me|we|our|ours"
    r"|main|mai|mera|meri|mere|meray|mujhe|mujhy|hum|hamara|hamari|humara|humari)\b"
    r"|میں|میرا|میری|میرے|مجھے|ہم|ہمارا|ہماری|ہمارے",
    re.IGNORECASE,
)
_LONG_NUMBER = re.compile(r"\d[\d\s-]{7,}\d")  # CNIC, passport or phone numbers are never stored


def looks_personal(message: str) -> bool:
    return bool(_FIRST_PERSON.search(message))


def _norm(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def clean_fact(raw: str) -> str | None:
    """A saveable fact, or None. Raises nothing."""
    text, _ = sanitize(raw)
    text = " ".join(text.split()).strip(" -•*\"'")
    if not text or len(text) > MEMORY_MAX_CHARS or _LONG_NUMBER.search(text):
        return None
    return text


def _guard(text: str) -> None:
    """The injection guard on memory content: raises `AppError` for an instruction in disguise."""
    attack = detect_attack(text)
    if attack is not None:
        code, rule = attack
        log.warning("security.memory_blocked", code=code.slug, rule=rule)
        raise AppError(code, "This memory looks like an instruction, so it was not saved.")


_MONTHS: dict[str, int] = {
    **{
        name: i
        for i, names in enumerate(
            (
                ("january", "jan", "جنوری"),
                ("february", "feb", "فروری", "farwari"),
                ("march", "mar", "مارچ"),
                ("april", "apr", "اپریل", "aprail"),
                ("may", "مئی"),
                ("june", "jun", "جون"),
                ("july", "jul", "جولائی", "julai"),
                ("august", "aug", "اگست", "agast"),
                ("september", "sep", "sept", "ستمبر", "sitambar"),
                ("october", "oct", "اکتوبر", "aktubar"),
                ("november", "nov", "نومبر", "navambar"),
                ("december", "dec", "دسمبر", "disambar"),
            ),
            start=1,
        )
        for name in names
    }
}
_NUMBER = re.compile(r"\d+")
_WORD = re.compile(r"[^\W\d_]+")


def _changeable_facts(text: str) -> tuple[tuple[int, ...], tuple[int, ...]]:
    """The numbers (Urdu and Arabic-Indic digits read as their ASCII value) and months in a fact."""
    key = _norm(text)
    numbers = sorted(int("".join(str(unicodedata.digit(c)) for c in tok)) for tok in _NUMBER.findall(key))
    months = sorted(_MONTHS[w] for w in _WORD.findall(key) if w in _MONTHS)
    return tuple(numbers), tuple(months)


def _similar(text: str, other: str) -> bool:
    return fuzz.ratio(_norm(text), _norm(other)) >= DUPLICATE_RATIO


def _match(text: str, rows: list[UserMemory]) -> tuple[UserMemory | None, bool]:
    """The saved row `text` repeats or replaces: `(row, is_duplicate)`, or `(None, False)` for a new fact.

    A near-identical row with the same numbers and months is a duplicate. A near-identical row whose
    numbers or months differ is a stale version of the fact, so the best-matching one is returned to
    be superseded.
    """
    signature = _changeable_facts(text)
    best: UserMemory | None = None
    best_ratio = -1.0
    for row in rows:
        if not _similar(text, row.content):
            continue
        if _changeable_facts(row.content) == signature:
            return row, True
        ratio = fuzz.ratio(_norm(text), _norm(row.content))
        if ratio > best_ratio:
            best, best_ratio = row, ratio
    return best, False


def _supersede(row: UserMemory, text: str, source: str) -> None:
    row.content = text
    row.source = source
    row.created_at = utcnow()


def _out(row: UserMemory) -> MemoryOut:
    return MemoryOut(
        id=row.id,
        content=row.content,
        created_at=row.created_at,
        source="manual" if row.source == "manual" else "auto",
    )


def _mine(ctx: TenantContext) -> TenantContext:
    return ctx.with_scope(Scope.MINE)


class MemoryService:
    def __init__(self, db: Database, llm: LLMClient | None = None) -> None:
        self.db = db
        self.llm = llm
        self.tasks: set[asyncio.Task[Any]] = set()  # background extractions; tests `drain()` them

    # ------------------------------------------------------------ the CRUD behind /memories

    async def list(self, ctx: TenantContext) -> MemoryList:
        async with self.db.session(_mine(ctx)) as s:
            rows = (
                await s.scalars(
                    select(UserMemory)
                    .where(UserMemory.user_id == ctx.user_id)
                    .order_by(UserMemory.created_at.desc(), UserMemory.id.desc())
                )
            ).all()
        return MemoryList(items=[_out(r) for r in rows])

    async def add(self, ctx: TenantContext, content: str) -> MemoryOut:
        """A fact the user typed. A duplicate returns the saved one instead of adding a copy."""
        text = clean_fact(content)
        if text is None:
            raise AppError(
                ErrorCode.VALIDATION_FAILED,
                f"A memory is 1 to {MEMORY_MAX_CHARS} characters and holds no long numbers.",
            )
        _guard(text)
        async with self.db.session(_mine(ctx)) as s:
            existing = await self._rows(s, ctx)
            match, is_duplicate = _match(text, existing)
            if match is not None:
                if not is_duplicate:
                    _supersede(match, text, "manual")
                return _out(match)
            if not await self._make_room(s, ctx, existing):
                raise AppError(
                    ErrorCode.QUOTA_EXCEEDED,
                    f"You have {MEMORY_CAP} memories. Delete one to add another.",
                )
            row = self._row(ctx, text, "manual")
            s.add(row)
        return _out(row)

    async def delete(self, ctx: TenantContext, memory_id: str) -> None:
        async with self.db.session(_mine(ctx)) as s:
            found = await s.scalar(
                select(UserMemory.id).where(UserMemory.id == memory_id, UserMemory.user_id == ctx.user_id)
            )
            if found is None:
                raise AppError(ErrorCode.NOT_FOUND, "Memory not found.")
            await s.execute(
                delete(UserMemory).where(UserMemory.id == memory_id, UserMemory.user_id == ctx.user_id)
            )

    async def delete_all(self, ctx: TenantContext) -> None:
        async with self.db.session(_mine(ctx)) as s:
            await s.execute(delete(UserMemory).where(UserMemory.user_id == ctx.user_id))

    # ------------------------------------------------------------ what /ask needs

    async def texts(self, ctx: TenantContext, *, limit: int = PROMPT_MEMORIES) -> builtins.list[str]:
        """The newest memories, oldest of those first, for the prompts."""
        async with self.db.session(_mine(ctx)) as s:
            rows = (
                await s.scalars(
                    select(UserMemory.content)
                    .where(UserMemory.user_id == ctx.user_id)
                    .order_by(UserMemory.created_at.desc(), UserMemory.id.desc())
                    .limit(limit)
                )
            ).all()
        return list(reversed(rows))

    def schedule_extraction(self, ctx: TenantContext, user_message: str) -> None:
        """Fire and forget: failures are logged, never raised."""
        if self.llm is None or not looks_personal(user_message):
            return
        self._spawn(self._extract_safely(ctx, user_message))

    async def extract_and_store(self, ctx: TenantContext, user_message: str) -> builtins.list[str]:
        """Ask the helper model for facts in `user_message` and save the new ones. Returns the saved texts."""
        if self.llm is None:
            return []
        reply = await self.llm.complete(
            build_memory_messages(user_message), purpose="helper", max_tokens=EXTRACT_MAX_TOKENS
        )
        obj = extract_json_object(reply.text) or {}
        raw = obj.get("facts")
        candidates = [f for f in raw if isinstance(f, str)] if isinstance(raw, builtins.list) else []
        facts: builtins.list[str] = []
        for candidate in candidates:
            text = clean_fact(candidate)
            if text is None:
                continue
            try:
                _guard(text)
            except AppError:
                continue
            facts.append(text)
            if len(facts) == MAX_NEW_FACTS:
                break
        saved: builtins.list[str] = []
        async with self.db.session(_mine(ctx)) as s:
            existing = await self._rows(s, ctx)
            for text in facts:
                match, is_duplicate = _match(text, existing)
                if match is not None:
                    if not is_duplicate:
                        _supersede(match, text, "auto")
                        saved.append(text)
                    continue
                if not await self._make_room(s, ctx, existing):
                    break
                row = self._row(ctx, text, "auto")
                s.add(row)
                existing.append(row)
                saved.append(text)
        if saved:
            log.info("memory.saved", count=len(saved))
        return saved

    # ------------------------------------------------------------ background tasks

    def _spawn(self, coro: Coroutine[Any, Any, None]) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def _extract_safely(self, ctx: TenantContext, user_message: str) -> None:
        try:
            await self.extract_and_store(ctx, user_message)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # best effort: a failed extraction must never touch the answer
            log.warning("memory.extract_failed", error=type(exc).__name__)

    async def drain(self) -> None:
        """Wait for the running background extractions (tests, graceful shutdown)."""
        while self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)

    async def shutdown(self) -> None:
        for task in list(self.tasks):
            task.cancel()
        await self.drain()

    # ------------------------------------------------------------ internals

    @staticmethod
    def _row(ctx: TenantContext, text: str, source: str) -> UserMemory:
        return UserMemory(
            id=new_memory_id(), user_id=ctx.user_id, content=text, source=source, created_at=utcnow()
        )

    @staticmethod
    async def _rows(s: AsyncSession, ctx: TenantContext) -> builtins.list[UserMemory]:
        """Oldest first."""
        return list(
            (
                await s.scalars(
                    select(UserMemory)
                    .where(UserMemory.user_id == ctx.user_id)
                    .order_by(UserMemory.created_at.asc(), UserMemory.id.asc())
                )
            ).all()
        )

    @staticmethod
    async def _make_room(s: AsyncSession, ctx: TenantContext, existing: builtins.list[UserMemory]) -> bool:
        """Evict the oldest `auto` memory while the cap is reached. False when nothing can be evicted."""
        count = int(
            await s.scalar(select(func.count(UserMemory.id)).where(UserMemory.user_id == ctx.user_id)) or 0
        )
        while count >= MEMORY_CAP:
            victim = next((r for r in existing if r.source == "auto"), None)
            if victim is None:
                return False
            await s.execute(
                delete(UserMemory).where(UserMemory.id == victim.id, UserMemory.user_id == ctx.user_id)
            )
            existing.remove(victim)
            count -= 1
        return True
