"""Context selection beyond the rerank cut: dense safety net, table siblings, per-document cap, the gate."""

from __future__ import annotations

from collections.abc import Sequence

import pytest

from app.config import Settings
from app.core.eval_overrides import EvalOverrides
from app.core.tenancy import Role, TenantContext
from app.protocols import (
    Candidate,
    Embedding,
    RetrievalQuery,
    RetrievalResult,
    ScoredPoint,
)
from app.retrieval.retriever import HybridRetriever
from tests.fakes import FakeEmbedder, InMemoryVectorStore, make_payload

PUBLIC = "u_public"
CTX = TenantContext.for_user("u_x", Role.USER)


class ScriptedStore(InMemoryVectorStore):
    """Returns fixed points with chosen dense similarities, whatever the query."""

    def __init__(self, points: list[ScoredPoint]) -> None:
        super().__init__()
        self._points = points

    async def hybrid_search(  # type: ignore[override]
        self, ctx: TenantContext, query: Embedding, **kwargs: object
    ) -> list[ScoredPoint]:
        return list(self._points)


class FixedReranker:
    model_name = "fixed"

    def __init__(self, by_text: dict[str, float], default: float = 0.0) -> None:
        self.by_text, self.default = by_text, default
        self.passages: list[str] = []

    async def rerank(self, query: str, passages: Sequence[str]) -> list[float]:
        self.passages = list(passages)
        return [self.by_text.get(p, self.default) for p in passages]


def sp(
    text: str,
    sim: float,
    doc: str = "d",
    index: int = 0,
    *,
    table: bool = False,
    section: tuple[str, ...] = (),
) -> ScoredPoint:
    payload = make_payload(
        doc, text, chunk_index=index, is_table=table, section_path=section, chunk_hash=f"{doc}-{index}-{text}"
    )
    return ScoredPoint(f"{doc}-{index}-{text[:8]}", PUBLIC, payload, similarity=sim)


async def _run(
    settings: Settings,
    points: list[ScoredPoint],
    scores: dict[str, float],
    *,
    context_k: int = 5,
    overrides: EvalOverrides | None = None,
    **changes: object,
) -> RetrievalResult:
    s = settings.model_copy(update=changes)
    retriever = HybridRetriever(s, FakeEmbedder(), ScriptedStore(points), FixedReranker(scores))  # type: ignore[arg-type]
    return await retriever.retrieve(
        CTX, RetrievalQuery(variants=("q",), context_k=context_k, overrides=overrides)
    )


def kept(result: RetrievalResult) -> dict[str, str | None]:
    return {c.point.payload.text: c.kept_by for c in result.context}


async def test_dense_safety_net_adds_strong_dense_chunks_the_reranker_demoted(settings: Settings) -> None:
    points = [sp("a", 0.50, "d1"), sp("table", 0.72, "d2"), sp("b", 0.30, "d3")]
    result = await _run(settings, points, {"a": 0.9, "table": 0.03, "b": 0.01})
    assert kept(result) == {"a": "rerank", "table": "dense"}
    assert result.max_similarity == pytest.approx(0.72)


async def test_dense_safety_net_adds_at_most_dense_keep_k_and_respects_threshold(
    settings: Settings,
) -> None:
    points = [sp(f"x{i}", 0.9 - i * 0.01, f"d{i}") for i in range(4)] + [sp("low", 0.59, "dz")]
    result = await _run(settings, points, {}, dense_keep_k=2)
    # Nothing passes tau_keep: the "at least one" fallback is the first candidate, plus 2 by dense.
    by = kept(result)
    assert sum(1 for v in by.values() if v == "dense") == 2
    assert "low" not in by
    off = await _run(settings, points, {}, dense_keep_k=0)
    assert len(off.context) == 1


async def test_chunk_already_kept_by_rerank_is_not_marked_dense(settings: Settings) -> None:
    result = await _run(settings, [sp("a", 0.95, "d1")], {"a": 0.8})
    assert kept(result) == {"a": "rerank"}


