"""LLMRouter.stream against httpx.MockTransport: deltas, usage, fallback before/after the first delta."""

from __future__ import annotations

import json
import random
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.core.errors import AppError, ErrorCode
from app.generation.llm import LLMRouter
from app.protocols import LLMResult, StreamingLLMClient
from tests.unit.test_llm_router import MESSAGES, Script, make_settings, ok, status


@pytest.fixture
def sleeps() -> list[float]:
    return []


@pytest.fixture
def stream_router(tmp_path: Path, sleeps: list[float]) -> Callable[..., tuple[LLMRouter, Script]]:
    def factory(
        plan: dict[str, list[Any]], *, cache: bool = False, **overrides: Any
    ) -> tuple[LLMRouter, Script]:
        async def fake_sleep(seconds: float) -> None:
            sleeps.append(seconds)

        script = Script(plan)
        router = LLMRouter(
            make_settings(tmp_path, **overrides),
            client=httpx.AsyncClient(transport=httpx.MockTransport(script)),
            cache=cache,
            sleep=fake_sleep,
            rng=random.Random(7),  # noqa: S311
        )
        return router, script

    return factory


def sse(deltas: list[str], *, usage: tuple[int, int] | None = (21, 8), done: bool = True) -> httpx.Response:
    lines = [": keep-alive"]
    for delta in deltas:
        chunk = {"choices": [{"index": 0, "delta": {"content": delta}}]}
        lines += [f"data: {json.dumps(chunk)}", ""]
    lines += ['data: {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}', ""]
    if usage is not None:
        final = {"choices": [], "usage": {"prompt_tokens": usage[0], "completion_tokens": usage[1]}}
        lines += [f"data: {json.dumps(final)}", ""]
    if done:
        lines += ["data: [DONE]", ""]
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, content="\n".join(lines).encode()
    )


async def collect(router: LLMRouter, **kwargs: Any) -> tuple[list[str], LLMResult]:
    deltas: list[str] = []
    final: LLMResult | None = None
    async for item in router.stream(MESSAGES, purpose="generate", max_tokens=200, **kwargs):
        if isinstance(item, str):
            deltas.append(item)
        else:
            final = item
    assert final is not None
    return deltas, final


async def test_streams_deltas_then_one_result_with_usage(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, script = stream_router({"gen-a": [sse(["Hel", "lo ", "world"])]})
    assert isinstance(router, StreamingLLMClient)

    deltas, result = await collect(router)

    assert deltas == ["Hel", "lo ", "world"]
    assert (result.text, result.model, result.endpoint) == ("Hello world", "gen-a", "hosted")
    assert (result.input_tokens, result.output_tokens, result.attempts) == (21, 8, 1)
    _, _, body, headers = script.calls[0]
    assert body["stream"] is True and body["stream_options"] == {"include_usage": True}
    assert body["response_format"] == {"type": "json_object"}
    assert headers["accept"] == "text/event-stream"


async def test_missing_usage_and_done_marker_are_tolerated(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, _ = stream_router({"gen-a": [sse(["abc"], usage=None, done=False)]})
    deltas, result = await collect(router)
    assert deltas == ["abc"] and (result.input_tokens, result.output_tokens) == (0, 0)


async def test_failure_before_the_first_delta_falls_to_the_next_model(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, script = stream_router({"gen-a": [status(403)], "gen-b": [sse(["from b"])]})
    deltas, result = await collect(router)
    assert deltas == ["from b"] and result.model == "gen-b"
    assert script.models() == ["gen-a", "gen-b"]


async def test_a_model_returning_an_empty_stream_falls_through(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, _ = stream_router({"gen-a": [sse([])], "gen-b": [sse(["ok"])]})
    _, result = await collect(router)
    assert result.model == "gen-b"


async def test_server_errors_are_retried_then_streamed(
    stream_router: Callable[..., tuple[LLMRouter, Script]], sleeps: list[float]
) -> None:
    router, script = stream_router({"gen-a": [status(503), status(429, {"Retry-After": "2"}), sse(["done"])]})
    deltas, result = await collect(router)
    assert deltas == ["done"] and result.attempts == 3
    assert len(sleeps) == 2 and script.models() == ["gen-a"] * 3


async def test_json_mode_rejection_is_retried_without_response_format(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, script = stream_router({"gen-a": [status(400), sse(["plain"])]})
    deltas, _ = await collect(router)
    assert deltas == ["plain"]
    assert "response_format" in script.calls[0][2] and "response_format" not in script.calls[1][2]
    assert router.json_mode_disabled("gen-a")


async def test_failure_after_deltas_raises_instead_of_switching_model(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    class Breaks(httpx.AsyncByteStream):
        async def __aiter__(self) -> Any:
            first = {"choices": [{"delta": {"content": "partial"}}]}
            yield f"data: {json.dumps(first)}\n\n".encode()
            raise httpx.ReadError("connection reset")

    broken = httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Breaks())
    router, script = stream_router({"gen-a": [broken], "gen-b": [sse(["never used"])]})

    seen: list[str] = []
    with pytest.raises(AppError) as err:
        async for item in router.stream(MESSAGES, purpose="generate"):
            if isinstance(item, str):
                seen.append(item)

    assert seen == ["partial"]
    assert err.value.code is ErrorCode.LLM_UNAVAILABLE
    assert script.models() == ["gen-a"]


async def test_all_models_failing_is_llm_unavailable(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, _ = stream_router({"gen-a": [status(500)], "gen-b": [status(500)]}, local_fallback_enabled=False)
    with pytest.raises(AppError) as err:
        await collect(router)
    assert err.value.code is ErrorCode.LLM_UNAVAILABLE and "Retry-After" in err.value.headers


async def test_open_breaker_skips_the_model_when_streaming(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, script = stream_router(
        {"gen-a": [status(500)], "gen-b": [sse(["b"])]}, local_fallback_enabled=False
    )
    for _ in range(3):  # three failed rounds open gen-a's breaker (gen-b keeps answering)
        await collect(router)
    calls_before = script.models().count("gen-a")
    await collect(router)
    assert router.breaker_state("hosted", "gen-a") == "open"
    assert script.models().count("gen-a") == calls_before


async def test_complete_and_stream_share_the_request_shape(
    stream_router: Callable[..., tuple[LLMRouter, Script]],
) -> None:
    router, script = stream_router({"gen-a": [ok("x"), sse(["x"])]})
    await router.complete(MESSAGES, purpose="generate", max_tokens=200)
    await collect(router)
    plain, streamed = script.calls[0][2], script.calls[1][2]
    assert plain["stream"] is False and "stream_options" not in plain
    assert {k: v for k, v in streamed.items() if k not in {"stream", "stream_options"}} == {
        k: v for k, v in plain.items() if k != "stream"
    }


async def test_cache_hit_is_one_delta(
    stream_router: Callable[..., tuple[LLMRouter, Script]], tmp_path: Path
) -> None:
    router, script = stream_router(
        {"gen-a": [sse(["cached ", "text"])]}, cache=True, response_cache="eval_only"
    )
    first_deltas, _ = await collect(router)
    assert first_deltas == ["cached ", "text"]
    deltas, again = await collect(router)
    assert deltas == ["cached text"] and again.text == "cached text"
    assert len(script.calls) == 1
