"use client";

// Failure analysis for one configuration: category bars and an expandable list of the failed questions.
import { useEffect, useMemo, useState } from "react";

import { api } from "@/lib/client";
import { categoryName, failureRows, failureTotals, fmtLatency, fmtJudge, humanize, languageName } from "@/lib/evals";
import { ApiError } from "@/lib/problem";
import { isArabicScript } from "@/lib/text";
import type { EvalConfigResult, EvalFailedItem, EvalQuestionRow } from "@/lib/types";

import { ChevronDownIcon } from "../Icons";
import { Badge, Button, cx } from "../ui";
import { BarList, Skeleton } from "./parts";

const PAGE = 10;

type Loaded = { key: string; status: "loading" | "ready" | "error"; rows: Map<string, EvalQuestionRow>; error?: ApiError };

/** Rows of one config, fetched when it is shown. `retry()` asks again after an error. */
function useQuestionRows(run: string, config: string): { loaded: Loaded; retry: () => void } {
  const key = `${run}\u0000${config}`;
  const [loaded, setLoaded] = useState<Loaded>({ key, status: "loading", rows: new Map() });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoaded({ key, status: "loading", rows: new Map() });
    api
      .evalQuestions(run, config)
      .then((list) => {
        if (alive) setLoaded({ key, status: "ready", rows: new Map(list.items.map((r) => [r.id, r])) });
      })
      .catch((err) => {
        if (alive) setLoaded({ key, status: "error", rows: new Map(), error: err instanceof ApiError ? err : undefined });
      });
    return () => {
      alive = false;
    };
  }, [key, run, config, attempt]);

  return { loaded, retry: () => setAttempt((a) => a + 1) };
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function FailedRow({
  item,
  row,
  loading,
  open,
  onToggle,
}: {
  item: EvalFailedItem;
  row: EvalQuestionRow | undefined;
  loading: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const panelId = `fail-${item.id}`;
  const question = row?.question ?? null;
  const urdu = question ? isArabicScript(question) : item.language === "ur";
  const answerUrdu = row?.answer ? isArabicScript(row.answer) : false;
  return (
    <li className="border-t border-border">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-h-11 w-full items-start gap-3 rounded-none px-1 py-2.5 text-start hover:bg-surface-2"
        >
          <ChevronDownIcon size={18} className={cx("mt-1 shrink-0 text-muted transition-transform", open && "rotate-180")} />
          <span className="min-w-0 flex-1">
            {question ? (
              <span dir="auto" lang={urdu ? "ur" : undefined} className={cx("block", !open && "line-clamp-2")}>
                {question}
              </span>
            ) : loading ? (
              <Skeleton className="h-5 w-3/4" />
            ) : (
              <span className="font-mono text-sm text-muted">{item.id}</span>
            )}
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge tone="bad">{categoryName(item.category)}</Badge>
              <Badge>{languageName(item.language)}</Badge>
              <Badge>{item.type ? humanize(item.type) : "–"}</Badge>
            </span>
          </span>
        </button>
      </h3>
      {open && (
        <div id={panelId} className="anim-fade space-y-3 pb-4 ps-8 pe-1">
          {item.detail && (
            <div>
              <p className="text-sm text-muted">What went wrong</p>
              <p className="max-w-[68ch]">{item.detail}</p>
            </div>
          )}
          {row?.answer ? (
            <div>
              <p className="text-sm text-muted">System answer (excerpt)</p>
              <p dir="auto" lang={answerUrdu ? "ur" : undefined} className="max-w-[68ch] whitespace-pre-line rounded-lg border border-border bg-surface-2 px-3 py-2">
                {row.answer}
              </p>
            </div>
          ) : row?.refused ? (
            <p className="text-muted">The service refused to answer this question.</p>
          ) : null}
          {row?.judge_rationale && row.judge_rationale !== item.detail && (
            <div>
              <p className="text-sm text-muted">Judge rationale</p>
              <p className="max-w-[68ch]">{row.judge_rationale}</p>
            </div>
          )}
          {row && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
              <Fact label="Judge score">{row.judge_correctness == null ? "–" : `${fmtJudge(row.judge_correctness)} of 2`}</Fact>
              <Fact label="Refused">{row.refused == null ? "–" : row.refused ? "Yes" : "No"}</Fact>
              <Fact label="Citations valid">{row.citation_valid == null ? "–" : row.citation_valid ? "Yes" : "No"}</Fact>
              <Fact label="Response time">{fmtLatency(row.latency_ms)}</Fact>
            </dl>
          )}
          <p className="font-mono text-sm text-muted">{item.id}</p>
        </div>
      )}
    </li>
  );
}

