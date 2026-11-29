"""Language detection in code, province detection and the tolerant helper call (blueprint §4)."""

from __future__ import annotations

import pytest

from app.core.errors import AppError, ErrorCode
from app.generation.query_understanding import (
    add_official_terms,
    build_variants,
    canonical_agency,
    detect_jurisdictions,
    detect_language,
    is_unsupported_language,
    understand,
)
from app.guardrails.advice import is_advice_request
from app.schemas import Jurisdiction, LanguageCode
from tests.fakes import FakeLLM
from tests.test_ask_support import helper_reply

EN, UR, RU = LanguageCode.EN, LanguageCode.UR, LanguageCode.ROMAN_UR


@pytest.mark.parametrize(
    ("text", "lang"),
    [
        ("What is the fee for an urgent passport?", EN),
        ("How do I renew my CNIC?", EN),
        ("ارجنٹ پاسپورٹ کی فیس کتنی ہے؟", UR),
        ("NADRA کا شناختی کارڈ کیسے بنتا ہے؟", UR),
        ("Urgent passport banwane ki fee kitni hai?", RU),
        ("CNIC renew karwane ka tareeqa kya hai?", RU),
        ("Passport renewal ka process kya hai?", RU),  # code-switched, Roman Urdu dominant (E23)
        ("What is the fee, kitni hai?", EN),  # code-switched, English dominant
        ("kia pasport ki fees barh gayi hai", RU),  # non-standard spelling (E24)
        ("NADRA", EN),
    ],
)
def test_detect_language(text: str, lang: LanguageCode) -> None:
    assert detect_language(text) is lang


@pytest.mark.parametrize(
    ("text", "places"),
    [
        ("Driving licence in Lahore", (Jurisdiction.PUNJAB,)),
        ("Karachi mein domicile kaise banwaun?", (Jurisdiction.SINDH,)),
        ("Sehat card KP mein", (Jurisdiction.KP,)),
        ("پشاور میں ڈرائیونگ لائسنس", (Jurisdiction.KP,)),
        ("لاہور اور کراچی", (Jurisdiction.PUNJAB, Jurisdiction.SINDH)),
        ("How do I apply for a passport?", ()),
        ("Mera kya kasoor hai?", ()),
    ],
)
def test_detect_jurisdictions(text: str, places: tuple[Jurisdiction, ...]) -> None:
    assert detect_jurisdictions(text) == places


def test_canonical_agency() -> None:
    assert canonical_agency("nadra") == "NADRA"
    assert canonical_agency("Federal Board of Revenue") == "FBR"
    assert canonical_agency("Some Unknown Office") is None


@pytest.mark.parametrize(
    ("question", "expected"),
    [
        ("mera case court mein hai, ab kya karun?", True),
        ("Should I file an appeal against the tax notice?", True),
        ("میرا مقدمہ عدالت میں ہے، اب کیا کروں؟", True),
        ("What is the fee for an urgent passport?", False),
        ("What can I do if I lose my CNIC?", False),
    ],
)
def test_advice_request_patterns(question: str, expected: bool) -> None:
    assert is_advice_request(question) is expected


async def test_understand_parses_the_helper_json() -> None:
    llm = FakeLLM(
        replies=[
            helper_reply(
                english_query="What is the urgent passport fee?",
                urdu_query="ارجنٹ پاسپورٹ کی فیس کتنی ہے؟",
                sub_queries=["a", "b", "c", "d"],
                agencies=["nadra", "Unknown Office"],
                jurisdictions=["Punjab", "mars"],
                advice_request="true",
                injection_suspect=True,
            )
        ]
    )
    q = await understand("Urgent passport ki fee kitni hai?", llm)
    assert q.helper_ok and q.language is RU
    assert q.sub_queries == ("a", "b", "c")  # capped at 3
    assert q.agencies == ("NADRA",)
    assert q.jurisdictions == (Jurisdiction.PUNJAB,)
    assert q.advice_request and q.injection_suspect and "injection_suspect" in q.flags
    assert q.variants[:3] == (
        "Urgent passport ki fee kitni hai?",
        "What is the urgent passport fee?",
        "ارجنٹ پاسپورٹ کی فیس کتنی ہے؟",
    )
    assert llm.seen[0][0].content.startswith("You analyse one question")


