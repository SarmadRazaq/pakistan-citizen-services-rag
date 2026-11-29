"""GET /api/v1/evals/*: the saved evaluation runs, read from a temporary results directory."""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from app.config import Settings
from app.core.tenancy import TenantContext
from app.schemas import EvalQuestionList, EvalRunDetail, EvalRunList

HEADLINE = "run-headline"
ABS_PATH = "F:/secret/project/evals/configs/R4.yaml"


def _config(*, baseline: bool, kind: str = "service", hit5: float | None = 0.9) -> dict[str, Any]:
    return {
        "meta": {
            "kind": kind,
            "description": "baseline config" if baseline else "a variant",
            "baseline": baseline,
            "source": ABS_PATH,
            "model": "gpt-4.1-mini",
            "override_honoured": "n/a",
            "overrides": {"retrieval_mode": "dense"} if not baseline else {},
        },
        "overall": {"n": 4, "hit@5": hit5, "refusal_f1": 0.5, "latency_p50_ms": 1200.0},
        "by_type": {"single_fact": {"n": 3, "hit@5": hit5}},
        "by_language": {"en": {"n": 2, "hit@5": hit5}, "ur": {"n": 2, "hit@5": None}},
        "by_split": {"test": {"n": 4}},
        "failures": {"ok": 3, "incorrect": 1},
        "failed_items": [
            {
                "id": "q2",
                "type": "single_fact",
                "language": "ur",
                "category": "incorrect",
                "detail": "Wrong fee.",
            }
        ],
    }


