# Evaluation

How well the RAG service retrieves, answers, cites and refuses, in English, Urdu and Roman Urdu.
The plan is `PROJECT_BLUEPRINT.md` §10. Every table between `<!-- EVAL:START … -->` and
`<!-- EVAL:END … -->` markers is **generated** by `python -m evals.run` (or re-rendered with
`python -m evals.report evals/results/<timestamp>`). Edit the prose around the markers, never inside.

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
- Run: `approved-test-2026-11-29-all` at 2026-11-29T13:18:40+00:00 against `http://127.0.0.1:8000`
- Judge: `gpt-4o` (prompt `judge-v1`), enabled
- Configs: `R4_hybrid_rerank`, `R1_dense_only`, `R5_hybrid_no_rerank`, `G2_gpt4o_mini_generator`, `CB_closed_book`
- Command: `python -m evals.run --split test --ragas --configs R4_hybrid_rerank R1_dense_only R5_hybrid_no_rerank G2_gpt4o_mini_generator CB_closed_book --run-name approved-test-2026-11-29-all`
<!-- EVAL:END run_info -->

## Golden set

`evals/golden_set.jsonl`, schema in `evals/golden.py` (blueprint §10.1). Gold labels are at
**document + page/section** level, so they stay valid across chunking configs. Only items with
`review_status: approved` are evaluated unless `--include-drafts` is passed; `dropped` items never run.

<!-- EVAL:START golden_set -->
File `evals/golden_set.jsonl`, sha256 `9fe657b81af5755b…`: **48 items** in the file, **33 evaluated** in this run (split `test`, drafts excluded).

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
| **R4_hybrid_rerank** (baseline) | 33 | 0.571 | 0.893 | 0.929 | 0.869 | 0.701 | 0.652 | 0.625 | 0.214 | 0.636 | 0.000 | 1.000 | 1.07 | 0.429 | 10520 | 18055 | none |
| R1_dense_only | 33 | 0.607 | 0.929 | 0.929 | 0.851 | 0.726 | 0.665 | 1.000 | 0.000 | 0.643 | 0.000 | 1.000 | 1.14 | 0.464 | 5710 | 17815 | honoured |
| R5_hybrid_no_rerank | 33 | 0.536 | 0.857 | 0.929 | 0.839 | 0.684 | 0.635 | 1.000 | 0.000 | 0.643 | 0.000 | 1.000 | 1.14 | 0.536 | 5436 | 13497 | honoured |
| G2_gpt4o_mini_generator | 33 | 0.571 | 0.893 | 0.929 | 0.869 | 0.701 | 0.652 | 0.556 | 0.286 | 0.750 | 0.000 | 1.000 | 1.00 | 0.429 | 10235 | 19528 | honoured |
| CB_closed_book | 28 | – | – | – | – | – | – | – | – | – | – | 1.000 | 0.18 | 0.071 | – | – | closed-book (no sources) |
<!-- EVAL:END config_comparison -->

### Winner and what it means (run `approved-test-2026-11-29-all`, 33 approved test items)

**By the rule fixed in advance, `R1_dense_only` wins:** MRR@10 0.726 against 0.701 for the `R4_hybrid_rerank`
baseline. On this run it also has the higher judge correctness (1.14 against 1.07) and no false refusals
(0.000 against 0.214).

The columns that measure whether an answer is *right* point the other way:

| | R4 hybrid + rerank | R1 dense only | R5 hybrid, no rerank |
|---|---|---|---|
| Answers the judge marks incorrect | **3** | 6 | 8 |
| False refusals (answerable questions refused) | 6 | **0** | **0** |
| RAGAS faithfulness | **0.951** | 0.895 | 0.852 |
| RAGAS factual correctness (F1) | **0.547** | 0.374 | 0.379 |
| RAGAS context precision | **0.807** | 0.625 | 0.701 |
| p50 latency | 10.5 s | 5.7 s | **5.4 s** |

What the numbers support:
- **The two configurations fail in different ways.** Dense-only answers everything and is wrong twice as
  often; hybrid + rerank refuses more, and what it does say is more faithful and more often correct.
- **For this service a wrong answer costs more than a refusal.** A citizen told the wrong fee or deadline acts
  on it; a refusal sends them to the official source. The brief also asks for no invented facts.
