"""Saved chats (ADR 0002): list, create, read, rename and delete. Logic lives in ConversationService."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, status

from app.api.deps import ConversationServiceDep, TenantDep
from app.api.responses import problems
from app.schemas import (
    ConversationCreate,
    ConversationDetail,
    ConversationOut,
    ConversationPatch,
    Page,
)

router = APIRouter(prefix="/conversations", tags=["conversations"])


@router.get(
    "",
    response_model=Page[ConversationOut],
    summary="My saved chats, newest first",
    responses=problems(401, 422),
)
async def list_conversations(
    tenant: TenantDep,
    service: ConversationServiceDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: str | None = None,
    q: Annotated[
        str | None,
        Query(max_length=200, description="Case-insensitive substring of the title; blank means no filter"),
    ] = None,
) -> Page[ConversationOut]:
    return await service.list(tenant, limit=limit, cursor=cursor, q=q)


@router.post(
    "",
    response_model=ConversationOut,
    status_code=status.HTTP_201_CREATED,
    summary="Start an empty chat",
    responses=problems(401, 422),
)
async def create_conversation(
    tenant: TenantDep, service: ConversationServiceDep, body: ConversationCreate | None = None
) -> ConversationOut:
    return await service.create(tenant, body.title if body else None)


@router.get(
    "/{conversation_id}",
    response_model=ConversationDetail,
    summary="One chat with all its messages",
    responses=problems(401, 404),
)
async def get_conversation(
    tenant: TenantDep, service: ConversationServiceDep, conversation_id: str
) -> ConversationDetail:
    return await service.get(tenant, conversation_id)


@router.patch(
    "/{conversation_id}",
    response_model=ConversationOut,
    summary="Rename a chat",
    responses=problems(401, 404, 422),
)
async def rename_conversation(
    tenant: TenantDep, service: ConversationServiceDep, conversation_id: str, body: ConversationPatch
) -> ConversationOut:
    return await service.rename(tenant, conversation_id, body.title)


@router.delete(
    "/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete one chat and its messages",
    responses=problems(401, 404),
)
async def delete_conversation(
    tenant: TenantDep, service: ConversationServiceDep, conversation_id: str
) -> None:
    await service.delete(tenant, conversation_id)


@router.delete(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete all my chats",
    responses=problems(401),
)
async def delete_all_conversations(tenant: TenantDep, service: ConversationServiceDep) -> None:
    await service.delete_all(tenant)
