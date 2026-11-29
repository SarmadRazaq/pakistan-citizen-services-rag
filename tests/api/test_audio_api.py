"""/audio/transcribe and /audio/speech: validation, the upstream call (httpx.MockTransport) and 503s.

No test here ever reaches the real OpenAI API.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from app.api.deps import get_tenant
from app.chat.audio import AudioService
from app.config import Settings
from app.core.health import HealthService
from app.core.tenancy import Role, TenantContext
from app.main import create_app
from tests.conftest import ok_probe

KEY = "sk-test-key-0123456789abcdefghij"
RECORDING = b"\x1aE\xdf\xa3 fake webm bytes"


def make_settings(**overrides: Any) -> Settings:
    return Settings(_env_file=None, app_env="test", log_level="WARNING", **overrides)  # type: ignore[call-arg]


class Upstream:
    """A scripted OpenAI audio API."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response] | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self.handler = handler

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.handler is not None:
            return self.handler(request)
        if request.url.path.endswith("/audio/transcriptions"):
            return httpx.Response(200, json={"text": "  what is the passport fee  "})
        return httpx.Response(200, headers={"content-type": "audio/mpeg"}, content=b"ID3fake-mp3-bytes")


def build(
    upstream: Upstream, *, key: str | None = KEY, authed: bool = True, **settings: Any
) -> tuple[FastAPI, Upstream]:
    app_settings = make_settings(**settings)
    audio_settings = make_settings(llm_api_key=key, **settings) if key else app_settings
    app = create_app(
        app_settings, health_service=HealthService([ok_probe("qdrant")], timeout_s=1.0), wire_services=False
    )
    app.state.audio = AudioService(
        audio_settings, client=httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    )
    if authed:
        tenant = TenantContext.for_user("u_a", Role.USER)
        app.dependency_overrides[get_tenant] = lambda: tenant
    return app, upstream


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    app, _ = build(Upstream())
    async with _http(app) as c:
        yield c


def _http(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t"
    )


def upload(
    content_type: str = "audio/webm", data: bytes = RECORDING, name: str = "voice.webm"
) -> dict[str, Any]:
    return {"files": {"file": (name, data, content_type)}}


# ---------------------------------------------------------------- transcribe


async def test_transcribe_sends_the_recording_upstream_and_returns_the_text() -> None:
    app, upstream = build(Upstream())
    async with _http(app) as c:
        r = await c.post(
            "/api/v1/audio/transcribe", data={"language": "ur"}, **upload("audio/webm;codecs=opus")
        )

    assert r.status_code == 200 and r.json() == {"text": "what is the passport fee"}
    (request,) = upstream.requests
    assert str(request.url) == "https://api.openai.com/v1/audio/transcriptions"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    body = request.content
    assert b'name="model"' in body and b"gpt-4o-mini-transcribe" in body
    assert b'name="language"' in body and b"\r\n\r\nur\r\n" in body
    assert RECORDING in body and b'filename="audio.webm"' in body  # a neutral name, not the client's


async def test_transcribe_without_language_lets_the_model_detect_it() -> None:
    app, upstream = build(Upstream())
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload("audio/ogg", name="x.ogg"))
    assert r.status_code == 200
    assert b'name="language"' not in upstream.requests[0].content


@pytest.mark.parametrize(
    "content_type",
    [
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/webm;codecs=opus",
    ],
)
async def test_allowed_types_are_accepted(client: httpx.AsyncClient, content_type: str) -> None:
    r = await client.post("/api/v1/audio/transcribe", **upload(content_type))
    assert r.status_code == 200, content_type


async def test_an_untyped_upload_is_judged_by_its_extension(client: httpx.AsyncClient) -> None:
    ok = await client.post("/api/v1/audio/transcribe", **upload("application/octet-stream", name="clip.WAV"))
    assert ok.status_code == 200
    bad = await client.post("/api/v1/audio/transcribe", **upload("application/octet-stream", name="clip.exe"))
    assert bad.status_code == 415


@pytest.mark.parametrize("content_type", ["text/plain", "application/pdf", "image/png", "video/mp4"])
async def test_other_types_are_415(client: httpx.AsyncClient, content_type: str) -> None:
    r = await client.post("/api/v1/audio/transcribe", **upload(content_type))
    assert r.status_code == 415 and r.json()["code"] == "unsupported_media_type"
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_over_the_size_cap_is_413_and_never_sent_upstream() -> None:
    app, upstream = build(Upstream(), audio_max_mb=1)
    async with _http(app) as c:
        at_cap = await c.post("/api/v1/audio/transcribe", **upload(data=b"a" * (1024 * 1024)))
        over = await c.post("/api/v1/audio/transcribe", **upload(data=b"a" * (1024 * 1024 + 1)))
    assert at_cap.status_code == 200
    assert over.status_code == 413 and over.json()["code"] == "file_too_large"
    assert over.json()["extra"]["limit_bytes"] == 1024 * 1024
    assert len(upstream.requests) == 1  # only the one at the cap


async def test_default_cap_is_ten_megabytes() -> None:
    assert make_settings().audio_max_mb == 10 and make_settings().audio_max_bytes == 10 * 1024 * 1024


async def test_empty_recording_is_rejected(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/audio/transcribe", **upload(data=b""))
    assert r.status_code == 400 and r.json()["code"] == "empty_file"


async def test_missing_file_and_bad_language_are_422(client: httpx.AsyncClient) -> None:
    assert (await client.post("/api/v1/audio/transcribe")).status_code == 422
    bad = await client.post("/api/v1/audio/transcribe", data={"language": "fr"}, **upload())
    assert bad.status_code == 422 and bad.json()["code"] == "validation_failed"


async def test_not_configured_is_503_before_the_upload_is_read() -> None:
    app, upstream = build(Upstream(), key=None)
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload())
        speech = await c.post("/api/v1/audio/speech", json={"text": "hello"})
    for response in (r, speech):
        assert response.status_code == 503 and response.json()["code"] == "dependency_unavailable"
        assert response.headers["content-type"].startswith("application/problem+json")
    assert upstream.requests == []


