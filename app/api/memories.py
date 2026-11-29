"""Long-term memory (ADR 0002): list, add and delete the facts the assistant remembers about me."""

from __future__ import annotations

from fastapi import APIRouter, status

from app.api.deps import MemoryServiceDep, TenantDep
from app.api.responses import problems
from app.schemas import MemoryCreate, MemoryList, MemoryOut

router = APIRouter(prefix="/memories", tags=["memories"])


@router.get(
    "",
    response_model=MemoryList,
    summary="What the assistant remembers about me, newest first",
    responses=problems(401),
)
async def list_memories(tenant: TenantDep, service: MemoryServiceDep) -> MemoryList:
    return await service.list(tenant)


@router.post(
    "",
    response_model=MemoryOut,
    status_code=status.HTTP_201_CREATED,
    summary="Add a memory by hand (50 at most; past that the oldest automatic one is dropped)",
    responses=problems(400, 401, 413, 422),
)
async def add_memory(tenant: TenantDep, service: MemoryServiceDep, body: MemoryCreate) -> MemoryOut:
    return await service.add(tenant, body.content)


@router.delete(
    "/{memory_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Forget one memory",
    responses=problems(401, 404),
)
async def delete_memory(tenant: TenantDep, service: MemoryServiceDep, memory_id: str) -> None:
    await service.delete(tenant, memory_id)


@router.delete(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Forget everything",
    responses=problems(401),
)
async def delete_all_memories(tenant: TenantDep, service: MemoryServiceDep) -> None:
    await service.delete_all(tenant)
