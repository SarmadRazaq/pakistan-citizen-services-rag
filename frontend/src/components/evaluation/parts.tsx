"use client";

// Small building blocks of the Evaluation page: count bars, the copyable command, section headings
// and the loading skeleton.
import { useEffect, useRef, useState, type ReactNode } from "react";

import { barWidth, type CountRow } from "@/lib/evals";

import { CheckIcon, CopyIcon } from "../Icons";
import { Button, cx } from "../ui";

export function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-border pt-4">
      <h2 id={id} className="text-lg font-bold">
        {title}
      </h2>
      {intro && <p className="mt-1 max-w-[68ch] text-muted">{intro}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Horizontal bars: the number is always printed, the bar is only a shape. */
export function BarList({ rows, label, empty }: { rows: CountRow[]; label: string; empty?: string }) {
  if (rows.length === 0) return <p className="text-muted">{empty ?? "Nothing to show."}</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(7rem,38%)_1fr_2.5rem] items-center gap-3">
          <span className="min-w-0 truncate" title={r.label}>
            {r.label}
          </span>
          <span aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-surface-2">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${barWidth(r.count, max)}%` }} />
          </span>
          <span className="text-end font-medium tabular-nums">{r.count}</span>
        </li>
      ))}
    </ul>
  );
}

/** A monospace command on one scrollable line with a copy button. */
export function CopyLine({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard blocked: the text can still be selected by hand
    }
  };

  return (
    <div>
      <p className="text-muted">{label}</p>
      <div className="mt-1 flex items-stretch gap-2">
        <code
          tabIndex={0}
          aria-label={label}
          className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-sm"
        >
          {text}
        </code>
        <Button size="sm" onClick={() => void copy()} className="shrink-0 self-start !min-h-11">
          {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <span role="status" className="sr-only">
          {copied ? "Command copied" : ""}
        </span>
      </div>
    </div>
  );
}

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div aria-hidden="true" className={cx("skeleton", className)} style={style} />;
}

export function PageSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading evaluation results</span>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="space-y-2 border-t border-border pt-3">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-6 w-28" />
          </div>
        ))}
      </div>
      <Skeleton className="h-11 w-full" />
      <div className="grid gap-6 md:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="space-y-3">
            {[90, 70, 55, 40].map((w, j) => (
              <Skeleton key={j} className="h-4" style={{ width: `${w}%`, animationDelay: `${j * 90}ms` }} />
            ))}
          </div>
        ))}
      </div>
      <div className="space-y-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-10 w-full" style={{ animationDelay: `${i * 80}ms` }} />
        ))}
      </div>
    </div>
  );
}
