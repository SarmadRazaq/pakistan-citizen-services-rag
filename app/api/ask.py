"""Thin handlers for /ask, /search and /feedback. All logic lives in the AskService (app/generation).

The service is looked up inside the handler (not as a `Depends`) so that body validation (422)
still runs before the "service not wired" 501, exactly as the contract tests expect: FastAPI
resolves dependencies before it reports body errors.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Request, status
from fastapi.responses import StreamingResponse

from app.api.deps import EvalOverridesDep, TenantDep, get_ask_service
from app.api.responses import problems
from app.generation.streaming import StreamEvent
from app.schemas import AskRequest, AskResponse, FeedbackOut, FeedbackRequest, SearchRequest, SearchResponse

router = APIRouter(tags=["ask"])


@router.post(
    "/ask",
    response_model=AskResponse,
    summary="Full RAG answer with citations and every retrieved chunk (refusals are 200)",
    responses=problems(400, 401, 404, 422, 429, 503),
)
async def ask(
    request: Request, tenant: TenantDep, body: AskRequest, overrides: EvalOverridesDep
) -> AskResponse:
    return await get_ask_service(request).ask(tenant, body, overrides=overrides)


_SSE_DOC: dict[int | str, dict[str, Any]] = {
    200: {
        "description": (
            "Server-sent events: `meta`, `status`*, `draft`*, `draft_reset`?, then `final` (an AskResponse) "
            "or `error` (a Problem). The draft is unverified until `final` arrives."
        ),
        "content": {"text/event-stream": {"schema": {"type": "string"}}},
    }
}


HEARTBEAT_S = 10.0
# An SSE comment: clients ignore it, but it keeps idle proxies from dropping a quiet stream.
HEARTBEAT = b": ping\n\n"


async def _sse(
    events: AsyncIterator[StreamEvent], *, heartbeat_s: float = HEARTBEAT_S
) -> AsyncIterator[bytes]:
    """Encode events as SSE, with a comment line whenever the pipeline is quiet for `heartbeat_s`.

    A slow stage (a cold reranker load can take a minute) would otherwise send nothing for that long.
    The pending `__anext__` is never cancelled by the heartbeat: it is awaited again on the next lap.
    """
    iterator = events.__aiter__()
    pending: asyncio.Future[StreamEvent] | None = None
    try:
        while True:
            if pending is None:
                pending = asyncio.ensure_future(iterator.__anext__())
            done, _ = await asyncio.wait({pending}, timeout=heartbeat_s)
            if not done:
                yield HEARTBEAT
                continue
            task, pending = pending, None
            try:
                event = task.result()
            except StopAsyncIteration:
                break
            data = json.dumps(event.data, ensure_ascii=False, separators=(",", ":"))
            yield f"event: {event.event}\ndata: {data}\n\n".encode()
    finally:
        if pending is not None:
            pending.cancel()
            with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                await pending
        aclose = getattr(events, "aclose", None)
        if aclose is not None:
            await aclose()


@router.post(
    "/ask/stream",
    summary="Same as /ask, streamed: a draft as it is written, then the verified answer (SSE)",
    response_class=StreamingResponse,
    responses={**_SSE_DOC, **problems(400, 401, 404, 422, 429, 503)},
)
async def ask_stream(
    request: Request, tenant: TenantDep, body: AskRequest, overrides: EvalOverridesDep
) -> StreamingResponse:
    # Everything that can fail with a normal Problem (404, 400, ...) is raised here, before the stream opens.
    events = await get_ask_service(request).open_stream(tenant, body, overrides=overrides)
    return StreamingResponse(
        _sse(events),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.post(
    "/search",
    response_model=SearchResponse,
    summary="Retrieval only: ranked chunks with every score",
    responses=problems(401, 404, 422, 503),
)
async def search(
    request: Request, tenant: TenantDep, body: SearchRequest, overrides: EvalOverridesDep
) -> SearchResponse:
    return await get_ask_service(request).search(tenant, body, overrides=overrides)


@router.post(
    "/feedback",
    response_model=FeedbackOut,
    status_code=status.HTTP_201_CREATED,
    summary="Thumbs up/down on one of my own answers",
    responses=problems(401, 404, 422),
)
async def feedback(request: Request, tenant: TenantDep, body: FeedbackRequest) -> FeedbackOut:
    return await get_ask_service(request).feedback(tenant, body)