async def test_table_sibling_is_pulled_in(settings: Settings) -> None:
    sec = ("Fees", "Marital Status")
    points = [
        sp("| a | b |\n|---|---|\n| 1 | 2 |", 0.5, "d", 4, table=True, section=sec),
        sp("| c | d |\n|---|---|\n| 3 | 4 |", 0.2, "d", 5, table=True, section=sec),
        sp("| f | g |\n|---|---|\n| 6 | 7 |", 0.2, "d", 9, table=True, section=sec),  # not adjacent
        sp("prose", 0.2, "d", 3, section=sec),  # adjacent but not a table
        sp("| e |\n|---|\n| 5 |", 0.2, "d", 3, table=True, section=("Other",)),  # other section
    ]
    first = points[0].payload.text
    result = await _run(settings, points, {first: 0.5}, tau_keep_dense=0.99)
    by = {(c.point.payload.chunk_index, c.point.payload.section_path): c.kept_by for c in result.context}
    assert by == {(4, sec): "rerank", (5, sec): "table_sibling"}
    off = await _run(settings, points, {first: 0.5}, tau_keep_dense=0.99, table_sibling_context=False)
    assert len(off.context) == 1


async def test_per_document_cap_lets_a_second_document_in(settings: Settings) -> None:
    points = [sp(f"a{i}", 0.4, "d1", i) for i in range(4)] + [sp("other", 0.4, "d2")]
    scores = {"a0": 0.9, "a1": 0.8, "a2": 0.7, "a3": 0.6, "other": 0.5}
    result = await _run(settings, points, scores, context_k=3, tau_keep_dense=0.99)
    assert set(kept(result)) == {"a0", "a1", "other"}
    roomy = await _run(settings, points, scores, context_k=4, tau_keep_dense=0.99)
    assert set(kept(roomy)) == {"a0", "a1", "other", "a2"}  # a spare seat goes back to the skipped chunk
    uncapped = await _run(settings, points, scores, context_k=3, max_context_per_document=0)
    assert set(kept(uncapped)) == {"a0", "a1", "a2"}


async def test_cap_never_leaves_seats_empty_when_one_document_qualifies(settings: Settings) -> None:
    points = [sp(f"a{i}", 0.4, "d1", i) for i in range(4)]
    result = await _run(settings, points, {"a0": 0.9, "a1": 0.8, "a2": 0.7, "a3": 0.6}, context_k=4)
    assert len(result.context) == 4


async def test_rerank_false_override_path_is_unchanged(settings: Settings) -> None:
    points = [sp("a", 0.9, "d1", 0), sp("b", 0.8, "d1", 1), sp("c", 0.7, "d1", 2), sp("d", 0.1, "d2")]
    result = await _run(settings, points, {}, overrides=EvalOverrides(rerank=False))
    assert [c.point.payload.text for c in result.context] == ["a", "b", "c"]  # no cap, nothing extra
    assert {c.kept_by for c in result.context} == {"rerank"}
    assert all(c.rerank_score is None for c in result.candidates)
    assert result.max_rerank == pytest.approx(0.9)


async def test_reranker_reads_the_linearised_table_but_candidates_keep_the_stored_text(
    settings: Settings,
) -> None:
    table = "| Licence | Fee |\n|---|---|\n| Car | Rs. 750 |"
    reranker = FixedReranker({}, 0.5)
    point = sp(table, 0.7, "d", table=True, section=("Fees", "Punjab"))
    retriever = HybridRetriever(settings, FakeEmbedder(), ScriptedStore([point]), reranker)  # type: ignore[arg-type]
    result = await retriever.retrieve(CTX, RetrievalQuery(variants=("q",)))
    assert reranker.passages == ["Fees > Punjab\nLicence; Fee\nLicence: Car; Fee: Rs. 750"]
    assert result.candidates[0].point.payload.text == table


# ---- the relevance gate (RetrievalResult.insufficient, used by graph.relevance_gate) ----


def _result(max_rerank: float | None, max_sim: float | None, *, with_context: bool = True) -> RetrievalResult:
    cand = Candidate(point=sp("a", 0.5), rank=1, used_in_context=True)
    return RetrievalResult(
        candidates=(cand,),
        context=(cand,) if with_context else (),
        max_rerank=max_rerank,
        max_similarity=max_sim,
    )


def test_gate_passes_when_rerank_is_weak_but_dense_is_strong() -> None:
    assert not _result(0.05, 0.70).insufficient(0.2, 0.6)


def test_gate_refuses_when_both_signals_are_weak() -> None:
    assert _result(0.05, 0.50).insufficient(0.2, 0.6)


def test_gate_passes_when_rerank_is_strong() -> None:
    assert not _result(0.5, 0.1).insufficient(0.2, 0.6)


def test_gate_refuses_without_context_and_treats_missing_dense_as_weak() -> None:
    assert _result(0.9, 0.9, with_context=False).insufficient(0.2, 0.6)
    assert _result(0.05, None).insufficient(0.2, 0.6)