@pytest.mark.parametrize(
    "reply",
    [RuntimeError("boom"), AppError(ErrorCode.LLM_UNAVAILABLE), "garbage", '{"advice_request": [1, 2'],
)
async def test_understand_degrades_on_any_failure(reply: object) -> None:
    q = await understand("Lahore mein CNIC fee kitni hai?", FakeLLM(replies=[reply]))  # type: ignore[list-item]
    assert not q.helper_ok
    assert q.variants == ("Lahore mein CNIC fee kitni hai?",)
    assert q.language is RU
    assert q.jurisdictions == (Jurisdiction.PUNJAB,)  # still detected in code
    assert q.agencies == ()


async def test_understand_without_llm() -> None:
    q = await understand("NADRA CNIC renewal fee?", None)
    assert q.variants == ("NADRA CNIC renewal fee?",) and q.agencies == ("NADRA",)


@pytest.mark.parametrize(
    ("english", "question", "expected"),
    [
        (
            "What is the fee for renewing the identity card?",
            "شناختی کارڈ کی تجدید کی فیس کتنی ہے؟",
            "What is the fee for renewing the identity card? (CNIC)",
        ),
        (
            "What is the fee for a new identity card?",
            "shanakhti card ki fee kitni hai?",
            "What is the fee for a new identity card? (CNIC)",
        ),
        ("CNIC renewal fee", "شناختی کارڈ کی فیس", "CNIC renewal fee"),
        (
            "What is the urgent passport fee?",
            "Urgent passport ki fee kitni hai?",
            "What is the urgent passport fee?",
        ),
        (
            "How do I register my child?",
            "ب فارم کیسے بنتا ہے؟",
            "How do I register my child? (CRC (B-Form))",
        ),
        (
            "How do I register my child?",
            "bache ka b form kaise banta hai?",
            "How do I register my child? (CRC (B-Form))",
        ),
        ("How do I file a report?", "How do I file an FIR?", "How do I file a report? (FIR)"),
        ("Then what is the fee?", "fir fee kitni hai?", "Then what is the fee?"),  # Roman Urdu "fir" = then
        (
            "How do I file my return?",
            "گوشوارہ کیسے جمع کروں؟",
            "How do I file my return? (income tax return)",
        ),
        (None, "شناختی کارڈ", None),
    ],
)
def test_add_official_terms(english: str | None, question: str, expected: str | None) -> None:
    assert add_official_terms(english, question) == expected


async def test_understand_adds_the_official_term_to_the_english_variant() -> None:
    question = "شناختی کارڈ کی تجدید کی فیس کتنی ہے؟"
    llm = FakeLLM(replies=[helper_reply(english_query="What is the fee for renewing the identity card?")])
    q = await understand(question, llm)
    assert q.helper_ok
    assert q.english_query == "What is the fee for renewing the identity card? (CNIC)"
    assert any("CNIC" in v for v in q.variants)
    assert q.variants[0] == question


@pytest.mark.parametrize(
    "text",
    [
        "كيف أحصل على جواز السفر في المملكة؟",  # Arabic: ي ك, أ
        "ما هي رسوم الجواز المستعجل؟",
        "كم تبلغ رسوم بطاقة الهوية الوطنية في المدينة المنورة؟",  # ة
        "पासपोर्ट की फीस कितनी है?",  # Hindi (Devanagari)
        "मुझे शनाख्ती कार्ड कैसे मिलेगा",
    ],
)
def test_arabic_and_hindi_are_flagged_unsupported_and_labelled_en(text: str) -> None:
    assert is_unsupported_language(text) is True
    assert detect_language(text) is EN


