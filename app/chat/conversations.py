"""Saved chats (ADR 0002 decision 2): conversations and their messages, owned rows per user.

Every query is scoped to the caller twice: by the session's tenant filter and by an explicit
`user_id ==` condition. Another user's conversation id is a 404, exactly like a missing one.

The question and answer text stored here is personal data. `RequestLog` still never holds it.
"""

from __future__ import annotations

import base64
import binascii
import builtins
from datetime import datetime, timedelta

import structlog
from pydantic import ValidationError
from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, ErrorCode
from app.core.ids import new_conversation_id, new_message_id
from app.core.tenancy import Scope, TenantContext
from app.db.models import ChatMessage, Conversation, utcnow
from app.db.session import Database
from app.generation.prompts import HistoryTurn
from app.guardrails.input_guards import sanitize
from app.schemas import (
    AskResponse,
    ChatMessageOut,
    ConversationDetail,
    ConversationOut,
    Page,
)

log = structlog.get_logger(__name__)

DEFAULT_TITLE = "New chat"
TITLE_MAX_CHARS = 60  # an automatic title: the first question, truncated
HISTORY_MESSAGES = 6  # how many earlier messages a follow-up sees


def title_from_question(question: str) -> str:
    text, _ = sanitize(question)
    text = " ".join(text.split())
    if not text:
        return DEFAULT_TITLE
    return text if len(text) <= TITLE_MAX_CHARS else text[: TITLE_MAX_CHARS - 1].rstrip() + "…"


MAX_CURSOR_OFFSET = 1_000_000  # a larger offset is malformed (and would overflow the DB integer)


def encode_cursor(offset: int) -> str:
    return base64.urlsafe_b64encode(f"o:{offset}".encode()).decode().rstrip("=")


def decode_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        prefix, _, value = raw.partition(":")
        offset = int(value)
        if prefix != "o" or not 0 <= offset <= MAX_CURSOR_OFFSET:
            raise ValueError(cursor)
        return offset
    except (ValueError, binascii.Error, UnicodeDecodeError):
        raise AppError(ErrorCode.VALIDATION_FAILED, "Invalid cursor.") from None


def _title_match(q: str | None) -> ColumnElement[bool] | None:
    """A case-insensitive substring match on the title; `%` and `_` in `q` are literal.

    SQLite's LOWER() and LIKE only fold ASCII, so an ASCII query is matched through LOWER() and any other
    query (Urdu has no case) goes through a plain LIKE.
    """
    text = (q or "").strip()
    if not text:
        return None
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    if text.isascii():
        return func.lower(Conversation.title).like(f"%{escaped.lower()}%", escape="\\")
    return Conversation.title.like(f"%{escaped}%", escape="\\")


def _mine(ctx: TenantContext) -> TenantContext:
    """Chats are never public: the readable set is the caller alone, whatever the ask scope was."""
    return ctx.with_scope(Scope.MINE)


def _not_found() -> AppError:
    return AppError(ErrorCode.NOT_FOUND, "Conversation not found.")


def _out(row: Conversation, count: int) -> ConversationOut:
    return ConversationOut(
        id=row.id,
        title=row.title,
        created_at=row.created_at,
        updated_at=row.updated_at,
        message_count=count,
    )


def _message_out(row: ChatMessage) -> ChatMessageOut:
    response: AskResponse | None = None
    if row.response is not None:
        try:
            response = AskResponse.model_validate(row.response)
        except ValidationError:  # a stored answer from an older schema: show the text only
            log.warning("chat.stored_response_invalid", message_id=row.id)
    return ChatMessageOut(
        id=row.id,
        role="assistant" if row.role == "assistant" else "user",
        content=row.content,
        created_at=row.created_at,
        response=response,
    )


