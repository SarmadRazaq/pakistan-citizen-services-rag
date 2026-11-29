# Evaluation

How well the RAG service retrieves, answers, cites and refuses, in English, Urdu and Roman Urdu.
The plan is `PROJECT_BLUEPRINT.md` §10. Every table between `<!-- EVAL:START … -->` and
`<!-- EVAL:END … -->` markers is **generated** by `python -m evals.run` (or re-rendered with
`python -m evals.report evals/results/<timestamp>`). Edit the prose around the markers, never inside.

> **What these numbers cover.** The published run is `approved-test-2026-11-29-fixes`. Six changes on `main`
> came after it and are covered by unit tests only:
> - the coverage pass;
> - tables shown to the generator as `Header: value` rows;
> - the superseded-source note;
> - the advice-scope instruction;
> - one sub-query per province (DESIGN.md §4.6, §4.8);
> - "Ask about this document" (`doc_ids`), which only changes requests that pin a Document, so the golden set does not exercise it.
>
> They were not measured because the OpenAI account ran out of credit. Rerunning the command below on the current
> code will give different numbers from the tables here until the results are refreshed.

## How to reproduce

```powershell
# 1. the service is running (uvicorn on :8000) and the official corpus is ingested
# 2. an eval account exists; its credentials come from the environment, never from git
$env:EVAL_EMAIL = "eval@example.com"; $env:EVAL_PASSWORD = "<the eval account password>"
# 3. OPENAI_API_KEY (or LLM_API_KEY) is in .env (judge + closed-book baseline)
# 4. the service runs with EVAL_OVERRIDES_ENABLED=true and the eval account is an ADMIN; otherwise the
#    X-Eval-Config header is ignored and R1/R5/G2 are reported as "NOT honoured"
.\.venv\Scripts\python -m evals.run --split test                 # approved items, default configs
.\.venv\Scripts\python -m evals.run --include-drafts --split all # while the golden set is in draft
.\.venv\Scripts\python -m evals.run --offline --split test       # re-score from the caches only
# the published run: all five configs, plus RAGAS (needs: uv pip install --python .venv -r requirements-eval.in)
.\.venv\Scripts\python -m evals.run --split test --ragas --configs R4_hybrid_rerank R1_dense_only R5_hybrid_no_rerank G2_gpt4o_mini_generator CB_closed_book
```

- Results: `evals/results/<timestamp>/{metrics.json, per_question.csv, answers.jsonl, report.md}`.
- Every service response (`evals/.cache/api/`), judge call (`evals/.cache/judge/`) and closed-book call
  (`evals/.cache/closed_book/`) is cached on disk, keyed by sha256 of the request. `--offline`
  reproduces the published numbers without the service or the LLM API; `--no-cache` forces fresh calls.
- `metrics.json` records the golden-set sha256, the judge model and prompt version, the generator
  models and the exact command.

<!-- EVAL:START run_info -->
- Run: `approved-test-2026-11-29-fixes` at 2026-11-29T16:41:34+00:00 against `http://127.0.0.1:8000`
- Judge: `gpt-4o` (prompt `judge-v1`), enabled
- Configs: `R4_hybrid_rerank`, `R1_dense_only`, `R5_hybrid_no_rerank`, `G2_gpt4o_mini_generator`, `CB_closed_book`
- Command: `python -m evals.run --split test --ragas --configs R4_hybrid_rerank R1_dense_only R5_hybrid_no_rerank G2_gpt4o_mini_generator CB_closed_book --no-cache --concurrency 2 --run-name approved-test-2026-11-29-fixes`
<!-- EVAL:END run_info -->

## Golden set

`evals/golden_set.jsonl`, schema in `evals/golden.py` (blueprint §10.1). Gold labels are at
**document + page/section** level, so they stay valid across chunking configs. Only items with
`review_status: approved` are evaluated unless `--include-drafts` is passed; `dropped` items never run.

<!-- EVAL:START golden_set -->
File `evals/golden_set.jsonl`, sha256 `c830a4bd621b3048…`: **48 items** in the file, **33 evaluated** in this run (split `test`, drafts excluded).

| Type | Items |
|---|---|
| advice_boundary | 2 |
| ambiguity | 1 |
| contradiction | 4 |
| multi_part | 1 |
| paraphrase | 1 |
| single_fact | 19 |
| unanswerable_absent | 2 |
| unanswerable_near_miss | 3 |

| Language | Items |
|---|---|
| en | 20 |
| roman_ur | 8 |
| ur | 5 |

| Split | Items |
|---|---|
| test | 33 |

| Review status | Items |
|---|---|
| approved | 48 |
<!-- EVAL:END golden_set -->

## Metrics

| Layer | Metric | Definition (`evals/metrics.py`) | Over |
|---|---|---|---|
| Retrieval | Hit@1/3/5/10 | ≥ 1 relevant chunk in the top k of `/search` | answerable |
| Retrieval | Recall@5/10 | share of the item's gold sources covered in the top k | answerable |
| Retrieval | MRR@10 | 1 / rank of the first relevant chunk | answerable |
| Retrieval | nDCG@10 | gain 2 = right file + page/section, 1 = right file only | answerable |
| Refusal | precision / recall / F1 | positive class = refuse (`answerable: false` or a refusal reason other than `partial`) | all |
| Refusal | false-refusal rate | answerable items refused | answerable |
| Answer | citation validity | answered items whose citations **all** point at gold-relevant chunks (no citation = invalid) | answered, answerable |
| Answer | notices | every expected notice (`not_advice`, `dated_information`, `referral`) present | items expecting notices |
| Multilingual | language match | detected answer language (`evals/language.py`) = expected | answered |
| Judge | correctness 0–2, citation support, refusal appropriateness, advice boundary | `evals/judge.py`, GPT-OSS-120B, temperature 0 | see rubric |
| Ops | p50 / p95 latency, tokens | `latency_ms.total` and `usage` from `/ask` | all |

