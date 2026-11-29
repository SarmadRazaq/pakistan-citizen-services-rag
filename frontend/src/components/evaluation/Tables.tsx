"use client";

// The configuration comparison table and the per-language / per-question-type tables.
import {
  BREAKDOWN_COLUMNS,
  COMPARISON_COLUMNS,
  bestPerColumn,
  fmtMetric,
  humanize,
  languageName,
  metricValue,
  type MetricColumn,
} from "@/lib/evals";
import type { EvalConfigResult, EvalMetrics } from "@/lib/types";

import { Badge, cx } from "../ui";

const GROUPS = ["Retrieval", "Answers", "Speed"] as const;

function ConfigBadges({ config }: { config: EvalConfigResult }) {
  const { meta } = config;
  return (
    <>
      {meta.baseline && (
        <Badge tone="accent" title="The service defaults: every other configuration changes one thing">
          Baseline
        </Badge>
      )}
      {meta.kind === "closed_book" && (
        <Badge title="The model answers from memory, with no documents">No retrieval</Badge>
      )}
      {meta.override_honoured === "no" && (
        <Badge tone="warn" title="The service ignored the override, so this row measured the defaults">
          Override not applied
        </Badge>
      )}
    </>
  );
}

/** One row per configuration, columns grouped Retrieval / Answers / Speed, best value per column marked. */
export function ComparisonTable({ configs }: { configs: Record<string, EvalConfigResult> }) {
  const names = Object.keys(configs);
  const rows = names.map((n) => configs[n]);
  const best = bestPerColumn(rows, COMPARISON_COLUMNS);
  const groupSpan = (g: string) => COMPARISON_COLUMNS.filter((c) => c.group === g).length;
  const firstOfGroup = new Set(GROUPS.map((g) => COMPARISON_COLUMNS.find((c) => c.group === g)?.key));

  return (
    <div className="relative overflow-x-auto border-y border-border" tabIndex={0} role="region" aria-label="Configuration comparison table, scrolls sideways on narrow screens">
      <table className="w-full min-w-[980px] border-collapse text-start tabular-nums">
        <caption className="sr-only">
          Each row is one configuration. The best value in each column is in bold and marked best. For false refusal and
          response time a lower value is better.
        </caption>
        <thead>
          <tr className="text-muted">
            <td className="sticky start-0 z-10 bg-bg" />
            {GROUPS.map((g) => (
              <th
                key={g}
                colSpan={groupSpan(g)}
                scope="colgroup"
                className="border-s border-border px-3 pb-1 pt-2 text-start text-sm font-medium uppercase tracking-wide"
              >
                {g}
              </th>
            ))}
          </tr>
          <tr className="border-b border-border">
            <th scope="col" className="sticky start-0 z-10 w-[10.5rem] min-w-[10.5rem] bg-bg px-3 py-2 text-start font-medium md:w-auto md:min-w-[19rem]">
              Configuration
            </th>
            {COMPARISON_COLUMNS.map((c) => (
              <th
                key={c.key}
                scope="col"
                title={c.help}
                className={cx("px-3 py-2 text-end align-bottom font-medium", firstOfGroup.has(c.key) && "border-s border-border")}
              >
                <span className="whitespace-nowrap">{c.label}</span>
                {c.better === "lower" && <span className="block text-sm font-normal text-muted">lower is better</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {names.map((name, r) => (
            <tr key={name} className="border-t border-border align-top">
              <th scope="row" className="sticky start-0 z-10 w-[10.5rem] min-w-[10.5rem] bg-bg px-3 py-2.5 text-start font-normal md:w-auto md:min-w-[19rem]">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span title={configs[name].meta.description ?? undefined} className="font-mono font-medium [overflow-wrap:anywhere]">{name}</span>
                  <ConfigBadges config={configs[name]} />
                </span>
                {configs[name].meta.description && (
                  <span className="mt-0.5 hidden max-w-[46ch] text-sm text-muted md:block">{configs[name].meta.description}</span>
                )}
                <span className="mt-0.5 block text-sm text-muted">
                  {metricValue(configs[name].overall, "n") ?? "–"} questions
                  {configs[name].meta.model ? ` · ${configs[name].meta.model}` : ""}
                </span>
              </th>
              {COMPARISON_COLUMNS.map((c) => (
                <MetricCell
                  key={c.key}
                  column={c}
                  value={metricValue(configs[name].overall, c.key)}
                  best={best[c.key].has(r)}
                  groupStart={firstOfGroup.has(c.key)}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MetricCell({ column, value, best, groupStart }: { column: MetricColumn; value: number | null; best: boolean; groupStart?: boolean }) {
  return (
    <td
      className={cx(
        "px-3 py-2.5 text-end",
        groupStart && "border-s border-border",
        best && "bg-accent-tint font-bold text-accent",
        value == null && "text-muted",
      )}
    >
      {fmtMetric(column.format, value)}
      {best && <span className="sr-only"> (best in column)</span>}
    </td>
  );
}

/** Rows of one breakdown (a language or a question type) for one config. */
export function BreakdownTable({
  title,
  groups,
  rowLabel,
  headerLabel,
}: {
  title: string;
  groups: Record<string, EvalMetrics>;
  rowLabel: (key: string) => string;
  headerLabel: string;
}) {
  const keys = Object.keys(groups);
  if (keys.length === 0) return <p className="text-muted">No {title.toLowerCase()} for this configuration.</p>;
  return (
    <div className="relative overflow-x-auto border-y border-border" tabIndex={0} role="region" aria-label={`${title}, scrolls sideways on narrow screens`}>
      <table className="w-full min-w-[640px] border-collapse tabular-nums">
        <caption className="sr-only">{title}. A dash means the metric does not apply to that group.</caption>
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="px-3 py-2 text-start font-medium">
              {headerLabel}
            </th>
            <th scope="col" className="px-3 py-2 text-end font-medium">
              Questions
            </th>
            {BREAKDOWN_COLUMNS.map((c) => (
              <th key={c.key} scope="col" title={c.help} className="whitespace-nowrap px-3 py-2 text-end font-medium">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k} className="border-t border-border">
              <th scope="row" className="px-3 py-2 text-start font-normal [overflow-wrap:anywhere]">
                {rowLabel(k)}
              </th>
              <td className="px-3 py-2 text-end">{metricValue(groups[k], "n") ?? "–"}</td>
              {BREAKDOWN_COLUMNS.map((c) => {
                const v = metricValue(groups[k], c.key);
                return (
                  <td key={c.key} className={cx("px-3 py-2 text-end", v == null && "text-muted")}>
                    {fmtMetric(c.format, v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const byLanguageLabel = languageName;
export const byTypeLabel = humanize;