export function FailureAnalysis({ run, config, result }: { run: string; config: string; result: EvalConfigResult }) {
  const { loaded, retry } = useQuestionRows(run, config);
  const [category, setCategory] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);

  const bars = failureRows(result.failures);
  const totals = failureTotals(result.failures);
  const items = result.failed_items;
  const categories = useMemo(() => [...new Set(items.map((i) => i.category))].sort(), [items]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.category, (m.get(i.category) ?? 0) + 1);
    return m;
  }, [items]);
  const filtered = category ? items.filter((i) => i.category === category) : items;
  const visible = filtered.slice(0, shown);
  const loading = loaded.status === "loading";

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="space-y-5">
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-2 font-medium">Problems by category</h3>
          <BarList rows={bars} label="Failed questions by category" empty="No failed questions for this configuration." />
          {totals.total > 0 && (
            <p className="mt-3 text-muted">
              {totals.ok} of {totals.total} answers were fully correct; {totals.failed} had a problem.
            </p>
          )}
        </div>
        <div className="max-w-[48ch] text-muted">
          <p>
            <strong className="font-medium text-fg">False refusal:</strong> the service declined a question the documents can answer.
          </p>
          <p className="mt-1.5">
            <strong className="font-medium text-fg">Retrieval miss / Ranking:</strong> the right passage was not found, or was found too low.
          </p>
          <p className="mt-1.5">
            <strong className="font-medium text-fg">Citation:</strong> the answer cites a passage that is not a relevant one.
          </p>
          <p className="mt-1.5">
            <strong className="font-medium text-fg">Incorrect / Partial:</strong> the judge found the answer wrong or incomplete.
          </p>
        </div>
      </div>

      {items.length > 0 && (
        <div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter failed questions by category">
            <Button
              size="sm"
              variant={category === null ? "primary" : "secondary"}
              aria-pressed={category === null}
              onClick={() => {
                setCategory(null);
                setShown(PAGE);
              }}
              className="!min-h-11"
            >
              All ({items.length})
            </Button>
            {categories.map((c) => (
              <Button
                key={c}
                size="sm"
                variant={category === c ? "primary" : "secondary"}
                aria-pressed={category === c}
                onClick={() => {
                  setCategory(c);
                  setShown(PAGE);
                }}
                className="!min-h-11"
              >
                {categoryName(c)} ({counts.get(c)})
              </Button>
            ))}
          </div>

          {loaded.status === "error" && (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 border-s-[3px] border-warn bg-warn/10 px-3 py-2">
              <p>
                The question text could not be loaded{loaded.error?.detail ? ` (${loaded.error.detail})` : ""}. The reasons are still shown.
              </p>
              <Button size="sm" onClick={retry}>
                Retry
              </Button>
            </div>
          )}

          <ul aria-label="Failed questions" aria-busy={loading} className="mt-3 border-b border-border">
            {visible.map((item) => (
              <FailedRow
                key={item.id}
                item={item}
                row={loaded.rows.get(item.id)}
                loading={loading}
                open={open.has(item.id)}
                onToggle={() => toggle(item.id)}
              />
            ))}
          </ul>
          {filtered.length > shown && (
            <Button variant="ghost" className="mt-2" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, filtered.length - shown)} more ({filtered.length - shown} left)
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