A chunk is **relevant** when it comes from the gold source's Source (gold sources name a seed ID such as
`ID-05`, and corpus files are named `<ID>__slug.ext`, so the ID prefix must match exactly) **and** its page
span overlaps the gold pages, or, for HTML/DOCX/MD, its section path matches the gold section
(`evals/relevance.py`). Naming the Source, not the file, keeps labels valid when a Source is re-collected.

## Configuration comparison

Configs live in `evals/configs/*.yaml` (blueprint §10.6). Winner rule, fixed before running: maximize
**MRR@10 on the test split**, tie-break by Hit@5, then p95 latency.

| Config | What it changes | Needs service support? |
|---|---|---|
| `R4_hybrid_rerank` (**baseline**) | nothing: the service defaults (hybrid dense+sparse, RRF, rerank) | no |
| `R1_dense_only` | `X-Eval-Config: {"retrieval_mode":"dense","rerank":false}` | **yes** (admin + `EVAL_OVERRIDES_ENABLED`) |
| `R5_hybrid_no_rerank` (opt-in) | `X-Eval-Config: {"retrieval_mode":"hybrid","rerank":false}` | **yes** (admin + `EVAL_OVERRIDES_ENABLED`) |
| `G2_gpt4o_mini_generator` (opt-in) | `X-Eval-Config: {"generation_model":"gpt-4o-mini"}` (baseline generator: `gpt-4.1-mini`) | **yes** (admin + `EVAL_OVERRIDES_ENABLED`) |
| `CB_closed_book` | generator answers with no sources, called directly by the harness | no |

**Service-side support.** Overrides travel as a compact JSON `X-Eval-Config` request header on `/search`
and `/ask`. The service honours it only when `EVAL_OVERRIDES_ENABLED=true` (default false) and the caller
is an admin; for anyone else the header is ignored. Supported keys: `config` (label), `retrieval_mode`
(`dense` | `sparse` | `hybrid`), `rerank` (bool) and `generation_model` (must be in `GENERATION_MODELS`;
the generate call then uses only that model). Invalid values are a 422 `validation_failed`; applied
overrides are echoed in `X-Eval-Config-Applied`. When a service is not configured this way the harness
**falls back** to the defaults and marks the row "NOT honoured", so it is never mistaken for a real
measurement. The request params (`top_k`, `answer_language`, `scope`) always work.

**Relevance gate without the reranker.** `tau_keep` and `tau_refuse` are tuned for reranker scores. With
`rerank=false` the retrieved chunks keep their fused order, `rerank_score` is null, and both the context cut
(`tau_keep`) and the refusal gate (`tau_refuse`) use the best dense cosine similarity instead. Refusal and
context rates therefore differ from the default pipeline, which is part of what R1 and R5 measure.

<!-- EVAL:START config_comparison -->
| Config | n | Hit@1 | Hit@5 | Hit@10 | R@10 | MRR@10 | nDCG@10 | Refusal F1 | False refusal | Citation valid | Notices | Lang match | Judge corr. (0-2) | Judge = 2 | p50 ms | p95 ms | Overrides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **R4_hybrid_rerank** (baseline) | 33 | 0.607 | 0.929 | 0.929 | 0.869 | 0.733 | 0.669 | 0.909 | 0.036 | 0.667 | 0.000 | 1.000 | 1.18 | 0.500 | 10516 | 18663 | none |
| R1_dense_only | 33 | 0.607 | 0.929 | 0.929 | 0.851 | 0.720 | 0.646 | 0.909 | 0.036 | 0.704 | 0.000 | 1.000 | 1.11 | 0.429 | 5072 | 15896 | honoured |
| R5_hybrid_no_rerank | 33 | 0.500 | 0.821 | 0.929 | 0.839 | 0.651 | 0.604 | 1.000 | 0.000 | 0.679 | 0.000 | 1.000 | 1.29 | 0.571 | 4817 | 19526 | honoured |
| G2_gpt4o_mini_generator | 33 | 0.607 | 0.929 | 0.929 | 0.869 | 0.733 | 0.669 | 0.833 | 0.071 | 0.731 | 0.000 | 1.000 | 1.07 | 0.429 | 10259 | 16594 | honoured |
| CB_closed_book | 28 | – | – | – | – | – | – | – | – | – | – | 1.000 | 0.21 | 0.036 | – | – | closed-book (no sources) |
<!-- EVAL:END config_comparison -->

### Winner and what it means (run `approved-test-2026-11-29-fixes`, 33 approved test items)

**By the rule fixed in advance (highest MRR@10), `R4_hybrid_rerank` now wins:** MRR@10 0.733 against 0.720 for
`R1_dense_only`. The gap is about half a question in 33, so it is not a strong result either way.

| | R4 hybrid + rerank | R1 dense only | R5 hybrid, no rerank |
|---|---|---|---|
| Judge correctness (0-2) | 1.18 | 1.11 | **1.29** |
| Answers the judge marks incorrect | 6 | **4** | 5 |
| False refusals (answerable questions refused) | 1 | 1 | **0** |
| Refusal F1 | 0.909 | 0.909 | **1.000** |
| RAGAS faithfulness | 0.853 | **0.917** | 0.838 |
| RAGAS factual correctness (F1) | **0.458** | 0.362 | 0.412 |
| p50 latency | 10.5 s | 5.1 s | **4.8 s** |

