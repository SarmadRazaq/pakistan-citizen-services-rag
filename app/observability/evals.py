"""`EvalResultsService`: a read-only view of the saved evaluation runs (`python -m evals.run`).

Each run is a directory under `EVAL_RESULTS_DIR` holding `metrics.json`, `per_question.csv` and
`answers.jsonl` (see `evals/run.py`). This service only reads them; it never runs an evaluation.

Safety rules:
- A run or config name must match `^[A-Za-z0-9._-]{1,80}$` and name a real directory directly under
  the results directory (symlinks that leave it are refused), so no path can escape it.
- The output never carries the server URL or an absolute filesystem path.
- A missing run, config or file is a 404; an unreadable or malformed file is a 503. Neither is a 500.
- Parsed files are cached by (path, mtime, size), so a re-run is picked up without a restart.

Headline run: the newest run with `judge=true` and `split="test"` (the one EVAL.md cites); if there
is none, the newest run.
"""

from __future__ import annotations

import csv
import json
import re
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypeVar, cast

import structlog

from app.core.errors import AppError, ErrorCode
from app.schemas import (
    EvalConfigMeta,
    EvalConfigResult,
    EvalFailedItem,
    EvalGoldenInfo,
    EvalMetrics,
    EvalQuestionList,
    EvalQuestionRow,
    EvalRunDetail,
    EvalRunInfo,
    EvalRunList,
    EvalRunSummary,
)

log = structlog.get_logger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
ANSWER_MAX_CHARS = 600
CACHE_MAX_ENTRIES = 32
_ABS_PATH_RE = re.compile(r"(?<![\w/\\.-])(?:[A-Za-z]:[\\/]|/|\\\\)[^\s'\"]*")

T = TypeVar("T")


def _scrub(text: str) -> str:
    """Replace anything that looks like an absolute filesystem path with `<path>`."""
    return _ABS_PATH_RE.sub("<path>", text)


def _scrub_value(value: Any) -> Any:
    if isinstance(value, str):
        return _scrub(value)
    if isinstance(value, list):
        return [_scrub_value(v) for v in value]
    if isinstance(value, dict):
        return {k: _scrub_value(v) for k, v in value.items()}
    return value