def _write_run(
    root: Path,
    name: str,
    *,
    started: str,
    judge: bool,
    split: str,
    configs: tuple[str, ...] = ("R4", "CB"),
    answers: bool = True,
    csv: bool = True,
) -> Path:
    run_dir = root / name
    run_dir.mkdir(parents=True)
    metrics = {
        "run": {
            "name": name,
            "started_at": started,
            "base_url": "http://127.0.0.1:8000",
            "split": split,
            "judge": judge,
            "judge_model": "gpt-4o" if judge else None,
            "judge_prompt_version": "judge-v1",
            "generation_models": ["gpt-4.1-mini"],
            "configs": list(configs),
            "command": f"python -m evals.run --split {split} --out C:\\Users\\me\\out --run-name {name}",
            "golden": {
                "path": "evals/golden_set.jsonl",
                "sha256": "abc",
                "total": 10,
                "evaluated": 4,
                "evaluated_ids": ["q1", "q2"],
                "by_type": {"single_fact": 3, "ambiguity": 1},
                "by_language": {"en": 2, "ur": 2},
                "by_split": {split: 4},
                "by_status": {"approved": 10},
            },
        },
        "configs": {
            c: _config(
                baseline=c == "R4",
                kind="closed_book" if c == "CB" else "service",
                hit5=None if c == "CB" else 0.9,
            )
            for c in configs
        },
    }
    (run_dir / "metrics.json").write_text(json.dumps(metrics), encoding="utf-8")
    if csv:
        rows = [
            "config,id,type,language,refused,failure_category,judge_correctness,citation_valid,latency_ms,judge_rationale"
        ]
        for c in configs:
            rows.append(f"{c},q1,single_fact,en,0,ok,2,1,1000,Good.")
            rows.append(f'{c},q2,single_fact,ur,1,incorrect,,,2500,"Said a wrong fee, with a comma."')
        (run_dir / "per_question.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
    if answers:
        lines = []
        for c in configs:
            lines.append(
                {
                    "config": c,
                    "id": "q1",
                    "question": "What is the fee?",
                    "answer": "PKR 500 [S1]",
                    "contexts": ["x"],
                }
            )
            lines.append({"config": c, "id": "q2", "question": "سوال", "answer": "long " * 400})
        (run_dir / "answers.jsonl").write_text(
            "\n".join(json.dumps(r) for r in lines) + "\nnot json\n", encoding="utf-8"
        )
    return run_dir


@pytest.fixture
def results(tmp_path: Path) -> Path:
    root = tmp_path / "results"
    root.mkdir()
    _write_run(root, "run-old", started="2025-01-01T10:00:00+00:00", judge=False, split="dev")
    _write_run(root, HEADLINE, started="2025-06-01T10:00:00+00:00", judge=True, split="test")
    _write_run(
        root, "run-newest", started="2025-09-01T10:00:00+00:00", judge=False, split="all", configs=("R4",)
    )
    _write_run(root, "run-no-csv", started="2025-02-01T10:00:00+00:00", judge=True, split="all", csv=False)
    (root / "run-corrupt").mkdir()
    (root / "run-corrupt" / "metrics.json").write_text("{not json", encoding="utf-8")
    (root / "not-a-run").mkdir()  # no metrics.json: skipped
    (root / "stray.txt").write_text("x", encoding="utf-8")
    return root


@pytest.fixture
def settings(results: Path) -> Settings:
    return Settings(_env_file=None, app_env="test", log_level="WARNING", eval_results_dir=results)  # type: ignore[call-arg]


async def _get(make_app: Callable[..., FastAPI], tenant: TenantContext | None, url: str) -> httpx.Response:
    transport = httpx.ASGITransport(app=make_app(tenant=tenant), raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        return await c.get(url)


async def test_requires_auth(make_app: Callable[..., FastAPI]) -> None:
    for url in (
        "/api/v1/evals/runs",
        f"/api/v1/evals/runs/{HEADLINE}",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=R4",
    ):
        r = await _get(make_app, None, url)
        assert r.status_code == 401, url


async def test_list_is_newest_first_with_one_headline(
    make_app: Callable[..., FastAPI], user_a: TenantContext
) -> None:
    r = await _get(make_app, user_a, "/api/v1/evals/runs")
    assert r.status_code == 200, r.text
    body = EvalRunList.model_validate(r.json())
    assert [i.name for i in body.items] == ["run-newest", HEADLINE, "run-no-csv", "run-old"]
    assert [i.name for i in body.items if i.headline] == [HEADLINE]  # newest judged test run, not newest
    head = body.items[1]
    assert (head.split, head.judge, head.judge_model, head.evaluated, head.total) == (
        "test",
        True,
        "gpt-4o",
        4,
        10,
    )
    assert head.configs == ["R4", "CB"]


async def test_headline_falls_back_to_newest(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path
) -> None:
    for name in (HEADLINE,):
        (results / name / "metrics.json").unlink()
    body = EvalRunList.model_validate((await _get(make_app, user_a, "/api/v1/evals/runs")).json())
    assert [i.name for i in body.items if i.headline] == ["run-newest"]


def _wipe(results: Path) -> None:
    for child in results.iterdir():
        if child.is_dir():
            for f in child.iterdir():
                f.unlink()
            child.rmdir()


async def test_empty_or_missing_results_dir(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path
) -> None:
    _wipe(results)
    r = await _get(make_app, user_a, "/api/v1/evals/runs")
    assert r.status_code == 200 and r.json() == {"items": []}


async def test_detail_strips_paths_and_urls(make_app: Callable[..., FastAPI], user_a: TenantContext) -> None:
    r = await _get(make_app, user_a, f"/api/v1/evals/runs/{HEADLINE}")
    assert r.status_code == 200, r.text
    text = r.text
    for leaked in ("base_url", "127.0.0.1", "F:/", "secret", "C:\\\\", "C:\\", "source", "evaluated_ids"):
        assert leaked not in text, leaked
    body = EvalRunDetail.model_validate(r.json())
    assert body.run.command == f"python -m evals.run --split test --out <path> --run-name {HEADLINE}"
    assert body.run.golden.by_language == {"en": 2, "ur": 2}
    assert list(body.configs) == ["R4", "CB"]
    r4, cb = body.configs["R4"], body.configs["CB"]
    assert r4.meta.baseline and not cb.meta.baseline and cb.meta.kind == "closed_book"
    assert r4.overall["hit@5"] == 0.9 and cb.overall["hit@5"] is None
    assert r4.by_language["ur"]["hit@5"] is None
    assert r4.failures == {"ok": 3, "incorrect": 1}
    assert r4.failed_items[0].id == "q2" and r4.failed_items[0].detail == "Wrong fee."


async def test_questions_join_answers_and_truncate(
    make_app: Callable[..., FastAPI], user_a: TenantContext
) -> None:
    r = await _get(make_app, user_a, f"/api/v1/evals/runs/{HEADLINE}/questions?config=R4")
    assert r.status_code == 200, r.text
    items = EvalQuestionList.model_validate(r.json()).items
    assert [i.id for i in items] == ["q1", "q2"]
    q1, q2 = items
    assert (q1.question, q1.answer, q1.refused, q1.citation_valid) == (
        "What is the fee?",
        "PKR 500 [S1]",
        False,
        True,
    )
    assert q1.judge_correctness == 2 and q1.latency_ms == 1000 and q1.failure_category == "ok"
    assert q2.question == "سوال" and q2.refused is True
    assert q2.answer is not None and len(q2.answer) <= 600 and q2.answer.endswith("…")
    assert q2.judge_correctness is None and q2.citation_valid is None
    assert q2.judge_rationale == "Said a wrong fee, with a comma."
    assert "contexts" not in r.text


async def test_questions_without_answers_file_still_work(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path
) -> None:
    (results / HEADLINE / "answers.jsonl").unlink()
    r = await _get(make_app, user_a, f"/api/v1/evals/runs/{HEADLINE}/questions?config=CB")
    assert r.status_code == 200
    assert [(i.id, i.question, i.answer) for i in EvalQuestionList.model_validate(r.json()).items] == [
        ("q1", None, None),
        ("q2", None, None),
    ]


async def test_changed_file_is_re_read(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path
) -> None:
    app = make_app(tenant=user_a)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        first = (await c.get(f"/api/v1/evals/runs/{HEADLINE}")).json()
        path = results / HEADLINE / "metrics.json"
        doc = json.loads(path.read_text(encoding="utf-8"))
        doc["configs"]["R4"]["overall"]["hit@5"] = 0.123
        path.write_text(json.dumps(doc), encoding="utf-8")
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
        second = (await c.get(f"/api/v1/evals/runs/{HEADLINE}")).json()
    assert first["configs"]["R4"]["overall"]["hit@5"] == 0.9
    assert second["configs"]["R4"]["overall"]["hit@5"] == 0.123


@pytest.mark.parametrize(
    "url",
    [
        "/api/v1/evals/runs/nope",
        "/api/v1/evals/runs/run-headline-x",
        "/api/v1/evals/runs/not-a-run",  # a directory without metrics.json
        "/api/v1/evals/runs/stray.txt",  # a file, not a run
        "/api/v1/evals/runs/..",
        "/api/v1/evals/runs/%2e%2e",
        "/api/v1/evals/runs/%2E%2E%2F%2E%2E%2Fetc",
        "/api/v1/evals/runs/..%5C..%5Csecret",
        "/api/v1/evals/runs/%2Fetc%2Fpasswd",
        "/api/v1/evals/runs/C%3A%5CWindows",
        "/api/v1/evals/runs/run-headline%00",
        f"/api/v1/evals/runs/{'a' * 81}",
        "/api/v1/evals/runs/%2e%2e/questions?config=R4",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=nope",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=..",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=%2e%2e%2F%2e%2e",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=C%3A%5Cx",
        f"/api/v1/evals/runs/{HEADLINE}/questions?config=",
    ],
)
async def test_unknown_names_and_traversal_are_404(
    make_app: Callable[..., FastAPI], user_a: TenantContext, url: str
) -> None:
    r = await _get(make_app, user_a, url)
    assert r.status_code == 404, (url, r.text)
    assert "evals/results" not in r.text and "secret" not in r.text


async def test_missing_questions_file_is_404(make_app: Callable[..., FastAPI], user_a: TenantContext) -> None:
    r = await _get(make_app, user_a, "/api/v1/evals/runs/run-no-csv/questions?config=R4")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_corrupt_files_are_503_not_500(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path
) -> None:
    r = await _get(make_app, user_a, "/api/v1/evals/runs/run-corrupt")
    assert r.status_code == 503, r.text
    assert r.json()["code"] == "dependency_unavailable"
    assert str(results) not in r.text
    # a run whose metrics.json parses but has the wrong shape
    (results / "run-corrupt" / "metrics.json").write_text(json.dumps({"run": 1}), encoding="utf-8")
    assert (await _get(make_app, user_a, "/api/v1/evals/runs/run-corrupt")).status_code == 503
    # a CSV without the expected columns
    (results / HEADLINE / "per_question.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    r = await _get(make_app, user_a, f"/api/v1/evals/runs/{HEADLINE}/questions?config=R4")
    assert r.status_code == 503, r.text
    # the list still works, and skips the unreadable run
    listing = await _get(make_app, user_a, "/api/v1/evals/runs")
    assert listing.status_code == 200
    assert "run-corrupt" not in [i["name"] for i in listing.json()["items"]]


async def test_symlink_out_of_the_results_dir_is_404(
    make_app: Callable[..., FastAPI], user_a: TenantContext, results: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    _write_run(outside, "elsewhere", started="2025-10-01T10:00:00+00:00", judge=True, split="test")
    try:
        (results / "linked").symlink_to(outside / "elsewhere", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks are not available here")
    assert (await _get(make_app, user_a, "/api/v1/evals/runs/linked")).status_code == 404
    listing = await _get(make_app, user_a, "/api/v1/evals/runs")
    assert "linked" not in [i["name"] for i in listing.json()["items"]]


def test_openapi_documents_the_routes() -> None:
    from app.core.health import HealthService
    from app.main import create_app
    from tests.conftest import ok_probe

    spec = create_app(health_service=HealthService([ok_probe("qdrant")], timeout_s=1.0)).openapi()
    paths = spec["paths"]
    assert set(paths["/api/v1/evals/runs"]) == {"get"}
    assert {"401", "404", "503"} <= set(paths["/api/v1/evals/runs/{name}"]["get"]["responses"])
    questions = paths["/api/v1/evals/runs/{name}/questions"]["get"]
    assert any(p["name"] == "config" and p["required"] for p in questions["parameters"])
    schemas = spec["components"]["schemas"]
    assert {"id", "question", "answer", "judge_correctness", "failure_category"} <= set(
        schemas["EvalQuestionRow"]["properties"]
    )
    assert {"name", "started_at", "headline", "configs"} <= set(schemas["EvalRunSummary"]["properties"])
