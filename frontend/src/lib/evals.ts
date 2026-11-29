// Pure helpers for the Evaluation page: metric columns, formatting, best-per-column, the plain-language
// summary and the failure categories. No React, so `node --test` can run them.
import type { EvalConfigResult, EvalMetrics, EvalRunDetail, EvalRunSummary } from "./types";

export type Better = "higher" | "lower";
export type MetricFormat = "pct" | "score" | "judge" | "ms";

export type MetricColumn = {
  /** Key in the metrics dict. */
  key: string;
  label: string;
  /** Column group in the comparison table. */
  group: "Retrieval" | "Answers" | "Speed";
  format: MetricFormat;
  better: Better;
  /** One line for the legend and the tooltip. */
  help: string;
};

/** The comparison table, left to right. */
export const COMPARISON_COLUMNS: MetricColumn[] = [
  { key: "hit@1", label: "Hit@1", group: "Retrieval", format: "pct", better: "higher", help: "Share of questions whose top-ranked passage is a relevant one." },
  { key: "hit@5", label: "Hit@5", group: "Retrieval", format: "pct", better: "higher", help: "Share of questions with a relevant passage among the top 5." },
  { key: "mrr@10", label: "MRR@10", group: "Retrieval", format: "score", better: "higher", help: "Mean reciprocal rank: 1 / rank of the first relevant passage in the top 10, averaged." },
  { key: "ndcg@10", label: "nDCG@10", group: "Retrieval", format: "score", better: "higher", help: "Ranking quality in the top 10; the right document and page counts more than the right document alone." },
  { key: "refusal_f1", label: "Refusal F1", group: "Answers", format: "score", better: "higher", help: "How well the service refuses what it should refuse and answers what it should answer (1 is perfect)." },
  { key: "false_refusal_rate", label: "False refusal", group: "Answers", format: "pct", better: "lower", help: "Share of answerable questions the service refused. Lower is better." },
  { key: "citation_validity", label: "Citation validity", group: "Answers", format: "pct", better: "higher", help: "Share of answers whose citations all point at relevant passages." },
  { key: "language_match", label: "Language match", group: "Answers", format: "pct", better: "higher", help: "Share of answers written in the language the question asked for." },
  { key: "judge_correctness_mean", label: "Judge 0 to 2", group: "Answers", format: "judge", better: "higher", help: "Average score from the judge model: 0 wrong, 1 partly right, 2 right." },
  { key: "latency_p50_ms", label: "p50", group: "Speed", format: "ms", better: "lower", help: "Typical response time: half of the questions were faster." },
  { key: "latency_p95_ms", label: "p95", group: "Speed", format: "ms", better: "lower", help: "Slow response time: 95% of the questions were faster." },
];

/** Columns of the per-language and per-question-type tables. */
export const BREAKDOWN_COLUMNS: MetricColumn[] = COMPARISON_COLUMNS.filter((c) =>
  ["hit@5", "mrr@10", "refusal_f1", "citation_validity", "language_match", "judge_correctness_mean"].includes(c.key),
);

export type LegendEntry = { term: string; meaning: string };

/** One line per metric name, in the order a reader meets them. */
export const LEGEND: LegendEntry[] = [
  { term: "Hit@k", meaning: "A relevant passage appears in the top k results (k = 1, 5)." },
  { term: "MRR@10", meaning: "Mean reciprocal rank: 1 divided by the rank of the first relevant passage, averaged over questions." },
  { term: "nDCG@10", meaning: "Ranking quality in the top 10; the right document and page scores higher than the right document only." },
  { term: "Refusal F1", meaning: "Balance of refusing what has no answer in the documents and not refusing what does (1 is perfect)." },
  { term: "False refusal", meaning: "Answerable questions the service refused. Lower is better." },
  { term: "Citation validity", meaning: "Answers whose citations all point at relevant passages; an answer with no citation counts as invalid." },
  { term: "Language match", meaning: "The answer is in the language that was asked for (English, Urdu or Roman Urdu)." },
  { term: "Judge 0 to 2", meaning: "A judge model grades each answer against the reference: 0 wrong, 1 partly right, 2 right." },
  { term: "p50 / p95", meaning: "Response time that 50% / 95% of the questions beat." },
];

const DASH = "–";