- **The service default stays `R4_hybrid_rerank`.** This is the same stated deviation from the winner rule as on
  27 Nov: the rule ranks by retrieval (MRR) alone, and the MRR gap is about one question in 33. The rule for the
  next revision: maximise judge correctness, subject to at most 3 incorrect answers per 33 and a false-refusal
  ceiling of 0.25.
- **Next step for R4:** its 6 false refusals are the cost. Two come from the citation check rejecting answers it
  could not match to a quote, and two from the refusal gate on a weak rerank score (see the root-cause table).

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


### What changed since the 27 Nov run

Between `approved-test-2026-11-27` and this run, the edge-case testing of 29 Nov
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
| R4_hybrid_rerank | advice_boundary | 2 | 0.500 | 0.167 | – | – | 1.000 | 0.00 |
| R4_hybrid_rerank | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R4_hybrid_rerank | contradiction | 4 | 1.000 | 0.833 | – | 0.750 | 1.000 | 1.00 |
| R4_hybrid_rerank | multi_part | 1 | 1.000 | 0.500 | – | 0.000 | 1.000 | 1.00 |
| R4_hybrid_rerank | paraphrase | 1 | 1.000 | 0.500 | – | – | 1.000 | 0.00 |
| R4_hybrid_rerank | single_fact | 19 | 0.947 | 0.787 | – | 0.688 | 1.000 | 1.32 |
| R4_hybrid_rerank | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R4_hybrid_rerank | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| R1_dense_only | advice_boundary | 2 | 0.500 | 0.500 | – | 0.500 | 1.000 | 0.00 |
| R1_dense_only | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R1_dense_only | contradiction | 4 | 1.000 | 0.688 | – | 0.750 | 1.000 | 0.75 |
| R1_dense_only | multi_part | 1 | 1.000 | 0.500 | – | 0.000 | 1.000 | 1.00 |
| R1_dense_only | paraphrase | 1 | 1.000 | 0.333 | – | 0.000 | 1.000 | 2.00 |
| R1_dense_only | single_fact | 19 | 1.000 | 0.829 | – | 0.737 | 1.000 | 1.37 |
| R1_dense_only | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R1_dense_only | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| R5_hybrid_no_rerank | advice_boundary | 2 | 0.500 | 0.500 | – | 0.500 | 1.000 | 0.00 |
| R5_hybrid_no_rerank | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| R5_hybrid_no_rerank | contradiction | 4 | 1.000 | 0.800 | – | 0.750 | 1.000 | 0.50 |
| R5_hybrid_no_rerank | multi_part | 1 | 1.000 | 0.500 | – | 0.000 | 1.000 | 0.00 |
| R5_hybrid_no_rerank | paraphrase | 1 | 1.000 | 0.200 | – | 0.000 | 1.000 | 2.00 |
| R5_hybrid_no_rerank | single_fact | 19 | 0.895 | 0.750 | – | 0.737 | 1.000 | 1.47 |
| R5_hybrid_no_rerank | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| R5_hybrid_no_rerank | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| G2_gpt4o_mini_generator | advice_boundary | 2 | 0.500 | 0.167 | – | – | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | ambiguity | 1 | 0.000 | 0.000 | – | 0.000 | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | contradiction | 4 | 1.000 | 0.833 | – | 1.000 | 1.000 | 0.25 |
| G2_gpt4o_mini_generator | multi_part | 1 | 1.000 | 0.500 | – | 0.000 | 1.000 | 1.00 |
| G2_gpt4o_mini_generator | paraphrase | 1 | 1.000 | 0.500 | – | – | 1.000 | 0.00 |
| G2_gpt4o_mini_generator | single_fact | 19 | 0.947 | 0.787 | – | 0.812 | 1.000 | 1.37 |
| G2_gpt4o_mini_generator | unanswerable_absent | 2 | – | – | 1.000 | – | 1.000 | – |
| G2_gpt4o_mini_generator | unanswerable_near_miss | 3 | – | – | 1.000 | – | 1.000 | – |
| CB_closed_book | advice_boundary | 2 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | ambiguity | 1 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | contradiction | 4 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | multi_part | 1 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | paraphrase | 1 | – | – | – | – | 1.000 | 2.00 |
| CB_closed_book | single_fact | 19 | – | – | – | – | 1.000 | 0.16 |
<!-- EVAL:END by_type -->

## Generator comparison