@pytest.mark.parametrize(
    "text",
    [
        "ارجنٹ پاسپورٹ کی فیس کتنی ہے؟",
        "شناختی کارڈ بنوانے کا طریقہ کیا ہے؟",
        "میں اپنا ڈرائیونگ لائسنس کیسے رینیو کروں؟",
        "كيا پاسپورٹ کی فیس بڑھ گئی ہے؟",  # copy-pasted Arabic ي/ك inside Urdu
        "ڈومیسائل بنوانے کے لیے کون سے کاغذات چاہئیں؟",
        "اس کی فیس کتنی ہے",  # no Urdu-only letter at all, Urdu ک and ی
        "یہ كام كب تك ہو گا؟",  # ك mixed in
        "نادرا آفس کب کھلتا ہے؟",
    ],
)
def test_urdu_stays_urdu(text: str) -> None:
    assert is_unsupported_language(text) is False
    assert detect_language(text) is UR


@pytest.mark.parametrize(
    "text",
    [
        "Urgent passport banwane ki fee kitni hai?",
        "What is the passport fee?",
        "CNIC renew karwane ka tareeqa",
    ],
)
def test_latin_text_is_never_unsupported(text: str) -> None:
    assert is_unsupported_language(text) is False


def test_condense_rejection_rules() -> None:
    from app.generation.query_understanding import condense_rejection

    history = ["What is the passport fee in Punjab?"]
    assert condense_rejection("شناختی کارڈ کی فیس کتنی ہے؟", "NICOP fee?", history) == "official_term"
    assert condense_rejection("شناختی کارڈ کی فیس کتنی ہے؟", "What is the CNIC fee?", history) is None
    assert condense_rejection("NADRA fee?", "What is the fee?", history) == "agency"
    assert condense_rejection("and urgent?", "urgent passport fee in Karachi?", history) == "jurisdiction"
    assert condense_rejection("and urgent?", "urgent passport fee in Lahore?", history) is None
    assert condense_rejection("fee in Karachi?", "passport fee in Karachi?", history) is None


# ---------------------------------------------------------------- advice: the general-rule variant


def test_general_rule_variant_is_always_among_the_first_three() -> None:
    general = "What is the surcharge for late filing to be included in the ATL?"
    own = "Mujhe FBR ka notice aya hai, kya mujhe appeal karni chahiye?"
    english = "I got an FBR notice, should I appeal?"
    urdu = "مجھے ایف بی آر کا نوٹس آیا ہے"
    assert build_variants(own, english, urdu, (), general=general)[:3] == (own, general, english)
    # a condensed follow-up: the rewrite, the user's own words, then the general rule
    condensed = build_variants("rewrite of it", english, urdu, (), users_own=own, general=general)
    assert condensed[:3] == ("rewrite of it", own, general)
    assert general in build_variants(own, english, urdu, ("a", "b"), users_own=own, general=general)[:3]
    assert build_variants(own, english, urdu, ()) == (own, english, urdu)  # no general: unchanged


async def test_understand_puts_the_general_rule_of_an_advice_question_in_the_variants() -> None:
    question = "Mujhe FBR ka notice aya hai ke main ne return late file kiya, kya mujhe appeal karni chahiye?"
    general = "What is the surcharge for late filing to be included in the ATL?"
    english = "I got an FBR notice for filing my return late, should I appeal?"
    llm = FakeLLM(replies=[helper_reply(english_query=english, advice_request=True, general_query=general)])
    q = await understand(question, llm)
    assert q.advice_request and q.general_query == general
    assert q.variants[:2] == (question, general)
    assert q.english_query is not None and q.variants.index(q.english_query) == 2
    assert "general_query" in llm.seen[0][0].content


async def test_general_query_is_ignored_when_the_question_is_not_advice() -> None:
    llm = FakeLLM(replies=[helper_reply(english_query="What is the fee?", general_query="Something else")])
    q = await understand("What is the passport fee?", llm)
    assert q.general_query is None and "Something else" not in q.variants
