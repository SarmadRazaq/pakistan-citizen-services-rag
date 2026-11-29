"""Answer-quality fixes: table linearisation for the generator, superseded notes, the coverage pass,
the advice-scope instruction and the province-less sub-query prompt."""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from datetime import date
from typing import Any

from app.core.tenancy import PUBLIC_OWNER_ID, system_context
from app.generation.graph import context_sources
from app.generation.prompts import (
    HELPER_SYSTEM_PROMPT,
    PROMPT_VERSION,
    SYSTEM_PROMPT_TEMPLATE,
    ContextSource,
    advice_scope_instruction,
    coverage_retry_instruction,
    mark_superseded,
    render_source,
)
from app.guardrails.advice import has_directive_advice
from app.protocols import Candidate, LLMMessage, ScoredPoint
from app.schemas import AskRequest
from tests.fakes import make_payload
from tests.test_ask_support import (
    World,
    add_doc,
    answer_reply,
    close_worlds,  # noqa: F401 (autouse fixture)
    generate_calls,
    helper_reply,
    make_world,
    user,
)

TABLE = """| Class | Fee | Total Fee (Excluding Test Fee) |
|---|---|---|
| Car | 500 | 750 |"""


def _candidate(text: str, *, is_table: bool, **payload: Any) -> Candidate:
    pl = make_payload("d1", text, is_table=is_table, section_path=("Fees", "Licence"), **payload)
    return Candidate(point=ScoredPoint("p1", PUBLIC_OWNER_ID, pl, 0.9), rank=1, rerank_score=0.9)


# ---------------------------------------------------------------- fix 1


def test_table_chunk_is_linearised_for_the_generator() -> None:
    ctx = system_context("test")
    (src,) = context_sources(ctx, (_candidate(TABLE, is_table=True),))
    assert src.text.startswith("Fees > Licence\n")
    assert "Class: Car; Fee: 500; Total Fee (Excluding Test Fee): 750" in src.text
    assert "|" not in src.text


def test_non_table_chunk_and_flag_off_keep_the_raw_text() -> None:
    ctx = system_context("test")
    (prose,) = context_sources(ctx, (_candidate("Plain prose.", is_table=False),))
    assert prose.text == "Plain prose."
    (raw,) = context_sources(ctx, (_candidate(TABLE, is_table=True),), linearise_tables=False)
    assert raw.text == TABLE


# ---------------------------------------------------------------- fix 2


def _src(marker: str, day: str, file: str) -> ContextSource:
    return ContextSource(
        marker=marker,
        text=f"text {marker}",
        scope="public",
        agency="GOS",
        jurisdiction="sindh",
        date=day,
        file=file,
        topic="consumer",
    )


def test_superseded_source_carries_a_note() -> None:
    old, new = mark_superseded(
        [_src("S1", "2015-01-01", "act2015.pdf"), _src("S2", "2023-01-01", "act2023.pdf")]
    )
    assert old.superseded_by == "S2" and old.superseded_by_date == "2023-01-01"
    text = render_source(old)
    assert (
        "NOTE: older version, replaced by S2 dated 2023-01-01. "
        "Where it differs from S2, this text is no longer in force.\ntext S1"
    ) in text
    assert "NOTE:" not in render_source(new)
    assert "NOTE:" not in render_source(_src("S3", "2020-01-01", "x.pdf"))


def test_system_prompt_forbids_offering_the_older_rule_as_an_option() -> None:
    assert "additional or alternative option" in SYSTEM_PROMPT_TEMPLATE
    assert PROMPT_VERSION == "ask-2026-11-29.v5"


# ---------------------------------------------------------------- fix 3: coverage pass

Q = "complaint ombudsman office"
TEXT_A = "Complaint ombudsman office rule: only the aggrieved person may file the complaint."
TEXT_B = "Complaint ombudsman office rule: a representative may also file the complaint."
QUOTE_A = "only the aggrieved person may file the complaint"
QUOTE_B = "a representative may also file the complaint"


def _marker_of(messages: Sequence[LLMMessage], snippet: str) -> str:
    match = re.search(
        r'<source id="(S\d+)"[^>]*>\n(?:NOTE:[^\n]*\n)?' + re.escape(snippet), messages[-1].content
    )
    assert match, snippet
    return match.group(1)


