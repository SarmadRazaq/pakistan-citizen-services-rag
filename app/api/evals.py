"""Saved evaluation results (read-only): the numbers behind EVAL.md, shown on the Evaluation page."""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.api.deps import EvalResultsServiceDep, TenantDep
from app.api.responses import problems
from app.schemas import EvalQuestionList, EvalRunDetail, EvalRunList

router = APIRouter(prefix="/evals", tags=["evals"])


@router.get(
    "/runs",
    response_model=EvalRunList,
    summary="Saved evaluation runs, newest first; one is marked as the headline run",
    responses=problems(401),
)
def list_runs(tenant: TenantDep, service: EvalResultsServiceDep) -> EvalRunList:
    return service.list_runs()


@router.get(
    "/runs/{name}",
    response_model=EvalRunDetail,
    summary="One run: facts about it and, per configuration, its metrics and failures",
    responses=problems(401, 404, 503),
)
def get_run(name: str, tenant: TenantDep, service: EvalResultsServiceDep) -> EvalRunDetail:
    return service.get_run(name)


@router.get(
    "/runs/{name}/questions",
    response_model=EvalQuestionList,
    summary="The scored questions of one configuration, with the question and answer text",
    responses=problems(401, 404, 503),
)
def list_questions(
    name: str,
    tenant: TenantDep,
    service: EvalResultsServiceDep,
    config: str = Query(description="A configuration name from the run"),
) -> EvalQuestionList:
    return service.questions(name, config)
