"""Table-aware reranker passages: pure functions, real-looking shapes."""

from __future__ import annotations

from app.retrieval.passages import linearise_tables, rerank_passage
from tests.fakes import make_payload

FEE = """| Class of licence | Fee (Rs.) | Validity |
|---|---|---|
| Learner permit | 300 | 6 months |
| Regular car (LTV) | 750 | 5 years |
| Motorcycle | | 5 years |"""

NADRA = """| For Resident & Non-resident Citizen | | |
|---|---|---|
| Up to 5 years | | More than 5 years |
| 1. Application by applicant | 1. | Any one of the documentary evidence of up to 5 years |
| 2. Computerized Birth certificate (verified) | 2. | DG Ops / HOD IOOD or regional DG approval |"""


def test_fee_table_becomes_header_value_lines() -> None:
    out = linearise_tables(FEE).splitlines()
    assert out[0] == "Class of licence; Fee (Rs.); Validity"
    assert out[1] == "Class of licence: Learner permit; Fee (Rs.): 300; Validity: 6 months"
    assert out[2] == "Class of licence: Regular car (LTV); Fee (Rs.): 750; Validity: 5 years"
    assert out[3] == "Class of licence: Motorcycle; Validity: 5 years"  # empty cell dropped
    assert "|" not in "".join(out) and "---" not in "".join(out)


def test_ragged_title_row_then_header_row() -> None:
    out = linearise_tables(NADRA).splitlines()
    assert out[0] == "For Resident & Non-resident Citizen"  # spanning title kept as a line
    assert out[1] == "Up to 5 years; More than 5 years"
    assert out[2].startswith("Up to 5 years: 1. Application by applicant")
    assert "More than 5 years: Any one of the documentary evidence of up to 5 years" in out[2]
    assert "More than 5 years: DG Ops / HOD IOOD or regional DG approval" in out[3]
    assert "|" not in "".join(out)


def test_prose_around_a_table_is_kept() -> None:
    text = "Fees are as follows.\n\n" + FEE + "\n\nSee note 3."
    out = linearise_tables(text)
    assert out.startswith("Fees are as follows.")
    assert out.endswith("See note 3.")
    assert "Fee (Rs.): 750" in out


def test_non_table_chunk_is_unchanged_and_flag_off_is_unchanged() -> None:
    plain = make_payload("d", "Just prose | with a pipe")
    assert rerank_passage(plain) == plain.text
    table = make_payload("d", FEE, is_table=True, section_path=("Fees",))
    assert rerank_passage(table, table_aware=False) == FEE


def test_passage_has_heading_path_and_is_truncated() -> None:
    table = make_payload("d", FEE, is_table=True, section_path=("Fee Structure", "Punjab"))
    passage = rerank_passage(table)
    assert passage.startswith("Fee Structure > Punjab\nClass of licence; Fee (Rs.); Validity")
    assert len(rerank_passage(table, max_chars=40)) == 40


def test_one_row_and_empty_tables_do_not_crash() -> None:
    assert linearise_tables("| only | row |") == "only; row"
    assert linearise_tables("|---|---|") == ""