def cites(*parts: tuple[str, str]) -> Callable[[Sequence[LLMMessage]], str]:
    """A reply that cites each (snippet-of-source-text, quote) under the marker the source got."""

    def reply(messages: Sequence[LLMMessage]) -> str:
        pairs = [(_marker_of(messages, snippet), quote) for snippet, quote in parts]
        answer = " ".join(f"Rule {i} [{m}]." for i, (m, _) in enumerate(pairs, start=1))
        return answer_reply(answer, pairs)

    return reply


A_ONLY = cites(("Complaint ombudsman office rule: only", QUOTE_A))
BOTH = cites(
    ("Complaint ombudsman office rule: only", QUOTE_A),
    ("Complaint ombudsman office rule: a representative", QUOTE_B),
)


async def _two_docs(world: World, **b_payload: Any) -> None:
    await add_doc(world, "d_a", TEXT_A, agency="OMB", jurisdiction="federal", **b_payload.pop("a", {}))
    await add_doc(world, "d_b", TEXT_B, agency="OMB", jurisdiction="federal", **b_payload)


async def _ask(world: World) -> Any:
    return await world.service.ask(user(), AskRequest(question=Q))


async def test_uncited_high_rerank_source_from_another_file_triggers_one_regeneration() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY, BOTH])
    await _two_docs(world)

    res = await _ask(world)

    calls = generate_calls(world.hosted)
    assert len(calls) == 2
    marker_b = _marker_of(calls[0], "Complaint ombudsman office rule: a representative")
    assert f"did not use {{{marker_b}}}" in calls[1][-1].content
    assert res.answerable is True and {c.quote for c in res.citations} == {QUOTE_A, QUOTE_B}
    assert "coverage_checked" in res.guardrails.flags
    assert res.guardrails.output == "repaired"


async def test_coverage_instruction_names_the_markers() -> None:
    text = coverage_retry_instruction(["S3", "S5"])
    assert text.startswith("Your previous answer did not use {S3, S5}.")
    assert "If none does, give the same answer again." in text


async def _no_trigger(world: World) -> None:
    res = await _ask(world)
    assert len(generate_calls(world.hosted)) == 1
    assert res.answerable is True and "coverage_checked" not in res.guardrails.flags


async def test_no_regeneration_when_every_high_source_is_cited() -> None:
    world = await make_world(hosted=[helper_reply(), BOTH])
    await _two_docs(world)
    await _no_trigger(world)


async def test_no_regeneration_when_the_other_source_is_the_same_file() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY])
    await _two_docs(world, file_name="same.pdf", a={"file_name": "same.pdf"})
    await _no_trigger(world)


async def test_no_regeneration_below_the_rerank_threshold() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY], coverage_min_rerank=1.1)
    await _two_docs(world)
    await _no_trigger(world)


async def test_no_regeneration_when_the_uncited_source_is_superseded() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY])
    kw: dict[str, Any] = {"topic": "complaints"}
    await add_doc(
        world, "d_a", TEXT_A, agency="OMB", jurisdiction="federal", effective_date=date(2023, 1, 1), **kw
    )
    await add_doc(
        world, "d_b", TEXT_B, agency="OMB", jurisdiction="federal", effective_date=date(2015, 1, 1), **kw
    )
    await _no_trigger(world)


async def test_no_regeneration_when_the_setting_is_off() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY], coverage_check=False)
    await _two_docs(world)
    await _no_trigger(world)


async def test_malformed_coverage_reply_serves_the_first_answer() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY, "not json at all"])
    await _two_docs(world)

    res = await _ask(world)

    assert len(generate_calls(world.hosted)) == 2  # no repair call, no loop
    assert res.answerable is True and [c.quote for c in res.citations] == [QUOTE_A]
    assert "coverage_checked" in res.guardrails.flags