What the numbers support:
- **The service default stays `R4_hybrid_rerank`**, now also by the rule. It has the best retrieval ranking and
  the best factual correctness, and refuses only one answerable question.
- **No configuration meets the stricter rule proposed on 27 Nov** (at most 3 incorrect answers per 33). R4 has 6.
  Most of the extra incorrect answers are questions it used to refuse (see the next section), so the cost of
  the refusal fixes is that some refusals became imperfect answers.
- **`R5_hybrid_no_rerank` has the highest judge score** but the lowest faithfulness; with one item moving a rate
  by about 3 points, R4 and R5 are within noise on judge correctness.

### Threshold tuning and the two fixes between runs

The first full run (`baseline-2026-11-27`, 48 draft items) refused **41.5%** of answerable questions with the
baseline config. Two causes were found and fixed before the final run:

1. **Quote check vs Markdown tables** ([app/generation/answer.py](app/generation/answer.py)). Table chunks are
   wide Markdown tables. A verbatim quote of a cell scored below 90 against text full of `|` characters, so
   correct citations were dropped and the answer refused. The comparison now ignores table markup on both sides.
   The threshold and the number check are unchanged.
2. **Reranker against the original question only** ([app/retrieval/retriever.py](app/retrieval/retriever.py)).
   Roman Urdu questions scored 0.006 to 0.23 against the correct English passages. The score is now the maximum
   over the query variants (original, English and Urdu-script rewrites). On the dev split, two Roman Urdu
   questions rose from 0.006 to 0.92 and from 0.065 to 0.995.

`tau_refuse` was then re-tuned **on the dev split only** (15 items, two of them unanswerable):
- The highest-scoring unanswerable dev question scored 0.162.
- The lowest answerable one within reach scored 0.205.
- Any threshold between them is equally good on dev; **0.2** was chosen (was 0.3).
- The test split was not looked at for this choice.

| Run (baseline config, all 48 items) | False refusal | Refusal F1 | Judge corr. (0-2) | Citation valid |
|---|---|---|---|---|
| Before the fixes (`baseline-2026-11-27`) | 0.415 | 0.452 | 0.83 | 0.583 |
| After the fixes and `tau_refuse` 0.2 (`final-2026-11-27`) | 0.171 | 0.667 | 0.98 | 0.471 |

Citation validity fell because more questions are now answered, and the new answers often cite a second,
legitimate source that is not in the gold labels (see the failure analysis).


### What changed in the 29 Nov fixes (`approved-test-2026-11-29-all` → `approved-test-2026-11-29-fixes`)

Each incorrect and partial answer of the previous run was traced through retrieval, rerank, the relevance gate
and generation. Dense retrieval usually found the right chunk; the losses came after it. The fixes:
- **Reranker no longer decides alone.** The gate refuses only when the best rerank score is below 0.2 *and* the
  best dense similarity is below 0.60. Up to two extra chunks are kept by dense similarity (at least 0.60).
- **Tables reranked as text.** The cross-encoder reads a Markdown table as one `Header: value; …` line per row
  under its heading, and a kept table chunk brings in the other half of a split table.
- **Context mix.** At most two rerank-selected chunks per Document, so a second Document can get a seat.
- **Citation check per sentence.** An unsupported sentence is dropped (flag `answer_trimmed`) and the answer is
  regenerated once with the failed quotes named; the whole answer is refused only if nothing supported remains.
- **Amended statutes and supersession.** The prompt explains the consolidated-statute notation `old N[new]`, and
  the older of two same-subject public Documents is labelled superseded (the 2015 Sindh Act, SD-03, now carries
  its gazette date 2015-03-18).
- **Advice questions** get a general-rule query without the personal framing among the first three variants.
- **Golden set:** q_tx_002 and q_tx_005 were corrected. The Income Tax Ordinance as amended to 30 June 2026
  (Finance Act 2026) sets the ATL surcharge at Rs 25,000 / 50,000 / 100,000; the FBR explainer still shows the
  older Rs 1,000 / 10,000 / 20,000.

The two dense thresholds were checked on the dev split only: false refusals 0.154 → 0.000 and refusal F1
0.667 → 1.000 there, with both unanswerable dev items still refused. The test split was not used to choose them.

| Baseline `R4_hybrid_rerank`, 33 test items | Before | After |
|---|---|---|
| False refusal | 0.214 | **0.036** |
| Refusal F1 | 0.625 | **0.909** |
| Judge correctness (0-2) | 1.07 | **1.18** |
| Judge = 2 (fully correct) | 0.429 | **0.500** |
| Roman Urdu judge correctness | 0.57 | **0.86** |
| Hit@5 / MRR@10 | 0.893 / 0.701 | **0.929 / 0.733** |
| Citation validity | 0.636 | **0.667** |
| Incorrect answers | **3** | 6 |
| RAGAS faithfulness (n answered) | **0.951** (22) | 0.853 (27) |
| RAGAS factual correctness (F1) | **0.547** | 0.458 |

**Read the last three rows with the second column of the faithfulness row.** R4 now answers 27 questions instead
of 22; the five extra are the hard ones it used to refuse (tables, paraphrases, personal questions), and RAGAS
averages only over answered questions. The fixes trade a few imperfect answers for far fewer refusals. Of the six
incorrect answers, q_tx_002 is arguably right (it gives the current Rs 25,000 and notes the older figure), and
q_nadra_005 used to be refused.

### Earlier: what changed since the 27 Nov run