export function fmtPct(v: number | null | undefined): string {
  return v == null || Number.isNaN(v) ? DASH : `${(v * 100).toFixed(1)}%`;
}
export function fmtScore(v: number | null | undefined): string {
  return v == null || Number.isNaN(v) ? DASH : v.toFixed(3);
}
export function fmtJudge(v: number | null | undefined): string {
  return v == null || Number.isNaN(v) ? DASH : v.toFixed(2);
}
export function fmtLatency(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return DASH;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

export function fmtMetric(format: MetricFormat, v: number | null | undefined): string {
  switch (format) {
    case "pct":
      return fmtPct(v);
    case "score":
      return fmtScore(v);
    case "judge":
      return fmtJudge(v);
    case "ms":
      return fmtLatency(v);
  }
}

export function metricValue(metrics: EvalMetrics | undefined, key: string): number | null {
  const v = metrics?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Indexes of the best value in a column (ties all count). Nulls never win. When every number in the
 * column is the same there is no best to point at, so the result is empty.
 */
export function bestIndices(values: Array<number | null | undefined>, better: Better): Set<number> {
  const present: Array<[number, number]> = [];
  values.forEach((v, i) => {
    if (typeof v === "number" && Number.isFinite(v)) present.push([i, v]);
  });
  if (present.length < 2) return new Set();
  const target = better === "higher" ? Math.max(...present.map(([, v]) => v)) : Math.min(...present.map(([, v]) => v));
  const worst = better === "higher" ? Math.min(...present.map(([, v]) => v)) : Math.max(...present.map(([, v]) => v));
  if (target === worst) return new Set();
  return new Set(present.filter(([, v]) => v === target).map(([i]) => i));
}

/** Best row indexes per metric key for a list of configs. */
export function bestPerColumn(
  rows: Array<{ overall: EvalMetrics }>,
  columns: MetricColumn[] = COMPARISON_COLUMNS,
): Record<string, Set<number>> {
  const out: Record<string, Set<number>> = {};
  for (const col of columns) {
    out[col.key] = bestIndices(
      rows.map((r) => metricValue(r.overall, col.key)),
      col.better,
    );
  }
  return out;
}

/** Name of the baseline config, else the first one. */
export function baselineName(configs: Record<string, EvalConfigResult>): string | null {
  const names = Object.keys(configs);
  return names.find((n) => configs[n].meta.baseline) ?? names[0] ?? null;
}

/** The run to open first: the headline one, else the first (the list is newest first). */
export function pickRun(runs: EvalRunSummary[]): EvalRunSummary | null {
  return runs.find((r) => r.headline) ?? runs[0] ?? null;
}

const LANGUAGE_NAMES: Record<string, string> = { en: "English", ur: "Urdu", roman_ur: "Roman Urdu" };
export function languageName(code: string | null | undefined): string {
  if (!code) return DASH;
  return LANGUAGE_NAMES[code] ?? humanize(code);
}

/** `single_fact` -> `Single fact`. */
export function humanize(id: string): string {
  const s = id.replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

const CATEGORY_NAMES: Record<string, string> = {
  ok: "Correct",
  false_refusal: "False refusal",
  retrieval_miss: "Retrieval miss",
  ranking: "Ranking",
  citation: "Citation",
  incorrect: "Incorrect",
  partial: "Partial",
};
export function categoryName(category: string): string {
  return CATEGORY_NAMES[category] ?? humanize(category);
}

export type CountRow = { key: string; label: string; count: number };

/** Sorted (largest first) rows for a count bar chart; zero rows are dropped. */
export function countRows(counts: Record<string, number>, label: (key: string) => string): CountRow[] {
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => ({ key, label: label(key), count }));
}

/** Failure categories except "ok", largest first. */
export function failureRows(failures: Record<string, number>): CountRow[] {
  const { ok: _ok, ...rest } = failures;
  return countRows(rest, categoryName);
}

/** Width of a bar as a percentage of the largest value (0 when there is nothing to show). */
export function barWidth(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.min(100, Math.max(2, (value / max) * 100));
}

// ---------------------------------------------------------------- "What the numbers say"

type Entry = { name: string; overall: EvalMetrics; retrieval: boolean };

function entries(detail: EvalRunDetail): Entry[] {
  return Object.entries(detail.configs).map(([name, c]) => ({ name, overall: c.overall, retrieval: c.meta.kind !== "closed_book" }));
}

/** Names of the config(s) with the best value of `col`, or null when there is no clear best. */
function winners(list: Entry[], col: MetricColumn): { names: string[]; value: number } | null {
  const idx = bestIndices(
    list.map((e) => metricValue(e.overall, col.key)),
    col.better,
  );
  if (idx.size === 0) return null;
  const first = [...idx][0];
  return { names: [...idx].map((i) => list[i].name), value: metricValue(list[first].overall, col.key) as number };
}

function col(key: string): MetricColumn {
  const c = COMPARISON_COLUMNS.find((x) => x.key === key);
  if (!c) throw new Error(`unknown metric column ${key}`);
  return c;
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * A few plain sentences about a run, computed from the numbers only (no claim is written in advance).
 * Returns [] when there is nothing to compare.
 */
export function summarizeRun(detail: EvalRunDetail): string[] {
  const list = entries(detail);
  if (list.length === 0) return [];
  const out: string[] = [];
  const base = baselineName(detail.configs);
  const baseEntry = list.find((e) => e.name === base);
  const retrievers = list.filter((e) => e.retrieval);

  const mrr = col("mrr@10");
  const mrrWin = retrievers.length > 1 ? winners(retrievers, mrr) : null;
  if (mrrWin) {
    const baseVal = baseEntry ? metricValue(baseEntry.overall, mrr.key) : null;
    const suffix =
      baseEntry && !mrrWin.names.includes(baseEntry.name) && baseVal != null
        ? `, against ${fmtScore(baseVal)} for the baseline ${baseEntry.name}`
        : "";
    out.push(`Retrieval: ${joinNames(mrrWin.names)} ranks the right passage best (MRR@10 ${fmtScore(mrrWin.value)}${suffix}).`);
  } else if (retrievers.length > 1) {
    out.push("Retrieval: the retrieval configurations rank passages the same way on MRR@10.");
  }

  const judgeCol = col("judge_correctness_mean");
  const judgeWin = winners(list, judgeCol);
  if (judgeWin) {
    out.push(`Answer quality: ${joinNames(judgeWin.names)} scores highest with the judge (${fmtJudge(judgeWin.value)} out of 2).`);
  }
  const refusalWin = winners(retrievers, col("refusal_f1"));
  if (refusalWin) {
    out.push(`Refusals: ${joinNames(refusalWin.names)} has the best refusal F1 (${fmtScore(refusalWin.value)}).`);
  }
  const falseWin = winners(retrievers, col("false_refusal_rate"));
  if (falseWin) {
    out.push(`False refusals: ${joinNames(falseWin.names)} refuses answerable questions least often (${fmtPct(falseWin.value)}).`);
  }
  const speedWin = winners(list, col("latency_p50_ms"));
  if (speedWin) {
    out.push(`Speed: ${joinNames(speedWin.names)} is fastest at the median (${fmtLatency(speedWin.value)}).`);
  }

  // Do the winners agree? Say so when retrieval and answer quality point at different configs.
  if (mrrWin && judgeWin && !mrrWin.names.some((n) => judgeWin.names.includes(n))) {
    out.push(
      `The groups disagree: the best ranking (${joinNames(mrrWin.names)}) is not the best-judged answer (${joinNames(judgeWin.names)}), so one column alone does not pick a configuration.`,
    );
  }

  // The closed-book gap: what the sources add over the model's memory.
  const closed = list.find((e) => !e.retrieval);
  if (closed) {
    const cJudge = metricValue(closed.overall, judgeCol.key);
    const bJudge = baseEntry && baseEntry.retrieval ? metricValue(baseEntry.overall, judgeCol.key) : null;
    if (cJudge != null && bJudge != null && baseEntry) {
      const gap = bJudge - cJudge;
      out.push(
        gap > 0
          ? `Without retrieval (${closed.name}) the judge scores ${fmtJudge(cJudge)} against ${fmtJudge(bJudge)} for ${baseEntry.name}, a gap of ${fmtJudge(gap)} points: the documents supply the answers, not the model's memory.`
          : `Without retrieval (${closed.name}) the judge scores ${fmtJudge(cJudge)} against ${fmtJudge(bJudge)} for ${baseEntry.name}, so retrieval adds nothing on this run.`,
      );
    }
  }

  const n = metricValue(baseEntry?.overall, "n") ?? detail.run.golden.evaluated;
  if (n > 0) {
    out.push(`Sample size: ${n} questions per configuration, so one question moves a rate by about ${(100 / n).toFixed(1)} points. Small gaps are within noise.`);
  }
  return out;
}

/** Counts for the caption of the failure chart: ok, everything else, and the total. */
export function failureTotals(failures: Record<string, number>): { ok: number; failed: number; total: number } {
  const ok = failures.ok ?? 0;
  const failed = Object.entries(failures).reduce((s, [k, n]) => (k === "ok" ? s : s + n), 0);
  return { ok, failed, total: ok + failed };
}
