"""Streaming support for POST /ask/stream (ADR 0002 decision 4).

- `AnswerExtractor` pulls the text of the JSON `answer` string out of a model reply that arrives in
  arbitrary chunks, so the draft shows prose instead of `{"answerable": true, "answer": "...`.
- `StreamEvent` / `EventSink`: what the pipeline emits (`status`, `draft`, `draft_reset`) while it runs.
  The sink is optional: with none (plain /ask) the pipeline behaves exactly as before.
- `complete_with_drafts` is the one place the generate node talks to the model when a sink exists.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from app.core.errors import AppError, ErrorCode
from app.protocols import LLMClient, LLMMessage, LLMResult, StreamingLLMClient

Stage = Literal["understanding", "searching", "writing", "checking"]

_SIMPLE_ESCAPES = {
    "n": "\n",
    "t": "\t",
    "r": "\r",
    "b": "\b",
    "f": "\f",
    "/": "/",
    '"': '"',
    "\\": "\\",
}
_REPLACEMENT = "\ufffd"

# ---------------------------------------------------------------- the incremental JSON string reader


class AnswerExtractor:
    """Feed it the raw text deltas of a JSON reply; it returns only the new characters of `answer`.

    Tolerates what models really send: prose or a code fence before the `{`, escapes (`\\n`, `\\"`,
    `\\\\`, `\\uXXXX` with surrogate pairs) cut anywhere between two chunks, an `answer` key that is not
    the first key, nested objects and arrays (their strings are skipped, even ones that look like
    `"answer"`), and a raw newline inside the string. When the `answer` value is not a string, it
    returns nothing. It never raises.
    """

    def __init__(self, key: str = "answer") -> None:
        self._key = key
        self.done = False
        self._reset_object()
        self._in_string = False
        self._role: Literal["key", "answer", "skip"] = "skip"
        self._escape = False
        self._unicode: list[str] | None = None
        self._high: int | None = None  # a high surrogate waiting for its low half
        self._key_chars: list[str] = []
        self._parts: list[str] = []

    def _reset_object(self) -> None:
        self._depth = 0
        self._expect_key = False
        self._await_value = False
        self._last_key: str | None = None

    @property
    def text(self) -> str:
        """Everything extracted so far."""
        return "".join(self._parts)

    def feed(self, chunk: str) -> str:
        out: list[str] = []
        for ch in chunk:
            if self.done:
                break
            if self._in_string:
                self._string_char(ch, out)
            else:
                self._structural(ch)
        piece = "".join(out)
        if piece:
            self._parts.append(piece)
        return piece

    def finish(self) -> str:
        """End of the reply: flush a dangling surrogate. Returns any last characters."""
        out: list[str] = []
        self._flush_high(out)
        piece = "".join(out)
        if piece:
            self._parts.append(piece)
        return piece

    # ------------------------------------------------------------ outside strings

    def _structural(self, ch: str) -> None:
        if self._depth == 0:
            if ch == "{":
                self._depth = 1
                self._expect_key = True
            return
        if ch == '"':
            self._in_string = True
            self._escape = False
            self._unicode = None
            if self._depth == 1 and self._expect_key:
                self._role = "key"
                self._key_chars = []
            elif self._depth == 1 and self._await_value and self._last_key == self._key:
                self._role = "answer"
            else:
                self._role = "skip"
            if self._depth == 1 and self._role != "key":
                self._await_value = False
            return
        if ch in "{[":
            self._depth += 1
            if self._depth == 2:
                self._await_value = False
            return
        if ch in "}]":
            self._depth -= 1
            if self._depth == 0:
                self._reset_object()  # a block without an `answer`: keep looking for the next object
            return
        if self._depth == 1:
            if ch == ":" and self._last_key is not None:
                self._await_value = True
                self._expect_key = False
            elif ch == ",":
                self._expect_key = True
                self._await_value = False
                self._last_key = None

    # ------------------------------------------------------------ inside strings

    def _string_char(self, ch: str, out: list[str]) -> None:
        if self._unicode is not None:
            self._unicode.append(ch)
            if len(self._unicode) == 4:
                digits, self._unicode = "".join(self._unicode), None
                try:
                    code = int(digits, 16)
                except ValueError:
                    self._emit(_REPLACEMENT, out)
                else:
                    self._emit_code(code, out)
            return
        if self._escape:
            self._escape = False
            if ch == "u":
                self._unicode = []
            else:
                self._emit(_SIMPLE_ESCAPES.get(ch, ch), out)
            return
        if ch == "\\":
            self._escape = True
            return
        if ch == '"':
            self._flush_high(out)
            self._in_string = False
            if self._role == "key":
                self._last_key = "".join(self._key_chars)
            elif self._role == "answer":
                self.done = True
            return
        self._emit(ch, out)

    def _emit(self, text: str, out: list[str]) -> None:
        if self._role == "key":
            self._key_chars.append(text)
        elif self._role == "answer":
            self._flush_high(out)
            out.append(text)

    def _emit_code(self, code: int, out: list[str]) -> None:
        if self._role != "answer":
            self._emit(chr(code) if not 0xD800 <= code <= 0xDFFF else _REPLACEMENT, out)
            return
        if 0xD800 <= code <= 0xDBFF:  # high surrogate: wait for the low half
            self._flush_high(out)
            self._high = code
        elif 0xDC00 <= code <= 0xDFFF:
            if self._high is not None:
                out.append(chr(0x10000 + ((self._high - 0xD800) << 10) + (code - 0xDC00)))
                self._high = None
            else:
                out.append(_REPLACEMENT)
        else:
            self._flush_high(out)
            out.append(chr(code))

    def _flush_high(self, out: list[str]) -> None:
        if self._high is not None:
            out.append(_REPLACEMENT)
            self._high = None


def extract_answer_text(reply: str) -> str:
    """The `answer` text of a complete reply (what `AnswerExtractor` would have streamed)."""
    extractor = AnswerExtractor()
    extractor.feed(reply)
    extractor.finish()
    return extractor.text


# ---------------------------------------------------------------- events and the sink


@dataclass(frozen=True, slots=True)
class StreamEvent:
    """One server-sent event: `event` is its name, `data` a JSON-serialisable dict."""

    event: str
    data: dict[str, Any] = field(default_factory=dict)


class EventSink:
    """Collects the events of one streamed request. The pipeline only ever calls `status`, `draft`
    and `draft_reset`; the service owns `meta`, `final` and `error`."""

    def __init__(self) -> None:
        self.queue: asyncio.Queue[StreamEvent | None] = asyncio.Queue()
        self._stage: Stage | None = None

    def put(self, event: StreamEvent) -> None:
        self.queue.put_nowait(event)

    def close(self) -> None:
        self.queue.put_nowait(None)

    def status(self, stage: Stage, *, force: bool = False) -> None:
        if stage != self._stage or force:
            self._stage = stage
            self.put(StreamEvent("status", {"stage": stage}))

    def draft(self, delta: str) -> None:
        if delta:
            self.put(StreamEvent("draft", {"delta": delta}))

    def draft_reset(self) -> None:
        self.put(StreamEvent("draft_reset", {}))


async def complete_with_drafts(
    llm: LLMClient,
    messages: Sequence[LLMMessage],
    sink: EventSink,
    *,
    purpose: Literal["generate", "helper", "judge"] = "generate",
    max_tokens: int,
    model: str | None = None,
) -> LLMResult:
    """Run one answer call and push the `answer` text to `sink.draft` as it arrives.

    A client without `stream` (or a cache hit) still works: its whole answer arrives as one draft.
    """
    if isinstance(llm, StreamingLLMClient):
        extractor = AnswerExtractor()
        final: LLMResult | None = None
        async for item in llm.stream(messages, purpose=purpose, max_tokens=max_tokens, model=model):
            if isinstance(item, LLMResult):
                final = item
            else:
                sink.draft(extractor.feed(item))
        sink.draft(extractor.finish())
        if final is None:
            raise AppError(ErrorCode.LLM_UNAVAILABLE, "The answer model ended the stream early.")
        return final
    reply = await llm.complete(messages, purpose=purpose, max_tokens=max_tokens, model=model)
    sink.draft(extract_answer_text(reply.text))
    return reply
