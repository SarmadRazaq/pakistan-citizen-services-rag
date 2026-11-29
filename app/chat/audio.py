"""Voice (ADR 0002 decision 5): speech-to-text and text-to-speech through the OpenAI audio API.

The calls go from the backend so the API key never reaches the browser. They use the same base URL
and key as the chat models (`LLM_BASE_URL`, `LLM_API_KEY` / `OPENAI_API_KEY`). Nothing is stored and
the transcribed or spoken text is never logged. A missing key or an upstream failure is a 503.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Literal

import httpx
import structlog

from app.config import Settings
from app.core.errors import AppError, ErrorCode

log = structlog.get_logger(__name__)

# Base media types a browser recorder or a file picker produces (any `;codecs=...` is ignored).
ALLOWED_AUDIO_TYPES: dict[str, str] = {
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "application/ogg": ".ogg",
    "audio/mp4": ".mp4",
    "audio/x-m4a": ".m4a",
    "audio/m4a": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
}
# Used only when the client sent no useful content type.
_EXTENSION_TYPES = {
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".mp4": "audio/mp4",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".mpeg": "audio/mpeg",
    ".mpga": "audio/mpeg",
    ".wav": "audio/wav",
}
_GENERIC_TYPES = {"", "application/octet-stream", "binary/octet-stream"}

Language = Literal["en", "ur"]


def resolve_audio_type(content_type: str | None, file_name: str | None) -> str | None:
    """The allowed base media type of an upload, or None when it is not one of them."""
    base = (content_type or "").split(";", 1)[0].strip().lower()
    if base in ALLOWED_AUDIO_TYPES:
        return base
    if base in _GENERIC_TYPES:
        suffix = ("." + (file_name or "").rsplit(".", 1)[-1].lower()) if "." in (file_name or "") else ""
        return _EXTENSION_TYPES.get(suffix)
    return None


# Upstream statuses that mean "this file is not usable audio" (not "the service is down").
_REJECTED_AUDIO_STATUSES = frozenset({400, 415, 422})


class AudioService:
    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self._settings = settings
        self._client = client
        self._owns_client = client is None

    @property
    def configured(self) -> bool:
        return bool(self._settings.llm_key)

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient()
        return self._client

    def require_configured(self) -> None:
        """503 when there is no API key (checked before a recording is read)."""
        self._headers()

    def _headers(self) -> dict[str, str]:
        key = self._settings.llm_key
        if not key:
            raise AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, "Voice is not configured on this server.")
        return {"Authorization": f"Bearer {key}"}

    def _url(self, path: str) -> str:
        return f"{self._settings.llm_base_url.rstrip('/')}{path}"

    def _timeout(self) -> httpx.Timeout:
        return httpx.Timeout(self._settings.audio_timeout_s, connect=5.0)

    @staticmethod
    def _unavailable() -> AppError:
        return AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, "The voice service is unavailable right now.")

    async def transcribe(self, audio: bytes, *, content_type: str, language: Language | None = None) -> str:
        headers = self._headers()
        data = {"model": self._settings.audio_transcribe_model, "response_format": "json"}
        if language:
            data["language"] = language
        files = {"file": ("audio" + ALLOWED_AUDIO_TYPES.get(content_type, ".webm"), audio, content_type)}
        try:
            response = await self._http().post(
                self._url("/audio/transcriptions"),
                headers=headers,
                data=data,
                files=files,
                timeout=self._timeout(),
            )
        except httpx.HTTPError as exc:
            log.warning("audio.transcribe_failed", reason=type(exc).__name__)
            raise self._unavailable() from exc
        if response.status_code in _REJECTED_AUDIO_STATUSES:  # the provider could not read the file
            log.warning("audio.transcribe_rejected", status=response.status_code)
            raise AppError(ErrorCode.INVALID_AUDIO, "The recording could not be read. Try recording again.")
        if response.status_code != 200:
            log.warning("audio.transcribe_failed", status=response.status_code)
            raise self._unavailable()
        try:
            text = response.json()["text"]
        except (ValueError, KeyError, TypeError) as exc:
            log.warning("audio.transcribe_bad_response")
            raise self._unavailable() from exc
        return str(text).strip()

    async def speech(self, text: str, voice: str) -> AsyncIterator[bytes]:
        """Open the upstream request, check it, and return the MP3 bytes as an async iterator.

        Failures raise before the first byte, so the route can still answer with a normal 503.
        """
        headers = self._headers()
        client = self._http()
        request = client.build_request(
            "POST",
            self._url("/audio/speech"),
            headers=headers,
            json={
                "model": self._settings.audio_tts_model,
                "input": text,
                "voice": voice,
                "response_format": "mp3",
            },
            timeout=self._timeout(),
        )
        try:
            response = await client.send(request, stream=True)
        except httpx.HTTPError as exc:
            log.warning("audio.speech_failed", reason=type(exc).__name__)
            raise self._unavailable() from exc
        if response.status_code != 200:
            await response.aclose()
            log.warning("audio.speech_failed", status=response.status_code)
            raise self._unavailable()

        async def body() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_bytes():
                    yield chunk
            except httpx.HTTPError as exc:  # the audio is cut short: the browser sees a short file
                log.warning("audio.speech_interrupted", reason=type(exc).__name__)
            finally:
                await response.aclose()

        return body()

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None
