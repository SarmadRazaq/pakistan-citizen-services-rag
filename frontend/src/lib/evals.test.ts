import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  barWidth,
  baselineName,
  bestIndices,
  bestPerColumn,
  categoryName,
  failureRows,
  failureTotals,
  fmtJudge,
  fmtLatency,
  fmtMetric,
  fmtPct,
  fmtScore,
  humanize,
  languageName,
  pickRun,
  summarizeRun,
} from "./evals.ts";
import type { EvalConfigResult, EvalMetrics, EvalRunDetail, EvalRunSummary } from "./types.ts";

function cfg(overall: EvalMetrics, opts: { baseline?: boolean; kind?: string } = {}): EvalConfigResult {
  return {
    meta: { kind: opts.kind ?? "service", description: null, baseline: !!opts.baseline, model: null, override_honoured: null, overrides: {} },
    overall,
    by_type: {},
    by_language: {},
    failures: {},
    failed_items: [],
  };
}

function detail(configs: Record<string, EvalConfigResult>): EvalRunDetail {
  return {
    run: {
      name: "r",
      started_at: null,
      split: "test",
      judge: true,
      judge_model: "gpt-4o",
      judge_prompt_version: null,
      generation_models: [],
      configs: Object.keys(configs),
      command: null,
      include_drafts: false,
      golden: { total: 48, evaluated: 33, by_type: {}, by_language: {}, by_split: {}, by_status: {}, sha256: null },
    },
    configs,
  };
}

describe("formatting", () => {
  it("shows a dash for null and NaN", () => {
    for (const f of [fmtPct, fmtScore, fmtJudge, fmtLatency]) {
      assert.equal(f(null), "–");
      assert.equal(f(undefined), "–");
      assert.equal(f(Number.NaN), "–");
    }
    assert.equal(fmtMetric("pct", null), "–");
  });
  it("formats percent, score, judge and latency", () => {
    assert.equal(fmtPct(0.8928571), "89.3%");
    assert.equal(fmtPct(0), "0.0%");
    assert.equal(fmtScore(0.70059), "0.701");
    assert.equal(fmtJudge(0.9642857), "0.96");
    assert.equal(fmtLatency(850.4), "850 ms");
    assert.equal(fmtLatency(11300), "11.3 s");
    assert.equal(fmtMetric("ms", 18258.4), "18.3 s");
    assert.equal(fmtMetric("judge", 2), "2.00");
  });
  it("names things", () => {
    assert.equal(humanize("single_fact"), "Single fact");
    assert.equal(languageName("roman_ur"), "Roman Urdu");
    assert.equal(languageName("fr"), "Fr");
    assert.equal(languageName(null), "–");
    assert.equal(categoryName("false_refusal"), "False refusal");
    assert.equal(categoryName("something_new"), "Something new");
  });
});

describe("bestIndices", () => {
  it("picks the max for higher-is-better and the min for lower-is-better", () => {
    assert.deepEqual([...bestIndices([0.5, 0.9, 0.7], "higher")], [1]);
    assert.deepEqual([...bestIndices([0.5, 0.9, 0.7], "lower")], [0]);
  });
  it("keeps ties", () => {
    assert.deepEqual([...bestIndices([0.9, 0.5, 0.9], "higher")].sort(), [0, 2]);
  });
  it("ignores nulls and never marks a null", () => {
    assert.deepEqual([...bestIndices([null, 0.2, 0.4, undefined], "lower")], [1]);
  });
  it("marks nothing when there is nothing to compare", () => {
    assert.equal(bestIndices([null, null], "higher").size, 0);
    assert.equal(bestIndices([0.4], "higher").size, 0);
    assert.equal(bestIndices([0.4, 0.4, null], "higher").size, 0);
    assert.equal(bestIndices([], "lower").size, 0);
  });
  it("treats zero as a real value", () => {
    assert.deepEqual([...bestIndices([0, 0.2], "lower")], [0]);
  });
});

describe("bestPerColumn", () => {
  it("respects the direction of each column", () => {
    const rows = [
      { overall: { "hit@5": 0.9, false_refusal_rate: 0.18, latency_p50_ms: 11300 } },
      { overall: { "hit@5": 0.93, false_refusal_rate: 0.04, latency_p50_ms: 5800 } },
      { overall: { "hit@5": null, false_refusal_rate: null, latency_p50_ms: 1600 } },
    ];
    const best = bestPerColumn(rows);
    assert.deepEqual([...best["hit@5"]], [1]);
    assert.deepEqual([...best["false_refusal_rate"]], [1]);
    assert.deepEqual([...best["latency_p50_ms"]], [2]);
    assert.equal(best["mrr@10"].size, 0);
  });
});

