"""Voice (ADR 0002): /audio/transcribe and /audio/speech. Logic lives in AudioService (app/chat/audio.py)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import StreamingResponse

from app.api.deps import AudioServiceDep, SettingsDep, TenantDep
from app.api.responses import problems
from app.chat.audio import Language, resolve_audio_type
from app.core.errors import AppError, ErrorCode
from app.schemas import SpeechRequest, TranscriptionOut

router = APIRouter(prefix="/audio", tags=["audio"])

_READ_CHUNK = 1024 * 1024
_MP3: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "MP3 audio",
        "content": {"audio/mpeg": {"schema": {"type": "string", "format": "binary"}}},
    }
}


@router.post(
    "/transcribe",
    response_model=TranscriptionOut,
    summary="Speech to text (webm, ogg, mp4, mpeg or wav up to AUDIO_MAX_MB)",
    responses=problems(400, 401, 413, 415, 422, 429, 503),
)
async def transcribe(
    tenant: TenantDep,
    service: AudioServiceDep,
    settings: SettingsDep,
    file: Annotated[UploadFile, File(description="The recording")],
    language: Annotated[Language | None, Form(description="`en` or `ur`; omit to auto-detect")] = None,
) -> TranscriptionOut:
    service.require_configured()
    limit = settings.audio_max_bytes
    too_large = AppError(
        ErrorCode.FILE_TOO_LARGE,
        f"The recording is larger than {settings.audio_max_mb} MB.",
        extra={"limit_bytes": limit},
    )
    content_type = resolve_audio_type(file.content_type, file.filename)
    if content_type is None:
        raise AppError(ErrorCode.UNSUPPORTED_MEDIA_TYPE, "Upload a webm, ogg, mp4, mpeg or wav recording.")
    if file.size is not None and file.size > limit:
        raise too_large
    chunks: list[bytes] = []
    size = 0
    while chunk := await file.read(_READ_CHUNK):
        size += len(chunk)
        if size > limit:
            raise too_large
        chunks.append(chunk)
    if size == 0:
        raise AppError(ErrorCode.EMPTY_FILE, "The recording is empty.")
    text = await service.transcribe(b"".join(chunks), content_type=content_type, language=language)
    return TranscriptionOut(text=text)


@router.post(
    "/speech",
    summary="Text to speech: an MP3 stream",
    response_class=StreamingResponse,
    responses={**_MP3, **problems(401, 422, 429, 503)},
)
async def speech(tenant: TenantDep, service: AudioServiceDep, body: SpeechRequest) -> StreamingResponse:
    audio = await service.speech(body.text, body.voice)
    return StreamingResponse(audio, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})
