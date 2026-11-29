"use client";

import { useEffect, useState } from "react";

import { api, type MetricsWindow } from "@/lib/client";
import { fmtMs, fmtNum, fmtPct, fmtUsd } from "@/lib/metrics";
import { ApiError } from "@/lib/problem";
import type { MetricsSummary } from "@/lib/types";

import { Badge, ProblemAlert, Spinner, cx } from "./ui";

const WINDOWS: { id: MetricsWindow; label: string }[] = [
  { id: "1h", label: "Last hour" },
  { id: "24h", label: "Last 24 hours" },
  { id: "7d", label: "Last 7 days" },
];

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="border-t border-border pt-3">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-0.5 text-2xl font-bold tabular-nums">{value}</dd>
      {hint && <p className="mt-0.5 text-sm text-muted">{hint}</p>}
    </div>
  );
}

export function MetricsView() {
  const [window, setWindow] = useState<MetricsWindow>("24h");
  const [data, setData] = useState<MetricsSummary | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .metrics(window)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err : null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [window]);

  const mix = data?.provider_mix ? Object.entries(data.provider_mix).sort((a, b) => b[1] - a[1]) : null;

  return (
    <div className="mx-auto max-w-[1200px] space-y-6 px-4 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Metrics</h1>
        {data && <Badge tone={data.scope === "global" ? "info" : "neutral"}>{data.scope === "global" ? "All users" : "My requests"}</Badge>}
        <div role="tablist" aria-label="Time window" className="flex w-full gap-5 border-b border-border">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              role="tab"
              type="button"
              aria-selected={window === w.id}
              onClick={() => setWindow(w.id)}
              className={cx(
                "-mb-px min-h-11 border-b-[3px] py-1",
                window === w.id ? "border-accent font-bold text-fg" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {error && <ProblemAlert error={error} />}
      {loading && !data && <Spinner label="Loading metrics" />}

      {data && (
        <div aria-busy={loading} className={cx("space-y-5", loading && "opacity-60")}>
          {data.requests === 0 ? (
            <p className="text-muted">There are no requests in this period yet.</p>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3">
            <Tile label="Requests" value={fmtNum(data.requests)} />
            <Tile label="Typical response time (p50)" value={fmtMs(data.p50_latency_ms)} hint="Half of requests are faster" />
            <Tile label="Slow response time (p95)" value={fmtMs(data.p95_latency_ms)} hint="The slowest 5% take at least this long" />
            <Tile label="Requests that failed" value={fmtPct(data.error_rate)} hint="Server errors (5xx)" />
            <Tile label="Answered by the backup model" value={fmtPct(data.fallback_rate)} hint="The local model answered instead" />
            <Tile label="Average tokens in" value={fmtNum(data.avg_input_tokens)} hint="Per question, all model calls" />
            <Tile label="Average tokens out" value={fmtNum(data.avg_output_tokens)} hint="Per question, all model calls" />
            <Tile label="Cost per question" value={fmtUsd(data.cost_per_question_usd)} hint="What was billed (the free tier costs $0)" />
            <Tile label="List price per question" value={fmtUsd(data.list_price_per_question_usd)} hint="What it would cost at full price" />
          </dl>

          {mix && (
            <section aria-labelledby="mix-h" className="border-t border-border pt-3">
              <h2 id="mix-h" className="text-lg font-bold">
                Provider mix
              </h2>
              {mix.length === 0 ? (
                <p className="mt-2 text-muted">No model calls in this period.</p>
              ) : (
                <table className="mt-2 w-full">
                  <thead>
                    <tr className="text-start text-sm text-muted">
                      <th className="py-1 text-start font-normal">Model</th>
                      <th className="py-1 text-end font-normal">Requests</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mix.map(([model, n]) => (
                      <tr key={model} className="border-t border-border">
                        <td className="py-1.5 [overflow-wrap:anywhere]">{model}</td>
                        <td className="py-1.5 text-end tabular-nums">{fmtNum(n)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