describe("run helpers", () => {
  const run = (name: string, headline: boolean): EvalRunSummary => ({
    name,
    started_at: null,
    split: null,
    judge: true,
    judge_model: null,
    evaluated: 1,
    total: 1,
    configs: [],
    headline,
  });
  it("opens the headline run, else the first", () => {
    assert.equal(pickRun([run("a", false), run("b", true)])?.name, "b");
    assert.equal(pickRun([run("a", false), run("b", false)])?.name, "a");
    assert.equal(pickRun([]), null);
  });
  it("finds the baseline, else the first config", () => {
    assert.equal(baselineName({ x: cfg({}), y: cfg({}, { baseline: true }) }), "y");
    assert.equal(baselineName({ x: cfg({}), y: cfg({}) }), "x");
    assert.equal(baselineName({}), null);
  });
});

describe("failure and bar helpers", () => {
  it("drops ok and sorts by count", () => {
    const rows = failureRows({ ok: 14, incorrect: 6, false_refusal: 5, citation: 3, ranking: 0 });
    assert.deepEqual(
      rows.map((r) => [r.key, r.count]),
      [
        ["incorrect", 6],
        ["false_refusal", 5],
        ["citation", 3],
      ],
    );
    assert.equal(rows[1].label, "False refusal");
    assert.deepEqual(failureTotals({ ok: 14, incorrect: 6, partial: 3 }), { ok: 14, failed: 9, total: 23 });
  });
  it("scales bars against the largest value", () => {
    assert.equal(barWidth(10, 20), 50);
    assert.equal(barWidth(0, 20), 0);
    assert.equal(barWidth(5, 0), 0);
    assert.equal(barWidth(1, 1000), 2);
  });
});

describe("summarizeRun", () => {
  const d = detail({
    base: cfg({ n: 33, "mrr@10": 0.7, refusal_f1: 0.67, false_refusal_rate: 0.18, judge_correctness_mean: 0.96, latency_p50_ms: 11300 }, { baseline: true }),
    dense: cfg({ n: 33, "mrr@10": 0.73, refusal_f1: 0.91, false_refusal_rate: 0.04, judge_correctness_mean: 0.89, latency_p50_ms: 5800 }),
    cb: cfg({ n: 28, "mrr@10": null, refusal_f1: null, false_refusal_rate: null, judge_correctness_mean: 0.29, latency_p50_ms: 1600 }, { kind: "closed_book" }),
  });
  const text = summarizeRun(d).join("\n");
  it("names the winner of each group from the numbers", () => {
    assert.match(text, /Retrieval: dense ranks the right passage best \(MRR@10 0\.730, against 0\.700 for the baseline base\)/);
    assert.match(text, /Answer quality: base scores highest with the judge \(0\.96 out of 2\)/);
    assert.match(text, /Refusals: dense/);
    assert.match(text, /False refusals: dense .* \(4\.0%\)/);
    assert.match(text, /Speed: cb is fastest at the median \(1\.6 s\)/);
  });
  it("flags disagreement and the closed-book gap", () => {
    assert.match(text, /The groups disagree/);
    assert.match(text, /Without retrieval \(cb\) the judge scores 0\.29 against 0\.96 for base, a gap of 0\.67 points/);
  });
  it("states the sample size", () => {
    assert.match(text, /33 questions .* about 3\.0 points/);
  });
  it("says retrieval adds nothing when the closed-book run is not behind", () => {
    const flat = detail({
      base: cfg({ n: 10, judge_correctness_mean: 0.5 }, { baseline: true }),
      cb: cfg({ n: 10, judge_correctness_mean: 0.8 }, { kind: "closed_book" }),
    });
    assert.match(summarizeRun(flat).join("\n"), /retrieval adds nothing/);
  });
  it("is empty without configs and quiet for a single config", () => {
    assert.deepEqual(summarizeRun(detail({})), []);
    const one = summarizeRun(detail({ only: cfg({ n: 5, "mrr@10": 0.5 }, { baseline: true }) }));
    assert.ok(one.every((s) => !s.startsWith("Retrieval:")));
  });
});