class ConversationService:
    def __init__(self, db: Database) -> None:
        self.db = db

    # ------------------------------------------------------------ the CRUD behind /conversations

    async def list(
        self, ctx: TenantContext, *, limit: int, cursor: str | None, q: str | None = None
    ) -> Page[ConversationOut]:
        offset = decode_cursor(cursor)
        count = (
            select(func.count(ChatMessage.id))
            .where(ChatMessage.conversation_id == Conversation.id)
            .correlate(Conversation)
            .scalar_subquery()
        )
        stmt = select(Conversation, count).where(Conversation.user_id == ctx.user_id)
        if (condition := _title_match(q)) is not None:
            stmt = stmt.where(condition)
        stmt = (
            stmt.order_by(Conversation.updated_at.desc(), Conversation.id.desc())
            .offset(offset)
            .limit(limit + 1)
        )
        async with self.db.session(_mine(ctx)) as s:
            rows = (await s.execute(stmt)).all()
        more = len(rows) > limit
        return Page[ConversationOut](
            items=[_out(row, int(n or 0)) for row, n in rows[:limit]],
            next_cursor=encode_cursor(offset + limit) if more else None,
        )

    async def create(self, ctx: TenantContext, title: str | None) -> ConversationOut:
        now = utcnow()
        row = Conversation(
            id=new_conversation_id(),
            user_id=ctx.user_id,
            title=(title or "").strip() or DEFAULT_TITLE,
            created_at=now,
            updated_at=now,
        )
        async with self.db.session(_mine(ctx)) as s:
            s.add(row)
        return _out(row, 0)

    async def get(self, ctx: TenantContext, conversation_id: str) -> ConversationDetail:
        async with self.db.session(_mine(ctx)) as s:
            row = await self._load(s, ctx, conversation_id)
            messages = (
                await s.scalars(
                    select(ChatMessage)
                    .where(ChatMessage.conversation_id == row.id, ChatMessage.user_id == ctx.user_id)
                    .order_by(ChatMessage.created_at.asc(), ChatMessage.role.desc())
                )
            ).all()
        return ConversationDetail(
            **_out(row, len(messages)).model_dump(), messages=[_message_out(m) for m in messages]
        )

    async def rename(self, ctx: TenantContext, conversation_id: str, title: str) -> ConversationOut:
        async with self.db.session(_mine(ctx)) as s:
            row = await self._load(s, ctx, conversation_id)
            row.title = title.strip() or row.title
            count = await s.scalar(
                select(func.count(ChatMessage.id)).where(ChatMessage.conversation_id == row.id)
            )
        return _out(row, int(count or 0))

    async def delete(self, ctx: TenantContext, conversation_id: str) -> None:
        async with self.db.session(_mine(ctx)) as s:
            row = await self._load(s, ctx, conversation_id)
            await s.execute(
                delete(ChatMessage).where(
                    ChatMessage.conversation_id == row.id, ChatMessage.user_id == ctx.user_id
                )
            )
            await s.execute(
                delete(Conversation).where(Conversation.id == row.id, Conversation.user_id == ctx.user_id)
            )

    async def delete_all(self, ctx: TenantContext) -> None:
        async with self.db.session(_mine(ctx)) as s:
            await s.execute(delete(ChatMessage).where(ChatMessage.user_id == ctx.user_id))
            await s.execute(delete(Conversation).where(Conversation.user_id == ctx.user_id))

    # ------------------------------------------------------------ what /ask needs

    async def require(self, ctx: TenantContext, conversation_id: str) -> None:
        """404 unless the conversation exists and is the caller's."""
        async with self.db.session(_mine(ctx)) as s:
            await self._load(s, ctx, conversation_id)

    async def history(
        self, ctx: TenantContext, conversation_id: str, *, limit: int = HISTORY_MESSAGES
    ) -> builtins.list[HistoryTurn]:
        """The last `limit` messages, oldest first."""
        stmt = (
            select(ChatMessage.role, ChatMessage.content)
            .where(ChatMessage.conversation_id == conversation_id, ChatMessage.user_id == ctx.user_id)
            .order_by(ChatMessage.created_at.desc(), ChatMessage.role.asc())
            .limit(limit)
        )
        async with self.db.session(_mine(ctx)) as s:
            rows = (await s.execute(stmt)).all()
        return [HistoryTurn(role, content) for role, content in reversed(rows)]

    async def record_question(
        self,
        ctx: TenantContext,
        *,
        conversation_id: str,
        is_new: bool,
        question: str,
        asked_at: datetime,
    ) -> str:
        """Store the user's message as soon as the turn starts (creating the chat when it is new).

        The answer is attached later by `record_answer`; until then a reload or a switch back to the
        chat sees the question and shows it as still being answered. Returns the message id.
        """
        async with self.db.session(_mine(ctx)) as s:
            if is_new:
                s.add(
                    Conversation(
                        id=conversation_id,
                        user_id=ctx.user_id,
                        title=title_from_question(question),
                        created_at=asked_at,
                        updated_at=asked_at,
                    )
                )
            else:
                conversation = await self._load(s, ctx, conversation_id)
                earlier = await s.scalar(
                    select(func.count(ChatMessage.id)).where(ChatMessage.conversation_id == conversation_id)
                )
                if conversation.title == DEFAULT_TITLE and not earlier:
                    conversation.title = title_from_question(question)
                conversation.updated_at = asked_at
            message_id = new_message_id()
            s.add(
                ChatMessage(
                    id=message_id,
                    user_id=ctx.user_id,
                    conversation_id=conversation_id,
                    role="user",
                    content=question,
                    created_at=asked_at,
                )
            )
        return message_id

    async def record_answer(
        self,
        ctx: TenantContext,
        *,
        conversation_id: str,
        question_message_id: str,
        question: str,
        asked_at: datetime,
        message_id: str,
        response: AskResponse,
    ) -> None:
        """Store the assistant's reply after the question stored by `record_question`."""
        reply_at = max(utcnow(), asked_at + timedelta(milliseconds=1))
        async with self.db.session(_mine(ctx)) as s:
            conversation = await self._load(s, ctx, conversation_id)
            conversation.updated_at = reply_at
            row = await s.scalar(
                select(ChatMessage).where(
                    ChatMessage.id == question_message_id, ChatMessage.user_id == ctx.user_id
                )
            )
            if row is not None and row.content != question:
                row.content = question  # the guard's cleaned text, as before
            s.add(
                ChatMessage(
                    id=message_id,
                    user_id=ctx.user_id,
                    conversation_id=conversation_id,
                    role="assistant",
                    content=response.answer,
                    response=response.model_dump(mode="json"),
                    created_at=reply_at,
                )
            )

    async def discard_question(
        self, ctx: TenantContext, *, conversation_id: str, question_message_id: str, is_new: bool
    ) -> None:
        """The turn failed before an answer existed: remove its question (and the chat, if it was new).

        A stored question without a reply makes clients wait for an answer that will never come, and a
        failed turn has never been saved before this was stored early.
        """
        async with self.db.session(_mine(ctx)) as s:
            if is_new:
                await s.execute(
                    delete(Conversation).where(
                        Conversation.id == conversation_id, Conversation.user_id == ctx.user_id
                    )
                )
                await s.execute(delete(ChatMessage).where(ChatMessage.conversation_id == conversation_id))
            else:
                await s.execute(
                    delete(ChatMessage).where(
                        ChatMessage.id == question_message_id, ChatMessage.user_id == ctx.user_id
                    )
                )

    # ------------------------------------------------------------ internals

    @staticmethod
    async def _load(s: AsyncSession, ctx: TenantContext, conversation_id: str) -> Conversation:
        row = await s.scalar(
            select(Conversation).where(
                Conversation.id == conversation_id, Conversation.user_id == ctx.user_id
            )
        )
        if row is None:
            raise _not_found()
        return row