def _parse_dt(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _obj(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _str(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _int(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _counts(value: object) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    return {str(k): v for k, v in value.items() if isinstance(v, int) and not isinstance(v, bool)}


def _metrics(value: object) -> EvalMetrics:
    """Keep numeric metrics and nulls; drop anything else (e.g. a stray string)."""
    if not isinstance(value, dict):
        return {}
    out: EvalMetrics = {}
    for key, v in value.items():
        if v is None or (isinstance(v, int | float) and not isinstance(v, bool)):
            out[str(key)] = v
    return out


def _metric_groups(value: object) -> dict[str, EvalMetrics]:
    if not isinstance(value, dict):
        return {}
    return {str(k): _metrics(v) for k, v in value.items()}


def _opt_float(raw: str | None) -> float | None:
    if raw is None or raw.strip() == "":
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def _opt_bool(raw: str | None) -> bool | None:
    number = _opt_float(raw)
    if number is not None:
        return number != 0
    if raw is not None and raw.strip().lower() in ("true", "false"):
        return raw.strip().lower() == "true"
    return None


def _opt_str(raw: str | None) -> str | None:
    return raw if raw else None


def _truncate(text: str, limit: int = ANSWER_MAX_CHARS) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


class EvalResultsService:
    """Lists and reads saved evaluation runs. Pure file reads, safe to call from a worker thread."""

    def __init__(self, results_dir: Path) -> None:
        root = results_dir if results_dir.is_absolute() else PROJECT_ROOT / results_dir
        self._root = root
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[tuple[int, ...], object]] = {}

    # ------------------------------------------------------------ public

    def list_runs(self) -> EvalRunList:
        """Every readable run, newest first. A run with a corrupt `metrics.json` is skipped (and logged)."""
        runs: list[tuple[datetime, str, EvalRunSummary]] = []
        for entry in self._run_dirs():
            try:
                metrics = self._metrics_doc(entry)
            except AppError as exc:
                log.warning("evals.run_skipped", run=entry.name, reason=exc.detail)
                continue
            run = metrics["run"]
            golden = _obj(run.get("golden"))
            started = _parse_dt(run.get("started_at"))
            summary = EvalRunSummary(
                name=entry.name,
                started_at=started,
                split=_str(run.get("split")),
                judge=bool(run.get("judge")),
                judge_model=_str(run.get("judge_model")),
                evaluated=_int(golden.get("evaluated")),
                total=_int(golden.get("total")),
                configs=list(metrics["configs"]),
                headline=False,
            )
            runs.append((started or datetime.fromtimestamp(0, UTC), entry.name, summary))
        runs.sort(key=lambda t: (t[0], t[1]), reverse=True)
        items = [s for _, _, s in runs]
        headline = next((s for s in items if s.judge and s.split == "test"), items[0] if items else None)
        if headline is not None:
            headline.headline = True
        return EvalRunList(items=items)

    def get_run(self, name: str) -> EvalRunDetail:
        """The run block and, per config, its metrics, failure counts and failed items."""
        run_dir = self._run_dir(name)
        doc = self._metrics_doc(run_dir)
        run = doc["run"]
        golden = _obj(run.get("golden"))
        info = EvalRunInfo(
            name=run_dir.name,
            started_at=_parse_dt(run.get("started_at")),
            split=_str(run.get("split")),
            judge=bool(run.get("judge")),
            judge_model=_str(run.get("judge_model")),
            judge_prompt_version=_str(run.get("judge_prompt_version")),
            generation_models=[str(m) for m in run.get("generation_models") or [] if isinstance(m, str)],
            configs=list(doc["configs"]),
            command=_scrub(run["command"]) if isinstance(run.get("command"), str) else None,
            include_drafts=bool(run.get("include_drafts")),
            golden=EvalGoldenInfo(
                total=_int(golden.get("total")),
                evaluated=_int(golden.get("evaluated")),
                by_type=_counts(golden.get("by_type")),
                by_language=_counts(golden.get("by_language")),
                by_split=_counts(golden.get("by_split")),
                by_status=_counts(golden.get("by_status")),
                sha256=_str(golden.get("sha256")),
            ),
        )
        return EvalRunDetail(
            run=info,
            configs={cfg: self._config_result(body) for cfg, body in doc["configs"].items()},
        )

    def questions(self, name: str, config: str) -> EvalQuestionList:
        """The scored rows of one config, joined with the question and answer text."""
        run_dir = self._run_dir(name)
        configs = self._metrics_doc(run_dir)["configs"]
        if not NAME_RE.fullmatch(config) or config not in configs:
            raise AppError(ErrorCode.NOT_FOUND, "No such configuration in this run.")
        return EvalQuestionList(items=self._question_rows(run_dir).get(config, []))

    # ------------------------------------------------------------ paths

    def _run_dirs(self) -> list[Path]:
        try:
            root = self._root.resolve()
            entries = sorted(root.iterdir()) if root.is_dir() else []
        except OSError:
            return []
        return [e for e in entries if NAME_RE.fullmatch(e.name) and self._is_run_dir(e, root)]

    @staticmethod
    def _is_run_dir(entry: Path, root: Path) -> bool:
        try:
            return entry.is_dir() and entry.resolve().parent == root
        except OSError:
            return False

    def _run_dir(self, name: str) -> Path:
        not_found = AppError(ErrorCode.NOT_FOUND, "No such evaluation run.")
        if not NAME_RE.fullmatch(name) or name in (".", ".."):
            raise not_found
        try:
            root = self._root.resolve()
            candidate = root / name
            if not self._is_run_dir(candidate, root):
                raise not_found
            return candidate
        except OSError as exc:
            raise not_found from exc

    # ------------------------------------------------------------ cached file reads

    def _cached(self, path: Path, loader: Callable[[Path], T], *, also: Path | None = None) -> T:
        """`loader(path)`, cached until the mtime or size of `path` (or of the optional `also`) changes."""
        try:
            stat = path.stat()
        except FileNotFoundError as exc:
            raise AppError(ErrorCode.NOT_FOUND, f"{path.name} is missing for this run.") from exc
        except OSError as exc:
            raise self._unreadable(path) from exc
        extra = (0, 0)
        if also is not None:
            try:
                other = also.stat()
                extra = (other.st_mtime_ns, other.st_size)
            except OSError:
                pass  # an optional file that is absent
        stamp = (stat.st_mtime_ns, stat.st_size, *extra)
        key = str(path)
        with self._lock:
            hit = self._cache.get(key)
        if hit is not None and hit[0] == stamp:
            return cast("T", hit[1])
        try:
            value = loader(path)
        except AppError:
            raise
        except (OSError, ValueError, UnicodeError, csv.Error) as exc:
            log.warning("evals.file_unreadable", file=path.name, error=type(exc).__name__)
            raise self._unreadable(path) from exc
        with self._lock:
            if len(self._cache) >= CACHE_MAX_ENTRIES and key not in self._cache:
                self._cache.pop(next(iter(self._cache)))
            self._cache[key] = (stamp, value)
        return value

    @staticmethod
    def _unreadable(path: Path) -> AppError:
        return AppError(
            ErrorCode.DEPENDENCY_UNAVAILABLE,
            f"The saved evaluation file {path.name} could not be read. Re-run `python -m evals.run`.",
        )

    def _metrics_doc(self, run_dir: Path) -> dict[str, Any]:
        """Parsed `metrics.json`, checked to hold a `run` object and a `configs` object."""
        return self._cached(run_dir / "metrics.json", _load_metrics)

    def _question_rows(self, run_dir: Path) -> dict[str, list[EvalQuestionRow]]:
        """Rows per config. `answers.jsonl` is optional: without it the text fields stay empty."""
        answers_path = run_dir / "answers.jsonl"
        return self._cached(
            run_dir / "per_question.csv",
            lambda csv_path: self._join(csv_path, answers_path),
            also=answers_path,
        )

    @staticmethod
    def _join(csv_path: Path, answers_path: Path) -> dict[str, list[EvalQuestionRow]]:
        texts = _load_answers(answers_path) if answers_path.exists() else {}
        out: dict[str, list[EvalQuestionRow]] = {}
        for raw in _load_csv(csv_path):
            config, qid = raw.get("config", ""), raw.get("id", "")
            if not config or not qid:
                continue
            question, answer = texts.get((config, qid), (None, None))
            out.setdefault(config, []).append(
                EvalQuestionRow(
                    id=qid,
                    type=_opt_str(raw.get("type")),
                    language=_opt_str(raw.get("language")),
                    question=question,
                    answer=answer,
                    refused=_opt_bool(raw.get("refused")),
                    failure_category=_opt_str(raw.get("failure_category")),
                    judge_correctness=_opt_float(raw.get("judge_correctness")),
                    citation_valid=_opt_bool(raw.get("citation_valid")),
                    latency_ms=_opt_float(raw.get("latency_ms")),
                    judge_rationale=_opt_str(raw.get("judge_rationale")),
                )
            )
        return out

    # ------------------------------------------------------------ shaping

    @staticmethod
    def _config_result(body: dict[str, Any]) -> EvalConfigResult:
        meta = _obj(body.get("meta"))
        overrides = _obj(meta.get("overrides"))
        failed: list[EvalFailedItem] = []
        for item in body.get("failed_items") or []:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                failed.append(
                    EvalFailedItem(
                        id=item["id"],
                        type=_str(item.get("type")),
                        language=_str(item.get("language")),
                        category=_str(item.get("category")) or "unknown",
                        detail=_str(item.get("detail")),
                    )
                )
        return EvalConfigResult(
            meta=EvalConfigMeta(
                kind=_str(meta.get("kind")),
                description=_str(meta.get("description")),
                baseline=bool(meta.get("baseline")),
                model=_str(meta.get("model")),
                override_honoured=_str(meta.get("override_honoured")),
                overrides=_scrub_value(overrides),
            ),
            overall=_metrics(body.get("overall")),
            by_type=_metric_groups(body.get("by_type")),
            by_language=_metric_groups(body.get("by_language")),
            failures=_counts(body.get("failures")),
            failed_items=failed,
        )


# ---------------------------------------------------------------- file loaders


def _load_metrics(path: Path) -> dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(doc, dict)
        or not isinstance(doc.get("run"), dict)
        or not isinstance(doc.get("configs"), dict)
    ):
        raise ValueError("metrics.json has no run/configs objects")
    if any(not isinstance(v, dict) for v in doc["configs"].values()):
        raise ValueError("metrics.json has a malformed config")
    return doc


def _load_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames is None or "config" not in reader.fieldnames or "id" not in reader.fieldnames:
            raise ValueError("per_question.csv has no config/id columns")
        return [{k: (v or "") for k, v in row.items() if k is not None} for row in reader]


def _load_answers(path: Path) -> dict[tuple[str, str], tuple[str | None, str | None]]:
    """(config, id) -> (question, answer cut to 600 characters). Unparseable lines are skipped."""
    out: dict[tuple[str, str], tuple[str | None, str | None]] = {}
    with path.open(encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if (
                not isinstance(rec, dict)
                or not isinstance(rec.get("config"), str)
                or not isinstance(rec.get("id"), str)
            ):
                continue
            question, answer = _str(rec.get("question")), _str(rec.get("answer"))
            out[(rec["config"], rec["id"])] = (question, _truncate(answer) if answer is not None else None)
    return out