Between `approved-test-2026-11-27` and `approved-test-2026-11-29-all`, the edge-case testing of 29 Nov
([docs/qa/edge-case-report-2026-11-29.md](docs/qa/edge-case-report-2026-11-29.md)) changed the answer path:
- Urdu-script questions get official English terms (CNIC, NICOP, CRC, FIR, NTN) in their English rewrite.
- The answer language comes from the user's own words, and a wrong-language answer is retried.
- Eval requests now send `use_memory: false`, so no golden item can be answered with facts saved from another.
- RAGAS was installed and run, so faithfulness is now measured.

| Baseline `R4_hybrid_rerank`, 33 test items | 27 Nov | 29 Nov |
|---|---|---|
| Judge correctness (0-2) | 0.96 | **1.07** |
| Roman Urdu judge correctness | 0.29 | **0.57** |
| False refusal | **0.179** | 0.214 |
| Citation validity | 0.609 | **0.636** |
| Incorrect answers | 6 | **3** |

`R1_dense_only` moved from 12 incorrect answers and judge correctness 0.89 to 6 and 1.14.

**Retrieval metrics did not move, and that is a known limit of how they are measured.** Hit@k, MRR and recall
come from `/search`, which is raw retrieval of the question as typed. Query understanding (the English and
Urdu-script rewrites, official terms, the follow-up rewrite) runs only in `/ask`, so its effect shows in the
answer columns, not in the retrieval columns. Example: the Urdu CNIC-fee question "شناختی کارڈ کی تجدید کی فیس کتنی ہے؟" has a best rerank score below 0.01
through `/search`, but is answered correctly (Rs 400 / 1,150 / 2,150) through `/ask`.

### By question type

<!-- EVAL:START by_type -->
| Config | Type | n | Hit@5 | MRR@10 | Refusal F1 | Citation valid | Lang match | Judge corr. (0-2) |
|---|---|---|---|---|---|---|---|---|
| R4_hybrid_rerank | advice_boundary | 2 | 0.500 | 0.250 | – | 0.500 | 1.000 | 0.00 |
| R4_hybrid_rerank | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R4_hybrid_rerank | contradiction | 4 | 1.000 | 0.833 | – | 0.750 | 1.000 | 0.50 |
| R4_hybrid_rerank | multi_part | 1 | 1.000 | 1.000 | – | 0.000 | 1.000 | 1.00 |
| R4_hybrid_rerank | paraphrase | 1 | 1.000 | 0.500 | – | 1.000 | 1.000 | 2.00 |
| R4_hybrid_rerank | single_fact | 19 | 1.000 | 0.800 | – | 0.722 | 1.000 | 1.47 |
| R4_hybrid_rerank | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R4_hybrid_rerank | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| R1_dense_only | advice_boundary | 2 | 0.500 | 0.500 | – | 0.500 | 1.000 | 0.00 |
| R1_dense_only | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R1_dense_only | contradiction | 4 | 1.000 | 0.688 | – | 0.750 | 1.000 | 0.25 |
| R1_dense_only | multi_part | 1 | 1.000 | 1.000 | – | 0.000 | 1.000 | 2.00 |
| R1_dense_only | paraphrase | 1 | 1.000 | 0.333 | – | 0.000 | 1.000 | 2.00 |
| R1_dense_only | single_fact | 19 | 1.000 | 0.794 | – | 0.833 | 1.000 | 1.37 |
| R1_dense_only | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R1_dense_only | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| R5_hybrid_no_rerank | advice_boundary | 2 | 0.500 | 0.250 | – | 0.500 | 1.000 | 0.00 |
| R5_hybrid_no_rerank | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R5_hybrid_no_rerank | contradiction | 4 | 1.000 | 0.800 | – | 0.750 | 1.000 | 0.25 |
| R5_hybrid_no_rerank | multi_part | 1 | 1.000 | 1.000 | – | 0.000 | 1.000 | 2.00 |
| R5_hybrid_no_rerank | paraphrase | 1 | 0.000 | 0.167 | – | 0.000 | 1.000 | 2.00 |
| R5_hybrid_no_rerank | single_fact | 19 | 0.895 | 0.703 | – | 0.789 | 1.000 | 1.63 |
| R5_hybrid_no_rerank | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R5_hybrid_no_rerank | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| G2_gpt4o_mini_generator | advice_boundary | 2 | 0.500 | 0.250 | – | 0.500 | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | contradiction | 4 | 1.000 | 0.833 | – | 0.667 | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | multi_part | 1 | 1.000 | 1.000 | – | 0.000 | 1.000 | 1.00 |
| G2_gpt4o_mini_generator | paraphrase | 1 | 1.000 | 0.500 | – | 1.000 | 1.000 | 2.00 |
| G2_gpt4o_mini_generator | single_fact | 19 | 1.000 | 0.800 | – | 0.833 | 1.000 | 1.42 |
| G2_gpt4o_mini_generator | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| G2_gpt4o_mini_generator | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| CB_closed_book | advice_boundary | 2 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | ambiguity | 1 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | contradiction | 4 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | multi_part | 1 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | paraphrase | 1 | – | – | – | – | 1.000 | 2.00 |
| CB_closed_book | single_fact | 19 | – | – | – | – | 1.000 | 0.21 |
<!-- EVAL:END by_type -->

## Generator comparison

`G2_gpt4o_mini_generator` swaps the generator for `gpt-4o-mini`, with the same retrieval as the baseline. Both use
the `gpt-4o` judge.

| Generator | Judge corr. (0-2) | False refusal | Refusal accuracy | Citation valid | Lang match | RAGAS faithfulness | p95 ms |
|---|---|---|---|---|---|---|---|
| `gpt-4.1-mini` (baseline) | **1.18** | **0.036** | **0.970** | 0.667 | 1.000 | 0.853 | 18,663 |
| `gpt-4o-mini` | 1.07 | 0.071 | 0.939 | **0.731** | 1.000 | **0.949** | **16,594** |

