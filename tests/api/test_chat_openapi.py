"""The OpenAPI document carries the ADR 0002 contract the frontend is generated from."""

from __future__ import annotations

from typing import Any

import pytest

from app.core.health import HealthService
from app.main import create_app
from app.protocols import LLMClient, StreamingLLMClient
from tests.conftest import ok_probe
from tests.fakes import FakeLLM, FakeStreamingLLM


@pytest.fixture
def spec() -> dict[str, Any]:
    app = create_app(health_service=HealthService([ok_probe("qdrant")], timeout_s=1.0))
    return app.openapi()


def test_routes_and_methods(spec: dict[str, Any]) -> None:
    paths = spec["paths"]
    expected = {
        "/api/v1/ask/stream": {"post"},
        "/api/v1/conversations": {"get", "post", "delete"},
        "/api/v1/conversations/{conversation_id}": {"get", "patch", "delete"},
        "/api/v1/memories": {"get", "post", "delete"},
        "/api/v1/memories/{memory_id}": {"delete"},
        "/api/v1/audio/transcribe": {"post"},
        "/api/v1/audio/speech": {"post"},
    }
    for path, methods in expected.items():
        assert methods <= set(paths[path]), path


def test_status_codes_and_media_types(spec: dict[str, Any]) -> None:
    paths = spec["paths"]
    assert "text/event-stream" in paths["/api/v1/ask/stream"]["post"]["responses"]["200"]["content"]
    assert "audio/mpeg" in paths["/api/v1/audio/speech"]["post"]["responses"]["200"]["content"]
    assert "201" in paths["/api/v1/conversations"]["post"]["responses"]
    assert "204" in paths["/api/v1/conversations"]["delete"]["responses"]
    assert "201" in paths["/api/v1/memories"]["post"]["responses"]
    assert {"413", "415", "503"} <= set(paths["/api/v1/audio/transcribe"]["post"]["responses"])


def test_schemas_carry_the_new_fields(spec: dict[str, Any]) -> None:
    schemas = spec["components"]["schemas"]
    assert {"conversation_id", "use_memory"} <= set(schemas["AskRequest"]["properties"])
    assert {"conversation_id", "message_id", "standalone_question"} <= set(
        schemas["AskResponse"]["properties"]
    )
    assert {"id", "title", "created_at", "updated_at", "message_count"} <= set(
        schemas["ConversationOut"]["properties"]
    )
    assert "messages" in schemas["ConversationDetail"]["properties"]
    assert {"id", "role", "content", "created_at", "response"} <= set(schemas["ChatMessageOut"]["properties"])
    assert {"id", "content", "created_at", "source"} <= set(schemas["MemoryOut"]["properties"])
    assert schemas["MemoryOut"]["properties"]["source"]["enum"] == ["auto", "manual"]
    assert schemas["SpeechRequest"]["properties"]["voice"]["default"] == "nova"
    assert schemas["AskRequest"]["properties"]["use_memory"]["default"] is True


def test_the_streaming_fake_matches_the_streaming_protocol() -> None:
    assert isinstance(FakeLLM(), LLMClient) and not isinstance(FakeLLM(), StreamingLLMClient)
    assert isinstance(FakeStreamingLLM(), StreamingLLMClient)
