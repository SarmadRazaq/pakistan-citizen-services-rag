"""AnswerExtractor: pull only the JSON `answer` string out of a reply that arrives in arbitrary chunks."""

from __future__ import annotations

import json

import pytest

from app.generation.streaming import AnswerExtractor, extract_answer_text


def run(chunks: list[str]) -> tuple[str, list[str]]:
    """The extracted text and what each chunk contributed."""
    extractor = AnswerExtractor()
    pieces = [extractor.feed(c) for c in chunks]
    extractor.finish()
    return extractor.text, pieces


def split(text: str, size: int) -> list[str]:
    return [text[i : i + size] for i in range(0, len(text), size)]


REPLY = {
    "answerable": True,
    "answer": 'The fee is "Rs 9,000"\nPay at the bank \\ branch [S1]. ✓ اردو 😀',
    "citations": [{"source": "S1", "quote": 'text with "answer": "decoy" inside'}],
    "unanswered_parts": [],
}


@pytest.mark.parametrize("ensure_ascii", [True, False])
@pytest.mark.parametrize("size", [1, 2, 3, 5, 11, 1000])
def test_any_chunking_gives_the_same_answer(size: int, ensure_ascii: bool) -> None:
    raw = json.dumps(REPLY, ensure_ascii=ensure_ascii)
    text, _ = run(split(raw, size))
    assert text == REPLY["answer"]


def test_streams_incrementally_not_all_at_the_end() -> None:
    raw = json.dumps({"answerable": True, "answer": "Hello wide world", "citations": []})
    _, pieces = run(split(raw, 4))
    non_empty = [p for p in pieces if p]
    assert len(non_empty) >= 3 and "".join(non_empty) == "Hello wide world"


def test_nothing_is_emitted_before_the_answer_key() -> None:
    extractor = AnswerExtractor()
    assert extractor.feed('{"answerable": tr') == ""
    assert extractor.feed('ue, "ans') == ""
    assert extractor.feed('wer": "Hi') == "Hi"


def test_escape_sequences_cut_between_chunks() -> None:
    # \n, \" and the backslash pair each split right after the backslash
    chunks = ['{"answer": "a\\', "nb\\", '"c\\', '\\d"}']
    text, _ = run(chunks)
    assert text == 'a\nb"c\\d'


def test_unicode_escape_split_across_chunks() -> None:
    chunks = ['{"answer": "caf\\u0', "0e9 and \\u06", '27\\u0644"}']
    text, _ = run(chunks)
    assert text == "café and ال"


def test_surrogate_pair_split_across_chunks() -> None:
    raw = '{"answer": "ok \\ud83d\\ude00 done"}'
    for cut in range(len(raw)):
        text, _ = run([raw[:cut], raw[cut:]])
        assert text == "ok 😀 done", cut


def test_lone_surrogates_become_the_replacement_character() -> None:
    assert run(['{"answer": "a\\ud83dz"}'])[0] == "a�z"
    assert run(['{"answer": "a\\ude00z"}'])[0] == "a�z"
    assert run(['{"answer": "a\\ud83d"}'])[0] == "a�"


def test_invalid_unicode_escape_does_not_raise() -> None:
    assert run(['{"answer": "a\\uZZZZb"}'])[0] == "a�b"


def test_answer_key_not_first_and_decoys_in_nested_values() -> None:
    raw = (
        '{"citations": [{"source": "S1", "quote": "say \\"answer\\": \\"nope\\""}], '
        '"meta": {"answer": "nested decoy"}, "answerable": true, "answer": "the real one"}'
    )
    for size in (1, 4, 100):
        assert run(split(raw, size))[0] == "the real one"


def test_braces_and_brackets_inside_strings_do_not_confuse_depth() -> None:
    raw = '{"note": "} ] {", "answer": "x } y { z", "citations": []}'
    assert run(split(raw, 3))[0] == "x } y { z"


def test_prose_and_code_fence_before_the_json() -> None:
    raw = 'Sure! Here you go:\n```json\n{"answerable": true, "answer": "Fenced answer"}\n```'
    assert run(split(raw, 5))[0] == "Fenced answer"


def test_a_brace_block_without_an_answer_is_skipped() -> None:
    raw = 'Note {a: 1} then {"answerable": true, "answer": "found it"}'
    assert run(split(raw, 6))[0] == "found it"


def test_raw_newline_inside_the_string_is_kept() -> None:
    assert run(['{"answer": "line1\nline2"}'])[0] == "line1\nline2"


def test_non_string_answer_yields_nothing() -> None:
    assert run(['{"answerable": false, "answer": null, "citations": []}'])[0] == ""
    assert run(['{"answer": 42}'])[0] == ""
    assert run(['{"answer": ["a", "b"]}'])[0] == ""


def test_empty_answer_and_unanswerable_reply() -> None:
    assert run(['{"answerable": false, "answer": "", "citations": []}'])[0] == ""


def test_stops_after_the_answer_string_closes() -> None:
    extractor = AnswerExtractor()
    assert extractor.feed('{"answer": "one", "other": "two"}') == "one"
    assert extractor.done is True
    assert extractor.feed('{"answer": "again"}') == ""


def test_truncated_reply_keeps_what_arrived() -> None:
    text, _ = run(['{"answer": "cut off mid sen'])
    assert text == "cut off mid sen"


def test_garbage_and_empty_input_never_raise() -> None:
    assert run([""])[0] == ""
    assert run(["not json at all", "}}]]", '"'])[0] == ""


def test_extract_answer_text_helper() -> None:
    assert extract_answer_text(json.dumps(REPLY)) == REPLY["answer"]
    assert extract_answer_text("no json") == ""
