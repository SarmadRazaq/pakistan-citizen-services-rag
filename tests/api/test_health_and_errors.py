from __future__ import annotations

from collections.abc import Callable

import httpx
from fastapi import FastAPI

from app.core.errors import PROBLEM_JSON, ErrorCode
from app.core.health import HealthService
from app.core.tenancy import TenantContext
from tests.conftest import down_probe, ok_probe


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
    )


async def test_live(client: httpx.AsyncClient) -> None:
    r = await client.get("/health/live")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


async def test_ready_ok_when_required_up(make_app: Callable[..., FastAPI]) -> None:
    app = make_app([ok_probe("qdrant"), ok_probe("llm_api"), down_probe("ollama", required=False)])
    async with _client(app) as c:
        r = await c.get("/health/ready")
    assert r.status_code == 200
    assert r.json()["status"] == "degraded"


async def test_ready_503_when_required_down(make_app: Callable[..., FastAPI]) -> None:
    app = make_app([ok_probe("qdrant"), down_probe("llm_api")])
    async with _client(app) as c:
        r = await c.get("/health/ready")
    assert r.status_code == 503
    body = r.json()
    assert body["status"] == "unavailable"
    assert {c["name"]: c["ok"] for c in body["components"]} == {"qdrant": True, "llm_api": False}


async def test_missing_llm_key_makes_readiness_fail_without_network() -> None:
    import httpx as _httpx

    from app.config import Settings
    from app.core.health import HealthService, default_probes

    settings = Settings(_env_file=None, llm_api_key=None)  # type: ignore[call-arg]
    async with _httpx.AsyncClient() as client:
        probes = {p.name: p for p in default_probes(settings, client)}
        ok, detail = await probes["llm_api"].check()
    assert not ok
    assert detail == "LLM_API_KEY is not set"
    assert HealthService  # imported for type completeness


async def test_request_id_is_echoed_or_created(client: httpx.AsyncClient) -> None:
    r = await client.get("/health/live", headers={"X-Request-ID": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"
    r = await client.get("/health/live", headers={"X-Request-ID": "bad id with spaces"})
    assert r.headers["x-request-id"] != "bad id with spaces"
    assert len(r.headers["x-request-id"]) == 32


async def test_protected_route_without_auth_is_401_problem(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/documents")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith(PROBLEM_JSON)
    body = r.json()
    assert body["code"] == ErrorCode.UNAUTHORIZED.slug
    assert body["request_id"] == r.headers["x-request-id"]
    assert set(body) == {"type", "title", "status", "code", "detail", "request_id", "extra", "errors"}


async def test_unknown_route_is_404_problem(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/nope")
    assert r.status_code == 404
    assert r.json()["code"] == "not_found"


async def test_validation_error_is_422_problem_with_field_errors(
    make_app: Callable[..., FastAPI], user_a: TenantContext
) -> None:
    async with _client(make_app(tenant=user_a)) as c:
        r = await c.post("/api/v1/ask", json={"question": "   "})
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "validation_failed"
    assert body["errors"] and body["errors"][0]["loc"][-1] == "question"


async def test_stub_routes_return_501_problem(
    make_app: Callable[..., FastAPI], user_a: TenantContext
) -> None:
    async with _client(make_app(tenant=user_a)) as c:
        r = await c.post("/api/v1/ask", json={"question": "Passport ki fee kitni hai?"})
    assert r.status_code == 501
    assert r.json()["code"] == "not_implemented"


async def test_unhandled_exception_is_generic_500(make_app: Callable[..., FastAPI]) -> None:
    app = make_app()

    @app.get("/boom")
    async def boom() -> None:
        raise RuntimeError("secret internal detail")

    async with _client(app) as c:
        r = await c.get("/boom")
    assert r.status_code == 500
    assert "secret internal detail" not in r.text
    assert r.json()["code"] == "internal_error"


async def test_unhandled_exception_carries_the_request_id(make_app: Callable[..., FastAPI]) -> None:
    app = make_app()

    @app.get("/boom")
    async def boom() -> None:
        raise RuntimeError("secret internal detail")

    async with _client(app) as c:
        r = await c.get("/boom", headers={"X-Request-ID": "req-500"})
    assert r.status_code == 500
    assert r.json()["request_id"] == "req-500"
    assert r.headers["x-request-id"] == "req-500"


async def test_unhandled_exception_from_a_dependency_carries_the_request_id(
    make_app: Callable[..., FastAPI], user_a: TenantContext
) -> None:
    from app.api.deps import get_tenant

    app = make_app(tenant=user_a)

    def broken() -> None:
        raise RuntimeError("dependency blew up")

    app.dependency_overrides[get_tenant] = broken
    async with _client(app) as c:
        r = await c.get("/api/v1/conversations")
    assert r.status_code == 500
    assert r.json()["code"] == "internal_error" and r.json()["request_id"] == r.headers["x-request-id"]


async def test_wrong_method_is_a_405_problem(make_app: Callable[..., FastAPI], user_a: TenantContext) -> None:
    async with _client(make_app(tenant=user_a)) as c:
        r = await c.get("/api/v1/ask/stream")
    assert r.status_code == 405
    body = r.json()
    assert body["status"] == 405 and body["code"] == "method_not_allowed"
    assert r.headers["content-type"].startswith(PROBLEM_JSON)
    assert "POST" in r.headers.get("allow", "")


async def test_reranker_warmup_flips_readiness() -> None:
    import asyncio

    from app.core.health import HealthService, ModelWarmup

    release = asyncio.Event()
    calls: list[str] = []

    async def warm() -> None:
        calls.append("warm")
        await release.wait()

    warmup = ModelWarmup("reranker", warm)
    health = HealthService([ok_probe("qdrant"), warmup.probe()], timeout_s=1.0)

    def component(report: object) -> object:
        return next(c for c in report.components if c.name == "reranker")  # type: ignore[attr-defined]

    before = await health.readiness()
    assert component(before).ok is False and component(before).detail == "warming"  # type: ignore[attr-defined]
    assert component(before).required is False and before.status == "degraded"  # type: ignore[attr-defined]

    task = asyncio.create_task(warmup.run())
    await asyncio.sleep(0)
    assert calls == ["warm"] and (await health.readiness()).status == "degraded"
    release.set()
    await task
    after = await health.readiness()
    assert component(after).ok is True and after.status == "ok"  # type: ignore[attr-defined]


async def test_reranker_warmup_failure_is_not_fatal() -> None:
    from app.core.health import ModelWarmup

    async def warm() -> None:
        raise RuntimeError("no gpu")

    warmup = ModelWarmup("reranker", warm)
    await warmup.run()  # must not raise
    ok, detail = await warmup.check()
    assert ok is False and detail is not None and "RuntimeError" in detail


async def test_lifespan_starts_the_warmup_with_a_fake_reranker(settings) -> None:  # type: ignore[no-untyped-def]
    from types import SimpleNamespace

    from app.main import _start_reranker_warmup

    app = FastAPI()
    warmed: list[str] = []

    class Reranker:
        async def warmup(self) -> None:
            warmed.append("done")

    app.state.retrieval = SimpleNamespace(reranker=Reranker())
    app.state.health = HealthService([], timeout_s=1.0)
    task = _start_reranker_warmup(app, settings)
    assert task is not None
    await task
    assert warmed == ["done"]
    report = await app.state.health.readiness()
    assert [(c.name, c.ok, c.required) for c in report.components] == [("reranker", True, False)]

    off = settings.model_copy(update={"reranker_provider": "none"})
    assert _start_reranker_warmup(app, off) is None