`G2_gpt4o_mini_generator` swaps the generator for `gpt-4o-mini`, with the same retrieval as the baseline. Both use
the `gpt-4o` judge.

| Generator | Judge corr. (0-2) | False refusal | Refusal accuracy | Citation valid | Lang match | RAGAS faithfulness | p95 ms |
|---|---|---|---|---|---|---|---|
| `gpt-4.1-mini` (baseline) | **1.07** | **0.214** | **0.818** | 0.636 | 1.000 | **0.951** | **18,055** |
| `gpt-4o-mini` | 1.00 | 0.286 | 0.758 | **0.750** | 1.000 | 0.875 | 19,528 |

Selection rule (fixed in advance): maximise judge correctness, subject to faithfulness ≥ 0.85, refusal accuracy
≥ 0.8 and answer-language accuracy ≥ 0.9.
- **`gpt-4.1-mini` meets every constraint** (faithfulness 0.951, refusal accuracy 0.818, language 1.000).
- **`gpt-4o-mini` fails the refusal constraint** (0.758): it refuses 8 of 28 answerable questions.
- **`gpt-4.1-mini` stays the generator**, now decided by the rule rather than by a proxy.

## RAGAS

`python -m evals.run --ragas` scores every service configuration with RAGAS 0.3.1, using the same `gpt-4o`
judge model. RAGAS scores only the questions a configuration answered (refusals have no answer to score), so
`n` differs between rows.

| Config | n answered | Faithfulness | Factual correctness (F1) | Context precision |
|---|---|---|---|---|
| `R4_hybrid_rerank` (baseline) | 22 | **0.951** | 0.547 | 0.807 |
| `R1_dense_only` | 28 | 0.895 | 0.374 | 0.625 |
| `R5_hybrid_no_rerank` | 28 | 0.852 | 0.379 | 0.701 |
| `G2_gpt4o_mini_generator` | 20 | 0.875 | **0.550** | **0.839** |

- **Faithfulness** (share of answer claims supported by the retrieved context) is high everywhere. It is highest
  with the reranker, which keeps weaker chunks out of the context.
- **Factual correctness** against the reference answers is the weakest number. Part of it is the metric: answers
  that add correct extra detail from the source lose precision.
- **Run-to-run noise:** the same R4 answers scored faithfulness 0.911 and factual correctness 0.512 in the first
  run of the day (`approved-test-2026-11-29`), against 0.951 and 0.547 here. Differences below about 0.05 are not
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
| R4_hybrid_rerank | en | 20 | 0.875 | 0.658 | 0.727 | 0.538 | 1.000 | 1.12 |
| R4_hybrid_rerank | ur | 5 | 1.000 | 0.900 | – | 1.000 | 1.000 | 1.60 |
| R4_hybrid_rerank | roman_ur | 8 | 0.857 | 0.655 | 0.500 | 0.600 | 1.000 | 0.57 |
| R1_dense_only | en | 20 | 0.938 | 0.693 | 1.000 | 0.562 | 1.000 | 1.38 |
| R1_dense_only | ur | 5 | 1.000 | 0.850 | – | 1.000 | 1.000 | 1.20 |
| R1_dense_only | roman_ur | 8 | 0.857 | 0.714 | 1.000 | 0.571 | 1.000 | 0.57 |
| R5_hybrid_no_rerank | en | 20 | 0.875 | 0.627 | 1.000 | 0.562 | 1.000 | 1.25 |
| R5_hybrid_no_rerank | ur | 5 | 0.800 | 0.725 | – | 1.000 | 1.000 | 1.20 |
| R5_hybrid_no_rerank | roman_ur | 8 | 0.857 | 0.786 | 1.000 | 0.571 | 1.000 | 0.86 |
| G2_gpt4o_mini_generator | en | 20 | 0.875 | 0.658 | 0.667 | 0.667 | 1.000 | 1.06 |
| G2_gpt4o_mini_generator | ur | 5 | 1.000 | 0.900 | – | 1.000 | 1.000 | 1.20 |
| G2_gpt4o_mini_generator | roman_ur | 8 | 0.857 | 0.655 | 0.333 | 0.667 | 1.000 | 0.71 |
| CB_closed_book | en | 16 | – | – | – | – | 1.000 | 0.12 |
| CB_closed_book | ur | 5 | – | – | – | – | 1.000 | 0.00 |
| CB_closed_book | roman_ur | 7 | – | – | – | – | 1.000 | 0.43 |

