"""Readiness probes for external dependencies (blueprint §8.2 `/health/ready`).

Work packages register more probes here (database, GPU models loaded) as they land.
A probe returns (ok, detail); a probe that raises or times out counts as not ok.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal

import httpx
import structlog

from app import __version__
from app.config import Settings
from app.schemas import ComponentHealth, HealthResponse

log = structlog.get_logger(__name__)

ProbeFn = Callable[[], Awaitable[tuple[bool, str | None]]]


@dataclass(frozen=True, slots=True)
class Probe:
    name: str
    check: ProbeFn
    required: bool = True


class HealthService:
    def __init__(self, probes: list[Probe], timeout_s: float) -> None:
        self._probes = probes
        self._timeout_s = timeout_s

    def register(self, probe: Probe) -> None:
        self._probes.append(probe)

    async def _run(self, probe: Probe) -> ComponentHealth:
        started = time.perf_counter()
        try:
            ok, detail = await asyncio.wait_for(probe.check(), timeout=self._timeout_s)
        except TimeoutError:
            ok, detail = False, f"timed out after {self._timeout_s:.1f}s"
        except Exception as exc:  # a probe must never crash readiness
            ok, detail = False, f"{type(exc).__name__}"
        return ComponentHealth(
            name=probe.name,
            ok=ok,
            required=probe.required,
            detail=detail,
            latency_ms=round((time.perf_counter() - started) * 1000),
        )

    async def readiness(self) -> HealthResponse:
        components = list(await asyncio.gather(*(self._run(p) for p in self._probes)))
        if any(c.required and not c.ok for c in components):
            status = "unavailable"
        elif any(not c.ok for c in components):
            status = "degraded"
        else:
            status = "ok"
        return HealthResponse(status=status, version=__version__, components=components)


class ModelWarmup:
    """Loads one lazily-loaded model in the background and reports readiness while it does.

    `run()` never raises: a failure is logged and shows in readiness, and the model still loads on first use.
    """

    def __init__(self, name: str, warm: Callable[[], Awaitable[None]]) -> None:
        self.name = name
        self._warm = warm
        self.state: Literal["pending", "warming", "ready", "failed"] = "pending"
        self.error: str | None = None

    async def run(self) -> None:
        self.state = "warming"
        started = time.perf_counter()
        try:
            await self._warm()
        except asyncio.CancelledError:
            self.state = "pending"
            raise
        except Exception as exc:  # never fatal: the first request loads the model instead
            self.state, self.error = "failed", type(exc).__name__
            log.warning(f"{self.name}.warm_failed", error=type(exc).__name__)
            return
        self.state = "ready"
        log.info(f"{self.name}.warm", duration_s=round(time.perf_counter() - started, 2))

    async def check(self) -> tuple[bool, str | None]:
        if self.state == "ready":
            return True, None
        if self.state == "failed":
            return False, f"warm-up failed ({self.error}); loads on first use"
        return False, "warming"

    def probe(self, *, required: bool = False) -> Probe:
        return Probe(self.name, self.check, required=required)


def _http_probe(
    client: httpx.AsyncClient,
    url: str,
    *,
    models: bool = False,
    headers: dict[str, str] | None = None,
) -> ProbeFn:
    async def check() -> tuple[bool, str | None]:
        response = await client.get(url, headers=headers)
        if response.status_code != 200:
            return False, f"HTTP {response.status_code}"
        if models:
            data = response.json().get("data", [])
            return (len(data) > 0, f"{len(data)} models listed")
        return True, None

    return check


def _missing(detail: str) -> ProbeFn:
    async def check() -> tuple[bool, str | None]:
        return False, detail

    return check


def _models_probe(client: httpx.AsyncClient, base_url: str, key: str, missing: str) -> ProbeFn:
    """`GET {base}/models` with a Bearer key; no key means a failing probe without touching the network."""
    if not key:
        return _missing(missing)
    return _http_probe(
        client, f"{base_url.rstrip('/')}/models", models=True, headers={"Authorization": f"Bearer {key}"}
    )


def default_probes(settings: Settings, client: httpx.AsyncClient) -> list[Probe]:
    """Probe exactly the hosted services this configuration uses."""
    probes = [
        Probe("qdrant", _http_probe(client, f"{settings.qdrant_url.rstrip('/')}/readyz")),
        Probe(
            "llm_api",  # the OpenAI API by default; any OpenAI-compatible base works
            _models_probe(client, settings.llm_base_url, settings.llm_key, "LLM_API_KEY is not set"),
        ),
    ]
    if settings.embedding_provider == "openai":
        probes.append(
            Probe(
                "openai_embeddings",
                _models_probe(
                    client, settings.openai_base_url, settings.openai_key, "OPENAI_API_KEY is not set"
                ),
            )
        )
    probes.append(
        Probe(
            "ollama",
            _http_probe(client, f"{settings.ollama_base_url.rstrip('/')}/models", models=True),
            required=settings.ollama_required,
        )
    )
    return probes