async def test_coverage_reply_that_loses_its_citations_serves_the_first_answer() -> None:
    world = await make_world(
        hosted=[helper_reply(), A_ONLY, answer_reply("Both may complain [S1] [S2].", [])]
    )
    await _two_docs(world)

    res = await _ask(world)

    assert len(generate_calls(world.hosted)) == 2
    assert res.answerable is True and [c.quote for c in res.citations] == [QUOTE_A]
    assert res.answer.startswith("Rule 1")


async def test_coverage_reply_that_repeats_the_first_answer_does_not_loop() -> None:
    world = await make_world(hosted=[helper_reply(), A_ONLY, A_ONLY])
    await _two_docs(world)

    res = await _ask(world)

    assert len(generate_calls(world.hosted)) == 2
    assert res.answerable is True and [c.quote for c in res.citations] == [QUOTE_A]


# ---------------------------------------------------------------- fix 4: advice scope


def test_advice_scope_instruction_text() -> None:
    plain = advice_scope_instruction(None)
    assert plain.startswith(
        "The user describes their own situation. Answer only the general rule the sources state."
    )
    assert "do not predict the outcome" in plain
    assert "i.e. answer: 'What is the surcharge?'" in advice_scope_instruction("What is the surcharge?")


GOOD = "Urgent passport fee for 36 pages is Rs 9,000"
PASSPORT = (
    "Machine Readable Passport fee schedule. Urgent passport fee for 36 pages is Rs 9,000 "
    "and normal passport fee is Rs 4,500."
)


async def test_advice_request_gets_the_scope_instruction_on_the_first_generation() -> None:
    world = await make_world(
        hosted=[
            helper_reply(advice_request=True, general_query="What is the urgent passport fee?"),
            answer_reply("The urgent passport fee is Rs 9,000 [S1].", [("S1", GOOD)]),
        ]
    )
    await add_doc(world, "d_pass", PASSPORT)

    await world.service.ask(user(), AskRequest(question="Should I pay the urgent passport fee?"))

    (call,) = generate_calls(world.hosted)
    assert (
        "Answer only the general rule the sources state, i.e. answer: 'What is the urgent passport fee?'"
        in (call[-1].content)
    )


async def test_no_scope_instruction_without_advice_request() -> None:
    world = await make_world(hosted=[helper_reply(), answer_reply("Fee Rs 9,000 [S1].", [("S1", GOOD)])])
    await add_doc(world, "d_pass", PASSPORT)

    await world.service.ask(user(), AskRequest(question="What is the urgent passport fee?"))

    (call,) = generate_calls(world.hosted)
    assert "describes their own situation" not in call[-1].content


async def test_scope_instruction_is_joined_with_the_advice_retry() -> None:
    world = await make_world(
        hosted=[
            helper_reply(advice_request=True),
            answer_reply("You can file an appeal; the fee is Rs 9,000 [S1].", [("S1", GOOD)]),
            answer_reply("The urgent passport fee is Rs 9,000 [S1].", [("S1", GOOD)]),
        ]
    )
    await add_doc(world, "d_pass", PASSPORT)

    res = await world.service.ask(user(), AskRequest(question="Should I pay the urgent passport fee?"))

    first, second = generate_calls(world.hosted)
    assert "describes their own situation" in first[-1].content
    assert "describes their own situation" in second[-1].content
    assert "told the user what they personally should do" in second[-1].content
    assert res.answerable is True and "can file" not in res.answer


def test_new_directive_patterns() -> None:
    assert has_directive_advice("You can appeal to the Commissioner.")
    assert has_directive_advice("You may file an appeal within 30 days.")
    assert has_directive_advice("You can challenge the notice.")
    assert has_directive_advice("Aap appeal kar sakte hain.")
    assert has_directive_advice("Ap case file kar sakti hain.")
    assert has_directive_advice("آپ اپیل کر سکتے ہیں")
    assert has_directive_advice("آپ اپیل دائر کر سکتے ہیں")
    assert not has_directive_advice("An appeal can be filed within 30 days [S1].")


# ---------------------------------------------------------------- fix 5


def test_helper_prompt_asks_for_one_sub_query_per_province() -> None:
    flat = " ".join(HELPER_SYSTEM_PROMPT.split())
    assert "names no province or city, make the sub-queries one per province" in flat
    assert "in Khyber Pakhtunkhwa" in flat