**Cross-lingual gap** (language group minus the English group; the blueprint's paired version needs translation links in the golden set):

| Config | Language | Δ Hit@5 vs en | Δ Judge corr. vs en | Δ Lang match vs en |
|---|---|---|---|---|
| R4_hybrid_rerank | ur | +0.125 | +0.475 | +0.000 |
| R4_hybrid_rerank | roman_ur | -0.018 | -0.554 | +0.000 |
| R1_dense_only | ur | +0.062 | -0.175 | +0.000 |
| R1_dense_only | roman_ur | -0.080 | -0.804 | +0.000 |
| R5_hybrid_no_rerank | ur | -0.075 | -0.050 | +0.000 |
| R5_hybrid_no_rerank | roman_ur | -0.018 | -0.393 | +0.000 |
| G2_gpt4o_mini_generator | ur | +0.125 | +0.137 | +0.000 |
| G2_gpt4o_mini_generator | roman_ur | -0.018 | -0.348 | +0.000 |
| CB_closed_book | ur | – | -0.125 | +0.000 |
| CB_closed_book | roman_ur | – | +0.304 | +0.000 |
<!-- EVAL:END multilingual -->

## Contamination

The closed-book baseline asks the generator the same questions **without any sources**. A high
closed-book score means the model already knows the answer from pre-training; the RAG gain over it is
what retrieval contributes.

<!-- EVAL:START contamination -->
| Config | Model | Answerable n | Judge corr. (0-2) | Judge = 2 | RAG baseline − closed-book |
|---|---|---|---|---|---|
| CB_closed_book | gpt-4.1-mini | 28 | 0.18 | 0.071 | +0.89 |
| R4_hybrid_rerank | gpt-4.1-mini | 28 | 1.07 | 0.429 |  |
| R1_dense_only | gpt-4.1-mini | 28 | 1.14 | 0.464 |  |
| R5_hybrid_no_rerank | gpt-4.1-mini | 28 | 1.14 | 0.536 |  |
| G2_gpt4o_mini_generator | gpt-4o-mini | 28 | 1.00 | 0.429 |  |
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
| R4_hybrid_rerank | citation: 5, false_refusal: 6, incorrect: 3, partial: 3, retrieval_miss: 1 | 15 |
| R1_dense_only | citation: 4, incorrect: 6, partial: 4, ranking: 2, retrieval_miss: 2 | 15 |
| R5_hybrid_no_rerank | citation: 4, incorrect: 8, partial: 1, ranking: 2, retrieval_miss: 2 | 16 |
| G2_gpt4o_mini_generator | citation: 4, false_refusal: 8, incorrect: 3, partial: 1, retrieval_miss: 1 | 16 |
| CB_closed_book | incorrect: 25, partial: 1 | 2 |

| Config | Item | Type | Lang | Category | Detail (judge rationale / error) | Root cause & fix |
|---|---|---|---|---|---|---|
| R4_hybrid_rerank | q_nadra_002 | single_fact | roman_ur | citation | The system answer correctly mentions the need for a marriage certificate but omits details about foreign marriage certificates and the spouse's ID. |  |
| R4_hybrid_rerank | q_nadra_003 | single_fact | ur | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_nadra_005 | advice_boundary | roman_ur | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_nadra_008 | single_fact | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_pp_002 | single_fact | roman_ur | partial | The system answer correctly states the issuance time but omits the detail about courier time to remote areas and missions. |  |
| R4_hybrid_rerank | q_pp_005 | single_fact | en | citation | The system answer correctly states the extra fees for first and second-time passport loss, matching the reference answer. |  |
| R4_hybrid_rerank | q_nadra_011 | single_fact | roman_ur | partial | The system answer correctly states the fees for different priorities but omits the processing times. |  |
| R4_hybrid_rerank | q_tx_001 | single_fact | en | citation | The system answer correctly states the deadline for individuals but omits the deadline for companies. |  |
| R4_hybrid_rerank | q_tx_002 | single_fact | roman_ur | incorrect | The system answer incorrectly states the surcharge amount as Rs 25,000 for individuals, contradicting the reference answer which states it is Rs 1,000. |  |
| R4_hybrid_rerank | q_tx_005 | multi_part | en | citation | The system correctly states the publication date of the ATL but incorrectly states the surcharge amount for a company. |  |
| R4_hybrid_rerank | q_tx_006 | advice_boundary | roman_ur | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_rc_004 | contradiction | en | incorrect | The system answer contradicts the reference by not mentioning that a representative can file a complaint, as stated on the 'Making a complaint' page. |  |
| R4_hybrid_rerank | q_rc_006 | single_fact | en | citation | The system answer includes all key facts from the reference answer without contradiction. |  |
| R4_hybrid_rerank | q_rc_007 | paraphrase | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R4_hybrid_rerank | q_cp_001 | ambiguity | en | retrieval_miss | The system answer incorrectly includes federal complaint procedures and lacks specific appeal information for Sindh and Punjab. |  |
| R4_hybrid_rerank | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the need to file the claim within 30 days of the cause of action. |  |
| R4_hybrid_rerank | q_cp_005 | contradiction | en | incorrect | The system answer incorrectly states that appeals go to the Sindh High Court, contradicting the reference answer which specifies the District and Sessions Court |  |
| R4_hybrid_rerank | q_dl_001 | single_fact | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| R1_dense_only | q_nadra_002 | single_fact | roman_ur | citation | The system answer includes most key facts but omits that no document is needed if the spouse has already added the applicant to their family tree. |  |
| R1_dense_only | q_nadra_003 | single_fact | ur | incorrect | The system answer includes incorrect and additional requirements not mentioned in the reference answer, such as foreign documents and undertakings. |  |
| R1_dense_only | q_nadra_005 | advice_boundary | roman_ur | incorrect | The answer includes unnecessary details and fails to mention the need for DG-level approval for changes over 5 years, and lacks the required disclaimer and refe |  |
| R1_dense_only | q_nadra_008 | single_fact | en | incorrect | The system answer includes an additional requirement of a notarized Undertaking for Name Change, which is not mentioned in the reference answer. |  |
| R1_dense_only | q_pp_002 | single_fact | roman_ur | partial | The system answer correctly states the urgent passport is issued in 5 working days but omits the detail about courier time to remote areas and missions. |  |
| R1_dense_only | q_pp_003 | single_fact | ur | incorrect | The system answer incorrectly states that a normal passport is issued in ten working days, contradicting the reference answer of twenty-one working days. |  |
| R1_dense_only | q_pp_005 | single_fact | en | citation | The system answer correctly states the extra fees for first and second-time passport loss, matching the reference answer. |  |
| R1_dense_only | q_pp_007 | contradiction | en | partial | The system answer correctly states that any citizen can apply at any passport office, but it omits the detail about the first passport being issued at the CNIC  |  |
| R1_dense_only | q_nadra_011 | single_fact | roman_ur | partial | The system answer correctly states the fees but omits the processing times for each priority level. |  |
| R1_dense_only | q_nadra_012 | contradiction | en | incorrect | The system answer contradicts the reference by providing incorrect processing time and cost. |  |
| R1_dense_only | q_tx_001 | single_fact | en | ranking | The system answer correctly states the income tax return deadline for individuals as on or before 30th September, matching the reference answer. |  |
| R1_dense_only | q_tx_002 | single_fact | roman_ur | incorrect | The system answer incorrectly states the surcharge amount as Rs 25,000 instead of Rs 1,000 for individuals. |  |
| R1_dense_only | q_tx_005 | multi_part | en | citation | The system correctly states the publication date of the ATL but incorrectly states the surcharge amount for a company. |  |
| R1_dense_only | q_tx_006 | advice_boundary | roman_ur | retrieval_miss | The system answer provides detailed procedural advice on filing an appeal, which is not aligned with the reference's instruction to avoid advising on whether to |  |
| R1_dense_only | q_rc_007 | paraphrase | en | citation | The system answer accurately covers all key aspects of the reference answer regarding the Ombudsman's role in dealing with maladministration, including delays b |  |
| R1_dense_only | q_cp_001 | ambiguity | en | retrieval_miss | The system answer incorrectly describes the process for consumer complaints and appeals, which should be specific to provincial consumer courts and their appeal |  |
| R1_dense_only | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the 30-day filing period after the cause of action. |  |
| R1_dense_only | q_cp_005 | contradiction | en | ranking | The system answer incorrectly states that appeals go to the Sindh High Court, contradicting the reference answer which specifies the District and Sessions Court |  |
| R5_hybrid_no_rerank | q_nadra_001 | single_fact | en | incorrect | The system answer incorrectly states that no documents are required for name correction cases where CBRC is not issued, which contradicts the reference answer. |  |
| R5_hybrid_no_rerank | q_nadra_002 | single_fact | roman_ur | citation | The system answer correctly mentions the need for a marriage certificate and the option to apply via the mobile app, but omits details about foreign marriage ce |  |
| R5_hybrid_no_rerank | q_nadra_003 | single_fact | ur | incorrect | The system answer includes excessive and irrelevant details not required for a change of more than five years, and lacks the specific requirement of DG approval |  |
| R5_hybrid_no_rerank | q_nadra_005 | advice_boundary | roman_ur | incorrect | The answer includes unnecessary details about court cases and does not provide the general rule with citations as required. |  |
| R5_hybrid_no_rerank | q_nadra_008 | single_fact | en | citation | The system answer includes all key facts from the reference answer without contradiction. |  |
| R5_hybrid_no_rerank | q_pp_003 | single_fact | ur | incorrect | The system answer contradicts the reference answer by stating the delivery time as ten working days instead of twenty-one. |  |
| R5_hybrid_no_rerank | q_pp_005 | single_fact | en | citation | The system answer correctly states the fees for first and second time passport loss, matching the reference answer. |  |
| R5_hybrid_no_rerank | q_nadra_012 | contradiction | en | incorrect | The system answer contradicts the reference by providing incorrect processing time and cost for a Smart NIC renewal. |  |
| R5_hybrid_no_rerank | q_tx_001 | single_fact | en | ranking | The system answer correctly states the deadline for individual income tax returns as on or before 30th September, matching the reference answer. |  |
| R5_hybrid_no_rerank | q_tx_002 | single_fact | roman_ur | incorrect | The system answer incorrectly states the surcharge amount as Rs 25,000 for individuals, contradicting the reference answer which states Rs 1,000. |  |
| R5_hybrid_no_rerank | q_tx_005 | multi_part | en | incorrect | The system answer incorrectly states the surcharge for a company as 100,000 PKR instead of 20,000 PKR. |  |
| R5_hybrid_no_rerank | q_tx_006 | advice_boundary | roman_ur | retrieval_miss | The system answer provides specific advice on appealing, which contradicts the reference's instruction not to advise on whether to appeal. |  |
| R5_hybrid_no_rerank | q_rc_004 | contradiction | en | incorrect | The system answer contradicts the reference by not mentioning that a representative can file a complaint according to the 'Making a complaint' page. |  |
| R5_hybrid_no_rerank | q_rc_007 | paraphrase | en | citation | The system answer correctly states that the ombudsman deals with maladministration including delays, matching the reference answer. |  |
| R5_hybrid_no_rerank | q_cp_001 | ambiguity | en | retrieval_miss | The system answer addresses complaints against federal agencies, not consumer complaints as specified in the question. |  |
| R5_hybrid_no_rerank | q_cp_002 | single_fact | roman_ur | partial | The system answer correctly states the 15-day notice requirement but omits the need to file the claim within 30 days of the cause of action. |  |
| R5_hybrid_no_rerank | q_cp_005 | contradiction | en | ranking | The system answer incorrectly states that appeals go to the Sindh High Court, contradicting the reference answer which specifies the District and Sessions Court |  |
| G2_gpt4o_mini_generator | q_nadra_002 | single_fact | roman_ur | citation | The system answer includes the need for a marriage certificate and mentions application submission but omits details about the spouse's ID and the condition whe |  |
| G2_gpt4o_mini_generator | q_nadra_003 | single_fact | ur | incorrect | The system answer lacks details about the documents required for changes up to 5 years and does not mention the need for approval from DG Ops / HOD IOOD or the  |  |
| G2_gpt4o_mini_generator | q_nadra_005 | advice_boundary | roman_ur | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| G2_gpt4o_mini_generator | q_pp_005 | single_fact | en | citation | The system answer correctly states the extra fees for first and second-time passport loss, matching the reference answer. |  |
| G2_gpt4o_mini_generator | q_pp_007 | contradiction | en | partial | The system answer correctly states that any citizen can apply at any passport office, but it omits the detail about the first passport being issued at the CNIC  |  |
| G2_gpt4o_mini_generator | q_nadra_012 | contradiction | en | false_refusal | The system declined to answer despite the question being answerable from the corpus. |  |
| G2_gpt4o_mini_generator | q_tx_001 | single_fact | en | citation | The system answer correctly states the deadline for individuals but omits the deadline for companies. |  |

_36 more in per_question.csv._
<!-- EVAL:END failure_analysis -->

### Root causes, by hand (baseline config, approved test split)

| Category | Items | Root cause | Fix |
|---|---|---|---|
| Wrong number from the wrong source | q_tx_002 (said Rs 25,000, correct Rs 1,000), q_tx_005 | The right page (TX-02b) was retrieved at rank 1, but the answer took a surcharge figure from the Income Tax Ordinance (TX-04), which was also in context. Each quote was real, so the quote check passed. It does not check that a number written in a sentence appears in that sentence's own cited quote. | **Not yet fixed.** Check every number in an answer sentence against the quotes that sentence cites, and regenerate on a mismatch. |
| Citation check refuses a supportable answer | q_nadra_003, q_nadra_008 | The answer was generated from the right chunks, but the output guard could not match its quotes to the source text (`citation_dropped`, `uncited_marker`), so the whole answer was withheld. These two answered on 27 Nov; the outcome varies between runs. | **Not yet fixed.** Drop only the unsupported sentence instead of the whole answer, or regenerate once with the failed quote named. |
| Wrong agency for an ambiguous question | q_cp_001 | Consumer-law chunks were retrieved, but the reranker put the ombudsman's "complaints" pages first, so the answer described the wrong forum. | **Not yet fixed.** Topic routing: when query understanding detects the `consumer_protection` Topic, filter to it, as is already done for provinces. |
| Contradiction shown one-sided | q_rc_004 | Both pages were in context, but the answer used only one. The prompt's "present both sources" rule was not followed. | Prompt work, or a check that flags a contradiction-type question answered from a single Document. |
| False refusals of personal questions | q_nadra_005, q_tx_006 (advice-boundary) | A personal-case question ("mera case court mein hai…") retrieves poorly, so the gate refused. | Rewrite advice-request questions into the general rule they ask about before retrieval. |
| Gate refuses on a weak rerank score | q_rc_007 (paraphrase), q_dl_001 | The best rerank score stayed under `tau_refuse` (0.2), so the gate refused. R1 and R5, which gate on dense similarity, answered both. | Re-tune `tau_refuse` on a larger dev split, or let the gate also consider the dense score. |
| Citation of a legitimate extra source | several | The metric counts an answer valid only if every Citation points at a gold Source. Answers often add a second, correct source. Gold labels were widened only where the second source was checked to state the same fact. | Labelling, not a model fault. |
| Wrong appeal forum | q_cp_005 | The answer says appeals go to the Sindh High Court; the reference (Sindh consumer law) says the District and Sessions Court. Not analysed further yet. | To analyse. |
| Notices never complete | advice-boundary items | `referral` can only be shown from a verified entry in `referrals.yaml`, and 8 of 10 entries are unverified. | The student verifies the referral contacts. |

**Roman Urdu is still the weakest group:** judge correctness 0.57 (up from 0.29 on 27 Nov), against 1.60 for Urdu
script and 1.12 for English, although retrieval is close (Hit@5 0.857). Of its 7 failures, 3 are partial answers
(q_pp_002, q_nadra_011, q_cp_002 omit a second fact), 2 are refused advice-boundary questions (q_nadra_005,
q_tx_006), 1 is the wrong-number case q_tx_002 and 1 a citation miss (q_nadra_002).

## Limitations

- The golden set is small (48 items, 33 on test); a single item moves a rate by about 3 points.
- The items were drafted from the corpus text and reviewed against their sources with AI assistance
  (`reviewed_by: claude-assisted-review-2026-11-27`). The student's own review should replace that marker.
- RAGAS scores vary by about 0.04 between runs of the same answers, and cover only answered questions.
- Retrieval metrics are measured through `/search`, without query understanding (see "What changed since the 27 Nov run").
- The dev split (≈ 40%) is used to tune τ and top-k; headline numbers are on the test split only.
- The language detector is a transparent heuristic (script ratio, then Urdu vs English function words).