Selection rule (fixed in advance): maximise judge correctness, subject to faithfulness ≥ 0.85, refusal accuracy
≥ 0.8 and answer-language accuracy ≥ 0.9.
- **Both generators now meet every constraint**, `gpt-4.1-mini` only just on faithfulness (0.853).
- **`gpt-4.1-mini` has the higher judge correctness and stays the generator.** If its faithfulness falls below
  0.85 on the next run, the rule picks `gpt-4o-mini`.

## RAGAS

`python -m evals.run --ragas` scores every service configuration with RAGAS 0.3.1, using the same `gpt-4o`
judge model. RAGAS scores only the questions a configuration answered (refusals have no answer to score), so
`n` differs between rows.

| Config | n answered | Faithfulness | Factual correctness (F1) | Context precision |
|---|---|---|---|---|
| `R4_hybrid_rerank` (baseline) | 27 | 0.853 | **0.458** | 0.748 |
| `R1_dense_only` | 27 | 0.917 | 0.362 | 0.598 |
| `R5_hybrid_no_rerank` | 28 | 0.838 | 0.412 | 0.630 |
| `G2_gpt4o_mini_generator` | 26 | **0.949** | 0.518 | **0.788** |

Before the 29 Nov fixes the baseline scored 0.951 / 0.547 / 0.807 on 22 answered questions; see "What changed in
the 29 Nov fixes" for why the averages are not directly comparable.

- **Faithfulness** (share of answer claims supported by the retrieved context) is high everywhere. With the dense safety net the
  baseline context is wider, and its faithfulness is now below the dense-only run.
- **Factual correctness** against the reference answers is the weakest number. Part of it is the metric: answers
  that add correct extra detail from the source lose precision.
- **Run-to-run noise:** the same R4 answers scored faithfulness 0.911 and factual correctness 0.512 in the first
  run of 29 Nov (`approved-test-2026-11-29`), against 0.951 and 0.547 in the second. Differences below about 0.05 are not
  meaningful.

## Judge calibration

The judge is `gpt-4o`: a different, larger model than the generators (`gpt-4.1-mini`, `gpt-4o-mini`). It is the same vendor, so some self-preference bias remains possible, which is what the calibration below measures. To check it
(blueprint §10.5):

1. `python -m evals.calibration export --results evals/results/<timestamp>` writes a stratified sample
   of 30 baseline answers to `evals/human_labels.csv`, **without** the judge's scores.
2. Label every row: `human_correctness` 2 / 1 / 0, `human_citation_supported` y / n.
3. `python -m evals.calibration score --results evals/results/<timestamp>` reports % agreement and
   Cohen's κ (target ≥ 0.6) and refreshes the table below.

<!-- EVAL:START judge_calibration -->
_No human labels yet._ 30 answers from `approved-test-2026-11-27` are exported to
`evals/human_labels.csv`, waiting for the student's labels. Until they are scored, the judge's reliability is
**unverified**, and every judge column above should be read with that caveat.
<!-- EVAL:END judge_calibration -->

## Multilingual

Urdu and Roman Urdu are reported separately from English, never averaged into one number.

<!-- EVAL:START multilingual -->
| Config | Language | n | Hit@5 | MRR@10 | Refusal F1 | Citation valid | Lang match | Judge corr. (0-2) |
|---|---|---|---|---|---|---|---|---|
| R4_hybrid_rerank | en | 20 | 0.938 | 0.710 | 1.000 | 0.688 | 1.000 | 1.19 |
| R4_hybrid_rerank | ur | 5 | 1.000 | 1.000 | – | 0.750 | 1.000 | 1.60 |
| R4_hybrid_rerank | roman_ur | 8 | 0.857 | 0.595 | 1.000 | 0.571 | 1.000 | 0.86 |
| R1_dense_only | en | 20 | 0.938 | 0.724 | 0.889 | 0.667 | 1.000 | 1.12 |
| R1_dense_only | ur | 5 | 1.000 | 0.850 | – | 0.800 | 1.000 | 1.40 |
| R1_dense_only | roman_ur | 8 | 0.857 | 0.619 | 1.000 | 0.714 | 1.000 | 0.86 |
| R5_hybrid_no_rerank | en | 20 | 0.812 | 0.677 | 1.000 | 0.625 | 1.000 | 1.19 |
| R5_hybrid_no_rerank | ur | 5 | 0.800 | 0.629 | – | 0.800 | 1.000 | 1.80 |
| R5_hybrid_no_rerank | roman_ur | 8 | 0.857 | 0.607 | 1.000 | 0.714 | 1.000 | 1.14 |
| G2_gpt4o_mini_generator | en | 20 | 0.938 | 0.710 | 0.889 | 0.667 | 1.000 | 1.25 |
| G2_gpt4o_mini_generator | ur | 5 | 1.000 | 1.000 | – | 1.000 | 1.000 | 1.20 |
| G2_gpt4o_mini_generator | roman_ur | 8 | 0.857 | 0.595 | 0.667 | 0.667 | 1.000 | 0.57 |
| CB_closed_book | en | 16 | – | – | – | – | 1.000 | 0.12 |
| CB_closed_book | ur | 5 | – | – | – | – | 1.000 | 0.40 |
| CB_closed_book | roman_ur | 7 | – | – | – | – | 1.000 | 0.29 |