@pytest.mark.parametrize(
    "handler",
    [
        lambda request: httpx.Response(500, json={"error": "boom"}),
        lambda request: httpx.Response(429, json={"error": "slow down"}),
        lambda request: httpx.Response(401, json={"error": "bad key"}),
        lambda request: httpx.Response(200, content=b"not json"),
        lambda request: httpx.Response(200, json={"unexpected": True}),
    ],
    ids=["500", "429", "401", "bad_json", "no_text"],
)
async def test_upstream_failure_is_503(handler: Callable[[httpx.Request], httpx.Response]) -> None:
    app, _ = build(Upstream(handler))
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload())
    assert r.status_code == 503 and r.json()["code"] == "dependency_unavailable"
    assert KEY not in r.text


async def test_upstream_timeout_or_network_error_is_503() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    app, _ = build(Upstream(boom))
    async with _http(app) as c:
        assert (await c.post("/api/v1/audio/transcribe", **upload())).status_code == 503
        assert (await c.post("/api/v1/audio/speech", json={"text": "hello"})).status_code == 503


async def test_audio_routes_require_auth() -> None:
    app, upstream = build(Upstream(), authed=False)
    async with _http(app) as c:
        assert (await c.post("/api/v1/audio/transcribe", **upload())).status_code == 401
        assert (await c.post("/api/v1/audio/speech", json={"text": "hi"})).status_code == 401
    assert upstream.requests == []


# ---------------------------------------------------------------- speech


async def test_speech_streams_mp3_and_defaults_to_the_nova_voice() -> None:
    app, upstream = build(Upstream())
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/speech", json={"text": "Hello there"})

    assert r.status_code == 200 and r.headers["content-type"] == "audio/mpeg"
    assert r.content == b"ID3fake-mp3-bytes"
    (request,) = upstream.requests
    assert str(request.url) == "https://api.openai.com/v1/audio/speech"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert json.loads(request.content) == {
        "model": "gpt-4o-mini-tts",
        "input": "Hello there",
        "voice": "nova",
        "response_format": "mp3",
    }


@pytest.mark.parametrize("voice", ["alloy", "nova", "shimmer", "echo", "onyx", "fable"])
async def test_every_documented_voice_is_accepted(voice: str) -> None:
    app, upstream = build(Upstream())
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/speech", json={"text": "hi", "voice": voice})
    assert r.status_code == 200 and json.loads(upstream.requests[0].content)["voice"] == voice


async def test_speech_validation(client: httpx.AsyncClient) -> None:
    for body in (
        {"text": ""},
        {"text": "   "},
        {"text": "x" * 4001},
        {"text": "hi", "voice": "robot"},
        {"voice": "nova"},
        {"text": "hi", "model": "gpt-4o"},
    ):
        r = await client.post("/api/v1/audio/speech", json=body)
        assert r.status_code == 422, body
    assert (await client.post("/api/v1/audio/speech", json={"text": "x" * 4000})).status_code == 200


async def test_speech_upstream_error_is_a_problem_not_a_broken_audio_stream() -> None:
    app, _ = build(Upstream(lambda request: httpx.Response(500, json={"error": "boom"})))
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/speech", json={"text": "hello"})
    assert r.status_code == 503 and r.headers["content-type"].startswith("application/problem+json")


async def test_models_and_base_url_come_from_settings() -> None:
    upstream = Upstream()
    app, _ = build(
        upstream,
        audio_tts_model="tts-custom",
        audio_transcribe_model="stt-custom",
        llm_base_url="https://gateway.example/v9/",
    )
    async with _http(app) as c:
        await c.post("/api/v1/audio/speech", json={"text": "hello"})
        await c.post("/api/v1/audio/transcribe", **upload())
    speech, transcription = upstream.requests
    assert str(speech.url) == "https://gateway.example/v9/audio/speech"
    assert json.loads(speech.content)["model"] == "tts-custom"
    assert str(transcription.url) == "https://gateway.example/v9/audio/transcriptions"
    assert b"stt-custom" in transcription.content


def test_audio_settings_defaults() -> None:
    s = make_settings()
    assert (s.audio_transcribe_model, s.audio_tts_model) == ("gpt-4o-mini-transcribe", "gpt-4o-mini-tts")
    assert s.rate_limit_audio == "30/minute"


@pytest.mark.parametrize("status", [400, 415, 422])
async def test_upstream_rejecting_the_file_is_422_invalid_audio(status: int) -> None:
    app, _ = build(Upstream(lambda _r: httpx.Response(status, json={"error": {"message": "bad file"}})))
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload("audio/wav", data=b"not audio", name="x.wav"))
    assert r.status_code == 422 and r.json()["code"] == "invalid_audio"
    assert r.json()["detail"] == "The recording could not be read. Try recording again."
    assert r.headers["content-type"].startswith("application/problem+json")


@pytest.mark.parametrize("status", [401, 429, 500, 502, 503])
async def test_other_upstream_failures_stay_503(status: int) -> None:
    app, _ = build(Upstream(lambda _r: httpx.Response(status)))
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload())
    assert r.status_code == 503 and r.json()["code"] == "dependency_unavailable"


async def test_upstream_timeout_stays_503() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    app, _ = build(Upstream(boom))
    async with _http(app) as c:
        r = await c.post("/api/v1/audio/transcribe", **upload())
    assert r.status_code == 503
