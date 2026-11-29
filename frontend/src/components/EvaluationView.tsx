"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { api } from "@/lib/client";
import { LEGEND, baselineName, countRows, humanize, languageName, pickRun, summarizeRun } from "@/lib/evals";
import { ApiError } from "@/lib/problem";
import type { EvalRunDetail, EvalRunSummary } from "@/lib/types";

import { FailureAnalysis } from "./evaluation/Failures";
import { BarList, CopyLine, PageSkeleton, Section } from "./evaluation/parts";
import { BreakdownTable, ComparisonTable } from "./evaluation/Tables";
import { Badge, Button, ProblemAlert, cx } from "./ui";

const DATE = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function fmtDate(iso: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : `${DATE.format(d)} UTC`;
}

function toApiError(err: unknown): ApiError | null {
  return err instanceof ApiError ? err : null;
}

function Fact({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0 border-t border-border pt-3">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums [overflow-wrap:anywhere]">{children}</dd>
      {hint && <p className="mt-0.5 text-sm text-muted">{hint}</p>}
    </div>
  );
}

function runLabel(r: EvalRunSummary): string {
  return `${r.name}${r.headline ? " (headline)" : ""}`;
}

export function EvaluationView() {
  const [runs, setRuns] = useState<EvalRunSummary[] | null>(null);
  const [runsError, setRunsError] = useState<{ error: ApiError | null } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<EvalRunDetail | null>(null);
  const [detailError, setDetailError] = useState<{ error: ApiError | null } | null>(null);
  const [config, setConfig] = useState<string | null>(null);
  const cache = useRef(new Map<string, EvalRunDetail>());
  const pickerId = useId();

  const loadRuns = useCallback(() => {
    setRunsError(null);
    setRuns(null);
    api
      .evalRuns()
      .then((list) => {
        setRuns(list.items);
        setSelected((cur) => cur ?? pickRun(list.items)?.name ?? null);
      })
      .catch((err) => setRunsError({ error: toApiError(err) }));
  }, []);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  const loadDetail = useCallback((name: string) => {
    const hit = cache.current.get(name);
    if (hit) {
      setDetail(hit);
      setDetailError(null);
      setConfig((cur) => (cur && cur in hit.configs ? cur : baselineName(hit.configs)));
      return () => {};
    }
    let alive = true;
    setDetail(null);
    setDetailError(null);
    api
      .evalRun(name)
      .then((d) => {
        if (!alive) return;
        cache.current.set(name, d);
        setDetail(d);
        setConfig((cur) => (cur && cur in d.configs ? cur : baselineName(d.configs)));
      })
      .catch((err) => {
        if (alive) setDetailError({ error: toApiError(err) });
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    return loadDetail(selected);
  }, [selected, loadDetail]);

  const run = runs?.find((r) => r.name === selected) ?? null;
  const picker = runs && runs.length > 0 && (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label htmlFor={pickerId} className="text-muted">
        Run
      </label>
      <select
        id={pickerId}
        value={selected ?? ""}
        onChange={(e) => setSelected(e.target.value)}
        className="min-h-11 max-w-full rounded-lg border border-control bg-surface px-3 text-fg"
      >
        {runs.map((r) => (
          <option key={r.name} value={r.name}>
            {runLabel(r)}
          </option>
        ))}
      </select>
      {run?.headline && (
        <Badge tone="accent" title="The newest judged run on the test split: the one EVAL.md cites">
          Headline run
        </Badge>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1200px] space-y-8 px-4 py-6">
      <header className="space-y-3">
        <h1 className="text-2xl font-bold">Evaluation</h1>
        <p className="max-w-[68ch] text-muted">
          How well the service finds, answers, cites and refuses, measured on a fixed set of questions in English, Urdu and Roman Urdu. These
          are saved results; nothing is run when you open this page.
        </p>
        {picker}
      </header>

      {runsError && (
        <div className="space-y-3">
          {runsError.error ? (
            <ProblemAlert error={runsError.error} />
          ) : (
            <p role="alert" className="border-s-[3px] border-bad bg-bad/10 px-3 py-2">
              Could not load the evaluation results.
            </p>
          )}
          <Button onClick={loadRuns}>Retry</Button>
        </div>
      )}

      {!runsError && runs === null && <PageSkeleton />}

      {runs && runs.length === 0 && (
        <div className="border-t border-border pt-4">
          <p className="text-lg font-bold">No evaluation runs found.</p>
          <p className="mt-1 max-w-[68ch] text-muted">
            Run <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-sm text-fg">python -m evals.run</code> with the service up to
            produce one. Results are saved under the results folder (<code className="font-mono text-sm">EVAL_RESULTS_DIR</code>) and show up here
            on reload. See EVAL.md for the full steps.
          </p>
          <Button className="mt-3" onClick={loadRuns}>
            Reload
          </Button>
        </div>
      )}

      {runs && runs.length > 0 && detailError && (
        <div className="space-y-3">
          {detailError.error ? (
            <ProblemAlert error={detailError.error} />
          ) : (
            <p role="alert" className="border-s-[3px] border-bad bg-bad/10 px-3 py-2">
              Could not load this run.
            </p>
          )}
          <Button onClick={() => selected && loadDetail(selected)}>Retry</Button>
        </div>
      )}

      {runs && runs.length > 0 && !detail && !detailError && <PageSkeleton />}

      {detail && config && <RunBody detail={detail} config={config} onConfig={setConfig} />}
    </div>
  );
}

function RunBody({ detail, config, onConfig }: { detail: EvalRunDetail; config: string; onConfig: (name: string) => void }) {
  const { run } = detail;
  const names = Object.keys(detail.configs);
  const selected = detail.configs[config];
  const insights = summarizeRun(detail);
  const tabsId = useId();

  return (
    <div className="space-y-8">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-5">
        <Fact label="Run date">{fmtDate(run.started_at)}</Fact>
        <Fact label="Split" hint={run.include_drafts ? "Includes draft questions" : "Approved questions only"}>
          {run.split ?? "–"}
        </Fact>
        <Fact label="Questions evaluated">
          {run.golden.evaluated} of {run.golden.total}
        </Fact>
        <Fact label="Judge" hint={run.judge ? (run.judge_prompt_version ?? undefined) : "Judge scores were not computed"}>
          {run.judge ? (run.judge_model ?? "On") : "Off"}
        </Fact>
        <Fact label={run.generation_models.length > 1 ? "Generation models" : "Generation model"}>
          {run.generation_models.length > 0 ? run.generation_models.join(", ") : "–"}
        </Fact>
      </dl>

      {run.command && <CopyLine label="Reproduce this run" text={run.command} />}

      <Section id="golden-h" title="Golden set" intro={`${run.golden.evaluated} of the ${run.golden.total} reference questions were evaluated in this run.`}>
        <div className="grid gap-8 md:grid-cols-2">
          <div>
            <h3 className="mb-2 font-medium">By question type</h3>
            <BarList rows={countRows(run.golden.by_type, humanize)} label="Questions by type" empty="No type breakdown in this run." />
          </div>
          <div>
            <h3 className="mb-2 font-medium">By language</h3>
            <BarList rows={countRows(run.golden.by_language, languageName)} label="Questions by language" empty="No language breakdown in this run." />
          </div>
        </div>
      </Section>

      <Section
        id="compare-h"
        title="Configuration comparison"
        intro="Every configuration answered the same questions. The best value in each column is highlighted."
      >
        <ComparisonTable configs={detail.configs} />
      </Section>

      {insights.length > 0 && (
        <Section id="says-h" title="What the numbers say" intro="Written from this run's numbers, not from a fixed text.">
          <ul className="max-w-[72ch] space-y-2 border-s-[3px] border-accent ps-4">
            {insights.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
      )}

      <section aria-label="Configuration detail" className="space-y-8">
        <div className="border-t border-border pt-4">
          <p id={`${tabsId}-label`} className="mb-1 text-muted">
            Details for configuration
          </p>
          <div role="tablist" aria-labelledby={`${tabsId}-label`} className="flex gap-5 overflow-x-auto overflow-y-hidden border-b border-border">
            {names.map((n) => (
              <button
                key={n}
                role="tab"
                type="button"
                aria-selected={config === n}
                onClick={() => onConfig(n)}
                className={cx(
                  "min-h-11 shrink-0 whitespace-nowrap border-b-[3px] py-1 font-mono",
                  config === n ? "border-accent font-bold text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {n}
              </button>
            ))}
          </div>
          {selected.meta.description && <p className="mt-2 max-w-[68ch] text-muted">{selected.meta.description}</p>}
        </div>

        <Section id="lang-h" title="By language">
          <BreakdownTable title="Results by language" headerLabel="Language" groups={selected.by_language} rowLabel={languageName} />
        </Section>
        <Section id="type-h" title="By question type">
          <BreakdownTable title="Results by question type" headerLabel="Question type" groups={selected.by_type} rowLabel={humanize} />
        </Section>

        <Section id="fail-h" title="Failure analysis" intro={`Where ${config} went wrong, and why.`}>
          <FailureAnalysis key={`${run.name}/${config}`} run={run.name} config={config} result={selected} />
        </Section>
      </section>

      <Section id="legend-h" title="How to read the metrics">
        <dl className="grid gap-x-8 gap-y-2 md:grid-cols-2">
          {LEGEND.map((l) => (
            <div key={l.term} className="max-w-[62ch]">
              <dt className="inline font-semibold">{l.term}: </dt>
              <dd className="inline text-muted">{l.meaning}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  );
}