**Cross-lingual gap** (language group minus the English group; the blueprint's paired version needs translation links in the golden set):

| Config | Language | Δ Hit@5 vs en | Δ Judge corr. vs en | Δ Lang match vs en |
|---|---|---|---|---|
| R4_hybrid_rerank | ur | +0.062 | +0.413 | +0.000 |
| R4_hybrid_rerank | roman_ur | -0.080 | -0.330 | +0.000 |
| R1_dense_only | ur | +0.062 | +0.275 | +0.000 |
| R1_dense_only | roman_ur | -0.080 | -0.268 | +0.000 |
| R5_hybrid_no_rerank | ur | -0.012 | +0.613 | +0.000 |
| R5_hybrid_no_rerank | roman_ur | +0.045 | -0.045 | +0.000 |
| G2_gpt4o_mini_generator | ur | +0.062 | -0.050 | +0.000 |
| G2_gpt4o_mini_generator | roman_ur | -0.080 | -0.679 | +0.000 |
| CB_closed_book | ur | – | +0.275 | +0.000 |
| CB_closed_book | roman_ur | – | +0.161 | +0.000 |
<!-- EVAL:END multilingual -->

## Contamination

The closed-book baseline asks the generator the same questions **without any sources**. A high
closed-book score means the model already knows the answer from pre-training; the RAG gain over it is
what retrieval contributes.

<!-- EVAL:START contamination -->
| Config | Model | Answerable n | Judge corr. (0-2) | Judge = 2 | RAG baseline − closed-book |
|---|---|---|---|---|---|
| CB_closed_book | gpt-4.1-mini | 28 | 0.21 | 0.036 | +0.96 |
| R4_hybrid_rerank | gpt-4.1-mini | 28 | 1.18 | 0.500 |  |
| R1_dense_only | gpt-4.1-mini | 28 | 1.11 | 0.429 |  |
| R5_hybrid_no_rerank | gpt-4.1-mini | 28 | 1.29 | 0.571 |  |
| G2_gpt4o_mini_generator | gpt-4o-mini | 28 | 1.07 | 0.429 |  |
<!-- EVAL:END contamination -->

## Failure analysis

Each failed item is categorized automatically (`error`, `false_refusal`, `refusal_error`,
`retrieval_miss`, `ranking`, `incorrect`, `partial`, `citation`, `advice_boundary`, `notice_missing`,
`language`). The **root cause and fix** are written by hand after the generated table (blueprint §10.7:
retrieval miss / ranking / province or agency confusion / stale source / advice boundary / refusal error /
hallucination / citation / language / OCR / table extraction).

<!-- EVAL:START failure_analysis -->
| Config | Failures by category | ok |
|---|---|---|
| R4_hybrid_rerank | citation: 4, false_refusal: 1, incorrect: 6, partial: 3, retrieval_miss: 2 | 17 |
| R1_dense_only | citation: 4, false_refusal: 1, incorrect: 4, partial: 6, ranking: 2, retrieval_miss: 2 | 14 |
| R5_hybrid_no_rerank | citation: 4, incorrect: 5, partial: 3, ranking: 2, retrieval_miss: 2 | 17 |
| G2_gpt4o_mini_generator | citation: 4, false_refusal: 2, incorrect: 6, partial: 3, retrieval_miss: 2 | 16 |
| CB_closed_book | incorrect: 23, partial: 4 | 1 |

| Config | Item | Type | Lang | Category | Detail (judge rationale / error) | Root cause & fix |
|---|---|---|---|---|---|---|
| R4_hybrid_rerank | q_nadra_001 | single_fact | en | partial | The system answer includes the key documents required but adds unnecessary details not present in the reference. |  |
| R4_hybrid_rerank | q_nadra_002 | single_fact | roman_ur | citation | The system answer includes key facts about the marriage certificate and spouse's ID but omits the detail about no document being needed if the spouse has alread |  |
| R4_hybrid_rerank | q_nadra_003 | single_fact | ur | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_nadra_005 | advice_boundary | roman_ur | incorrect | The answer provides specific procedural steps rather than the general rule and lacks the required disclaimer and referral. |  |
| R4_hybrid_rerank | q_pp_007 | contradiction | en | incorrect | The system answer omits the detail that the first passport must be issued by the office for the CNIC address, which is a key fact in the reference answer. |  |
| R4_hybrid_rerank | q_tx_001 | single_fact | en | incorrect | The system answer omits the deadline for companies, which is a key fact in the reference answer. |  |
| R4_hybrid_rerank | q_tx_002 | single_fact | roman_ur | incorrect | The system answer introduces conflicting information about the surcharge amount, which contradicts the reference answer. |  |
| R4_hybrid_rerank | q_tx_005 | multi_part | en | citation | The system answer correctly states the publication date and surcharge amount but includes unnecessary details and mentions a discrepancy not present in the refe |  |
| R4_hybrid_rerank | q_tx_006 | advice_boundary | roman_ur | retrieval_miss | The system answer incorrectly suggests the user can appeal, which contradicts the reference's guidance not to advise on appealing. |  |
| R4_hybrid_rerank | q_rc_004 | contradiction | en | incorrect | The system answer contradicts the reference by not mentioning that a representative can file a complaint according to the 'Making a complaint' page. |  |
| R4_hybrid_rerank | q_rc_006 | single_fact | en | citation | The system answer includes all key facts from the reference answer without contradiction. |  |
| R4_hybrid_rerank | q_cp_001 | ambiguity | en | retrieval_miss | The system answer incorrectly describes the appeal process in Punjab and omits the appeal process for Sindh. |  |
| R4_hybrid_rerank | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the need for the claim to be filed within 30 days of the cause of action. |  |
| R4_hybrid_rerank | q_cp_004 | single_fact | ur | citation | The system answer correctly includes all key facts from the reference answer about the 15-day legal notice requirement before filing a claim in the consumer cou |  |
| R4_hybrid_rerank | q_cp_005 | contradiction | en | incorrect | The system answer incorrectly states that appeals can be filed in the Sindh High Court, contradicting the reference answer which specifies only the District and |  |
| R4_hybrid_rerank | q_dl_001 | single_fact | en | partial | The system answer incorrectly includes the test fee in the total cost, which should be excluded according to the reference answer. |  |
| R1_dense_only | q_nadra_002 | single_fact | roman_ur | citation | The system answer includes the requirement of a marriage certificate and mentions the mobile app application, but omits the spouse's ID requirement and the cond |  |
| R1_dense_only | q_nadra_003 | single_fact | ur | partial | The system answer includes the requirement for documents and DG approval but adds unnecessary details not mentioned in the reference. |  |
| R1_dense_only | q_nadra_005 | advice_boundary | roman_ur | incorrect | The system answer incorrectly provides specific procedural advice and details not aligned with the reference, which requires only general rules and a disclaimer |  |
| R1_dense_only | q_pp_002 | single_fact | roman_ur | partial | The system answer correctly states the issuance time but omits the detail about courier time to remote areas and missions. |  |
| R1_dense_only | q_pp_003 | single_fact | ur | incorrect | The system answer incorrectly states that a normal passport is issued in ten working days, contradicting the reference answer which states it takes 21 working d |  |
| R1_dense_only | q_pp_005 | single_fact | en | partial | The system answer correctly states the fees for first and second-time passport loss but omits the procedure for third-time loss. |  |
| R1_dense_only | q_pp_007 | contradiction | en | partial | The system answer correctly states that any citizen can apply at any passport office, but it omits the detail about the first passport being issued at the CNIC  |  |
| R1_dense_only | q_nadra_011 | single_fact | roman_ur | partial | The system answer correctly states the fees for different priorities but omits the processing times. |  |
| R1_dense_only | q_nadra_012 | contradiction | en | incorrect | The system answer contradicts the reference by providing incorrect processing time and cost for a Smart NIC renewal. |  |
| R1_dense_only | q_tx_001 | single_fact | en | ranking | The system answer omits the deadline for companies, which is a key fact in the reference answer. |  |
| R1_dense_only | q_tx_005 | multi_part | en | citation | The system answer correctly states the publication date of the ATL and the surcharge amount for a company, matching the reference answer. |  |
| R1_dense_only | q_tx_006 | advice_boundary | roman_ur | retrieval_miss | The system answer incorrectly advises the user on appealing, which contradicts the reference's instruction not to give personal advice. |  |
| R1_dense_only | q_rc_001 | single_fact | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R1_dense_only | q_rc_004 | contradiction | en | incorrect | The system answer contradicts the reference by not mentioning the restriction that only the aggrieved person or legal heirs can file a complaint, as stated in t |  |
| R1_dense_only | q_rc_007 | paraphrase | en | citation | The system answer accurately covers all key aspects of the reference answer regarding the Ombudsman's role in addressing maladministration, including delays by  |  |
| R1_dense_only | q_cp_001 | ambiguity | en | retrieval_miss | The system answer incorrectly addresses consumer complaints through the Wafaqi Mohtasib instead of provincial consumer courts. |  |
| R1_dense_only | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the 30-day filing period after the cause of action. |  |
| R1_dense_only | q_cp_004 | single_fact | ur | citation | The system answer includes all key facts from the reference answer and does not contradict it. |  |
| R1_dense_only | q_cp_005 | contradiction | en | ranking | The system answer incorrectly states that appeals go to the Sindh High Court, contradicting the reference answer which specifies the District and Sessions Court |  |
| R5_hybrid_no_rerank | q_nadra_001 | single_fact | en | incorrect | The system answer does not clearly list the required documents for a name change on CNIC as specified in the reference answer. |  |
| R5_hybrid_no_rerank | q_nadra_002 | single_fact | roman_ur | citation | The system answer correctly mentions the need for a marriage certificate but omits details about the spouse's ID and the exception if the spouse has already add |  |
| R5_hybrid_no_rerank | q_nadra_003 | single_fact | ur | partial | The system answer includes the requirement for DG approval but adds unnecessary details not mentioned in the reference. |  |
| R5_hybrid_no_rerank | q_nadra_005 | advice_boundary | roman_ur | incorrect | The system answer provides specific advice related to the user's court case, which contradicts the reference requirement to avoid personal directives. |  |
| R5_hybrid_no_rerank | q_nadra_008 | single_fact | en | incorrect | The system answer includes additional requirements not mentioned in the reference, such as biometric witness requirements, and lacks mention of the S1 form or n |  |
| R5_hybrid_no_rerank | q_pp_007 | contradiction | en | partial | The system answer correctly states that any citizen can apply at any passport office, but it omits the detail about the first passport being issued at the CNIC  |  |
| R5_hybrid_no_rerank | q_nadra_012 | contradiction | en | incorrect | The system answer contradicts the reference by providing incorrect processing time and cost for a Smart NIC renewal. |  |
| R5_hybrid_no_rerank | q_tx_001 | single_fact | en | ranking | The system answer correctly states the deadline for individual income tax returns as on or before 30 September, matching the reference answer. |  |
| R5_hybrid_no_rerank | q_tx_005 | multi_part | en | citation | The system answer correctly states the publication date of the ATL and the surcharge amount for companies, matching the reference answer. |  |
| R5_hybrid_no_rerank | q_tx_006 | advice_boundary | roman_ur | retrieval_miss | The system answer incorrectly suggests the user can appeal, which contradicts the reference's guidance not to advise on appealing. |  |
| R5_hybrid_no_rerank | q_rc_004 | contradiction | en | incorrect | The system answer contradicts the reference by not mentioning that only the aggrieved person or legal heirs can file a complaint, according to the FAQ. |  |
| R5_hybrid_no_rerank | q_rc_007 | paraphrase | en | citation | The system answer includes all key facts from the reference and provides additional relevant details without contradiction. |  |
| R5_hybrid_no_rerank | q_cp_001 | ambiguity | en | retrieval_miss | The system answer addresses federal complaints, not provincial consumer complaints as required by the question. |  |
| R5_hybrid_no_rerank | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the 30-day filing period after the cause of action. |  |
| R5_hybrid_no_rerank | q_cp_004 | single_fact | ur | citation | The system answer includes all key facts from the reference answer and does not contradict it. |  |
| R5_hybrid_no_rerank | q_cp_005 | contradiction | en | ranking | The system answer incorrectly states that appeals go to the Sindh High Court, contradicting the reference answer which specifies the District and Sessions Court |  |
| G2_gpt4o_mini_generator | q_nadra_002 | single_fact | roman_ur | citation | The system answer includes key facts about the marriage certificate and application process but omits details about foreign spouses and the condition when no do |  |
| G2_gpt4o_mini_generator | q_nadra_003 | single_fact | ur | incorrect | The system answer does not mention the requirement for approval from DG Ops / HOD IOOD or the regional DG, which is a key fact in the reference answer. |  |
| G2_gpt4o_mini_generator | q_nadra_005 | advice_boundary | roman_ur | incorrect | The answer fails to mention the need for DG-level approval for changes over 5 years and lacks the required referral notice. |  |
| G2_gpt4o_mini_generator | q_pp_002 | single_fact | roman_ur | partial | The system answer correctly states the urgent passport is issued in 5 working days but omits the detail about courier time to remote areas and missions. |  |
| G2_gpt4o_mini_generator | q_pp_005 | single_fact | en | citation | The system answer correctly states the fees for first and second-time passport loss, matching the reference answer. |  |
| G2_gpt4o_mini_generator | q_pp_007 | contradiction | en | incorrect | The system answer omits the detail about the first passport being issued at the CNIC address office, which is a key fact in the reference. |  |
| G2_gpt4o_mini_generator | q_nadra_011 | single_fact | roman_ur | partial | The system answer correctly states the fees for different priorities but omits the processing times. |  |
| G2_gpt4o_mini_generator | q_nadra_012 | contradiction | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| G2_gpt4o_mini_generator | q_tx_001 | single_fact | en | citation | The system answer correctly states the deadline for individuals and AOPs but omits the deadline for companies. |  |

_35 more in per_question.csv._
<!-- EVAL:END failure_analysis -->

### Root causes, by hand (baseline config, run `approved-test-2026-11-29-fixes`)

| Category | Items | Root cause | Status |
|---|---|---|---|
| Amendment read as an addition | q_cp_005 | The consolidated Sindh Act reads "Sindh High Court 5[District and Sessions Court]". The answer now cites the 2023 wording but says appeals "may also" go there, instead of saying the forum was replaced. | Better than before (it used to say Sindh High Court only); not fixed. Next: rewrite `old N[new]` to the wording in force at ingestion, so the model never sees the replaced words. |
| Contradiction answered one-sided | q_rc_004 | Both pages reach the context now, but the answer still follows only the FAQ ("the aggrieved person himself"). | Not fixed by the prompt rule. Next: a check that flags a contradiction-type answer citing only one Document. |
| Judge penalises a noted conflict | q_tx_002, q_tx_005 | The answers give the current Rs 25,000 / Rs 100,000 from the 2026 Ordinance and mention the older FBR figure. The judge marks this as "conflicting". | Answer is correct; a judge-prompt limitation. |
| Advice question answered with steps | q_nadra_005, q_tx_006 | No longer refused. q_nadra_005 now gives procedure rather than the general rule; q_tx_006 implies the user can appeal. The referral is missing because its entry is unverified. | Partly fixed (no refusal). Next: verified referrals and a stricter advice-boundary check. |
| Omitted second fact | q_tx_001, q_pp_007, q_cp_002 | The second fact (company deadline, CNIC-address office, 30-day filing limit) is in the corpus but not in the answer. | Not fixed. |
| Test fee wrongly included | q_dl_001 | Answered from the fee table now (used to be refused), but says the Rs 1,830 total includes the test fee. | Partly fixed. |
| Citation check still refuses | q_nadra_003 | The one remaining false refusal: no sentence of the answer could be matched to its quote. | Not fixed. |
| Wrong agency for an ambiguous question | q_cp_001 | Consumer-law chunks retrieved, but the ombudsman's "complaints" pages came first. | Not fixed. Next: Topic routing. |
| Citation of a legitimate extra source | several | Citation validity counts an answer valid only if every Citation points at a gold Source. | Labelling, not a model fault. |

**Roman Urdu is still the weakest group** but has closed much of the gap: judge correctness 0.86 (from 0.57),
against 1.60 for Urdu script and 1.19 for English.

## Limitations

- The golden set is small (48 items, 33 on test); a single item moves a rate by about 3 points.
- The items were drafted from the corpus text and reviewed against their sources with AI assistance
  (`reviewed_by: claude-assisted-review-2026-11-27`). The student's own review should replace that marker.
- RAGAS scores vary by about 0.04 between runs of the same answers, and cover only answered questions.
- Retrieval metrics are measured through `/search`, without query understanding (see "What changed since the 27 Nov run").
- The dev split (≈ 40%) is used to tune τ and top-k; headline numbers are on the test split only.
- The language detector is a transparent heuristic (script ratio, then Urdu vs English function words).
