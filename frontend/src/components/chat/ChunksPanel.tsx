"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { JURISDICTION_LABEL, LANGUAGE_LABEL, formatDate } from "@/lib/labels";
import { highlightQuotes } from "@/lib/text";
import type { AskResponse, RetrievedChunk } from "@/lib/types";

import { CloseIcon } from "../Icons";
import { Badge, ScopeBadge, cx } from "../ui";
import { IconButton } from "./IconButton";

type Filter = "all" | "used" | "cited";

function ScoreBar({ value, threshold }: { value: number; threshold: number }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const tick = Math.max(0, Math.min(1, threshold)) * 100;
  const pass = value >= threshold;
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-sm text-muted">Similarity</span>
      <div aria-hidden="true" className="relative h-1.5 flex-1 bg-surface-2">
        <div className={cx("h-1.5", pass ? "bg-muted" : "bg-control/50")} style={{ width: `${pct}%` }} />
        <div
          className="absolute -top-1 h-3.5 w-0.5 bg-fg"
          style={{ insetInlineStart: `${tick}%` }}
          title={`threshold ${threshold}`}
        />
      </div>
      <span className="w-12 shrink-0 text-end text-sm tabular-nums text-muted">{value.toFixed(3)}</span>
      <span className="sr-only">{pass ? "at or above" : "below"} the threshold</span>
    </div>
  );
}

function ChunkRow({
  chunk,
  threshold,
  quotes,
  expanded,
  onToggle,
  highlighted,
  cardRef,
}: {
  chunk: RetrievedChunk;
  threshold: number;
  quotes: string[];
  expanded: boolean;
  onToggle: () => void;
  highlighted: boolean;
  cardRef: (el: HTMLLIElement | null) => void;
}) {
  const textId = useId();
  const parts = useMemo(() => highlightQuotes(chunk.text, quotes), [chunk.text, quotes]);
  const urdu = chunk.language === "ur";
  const meta = [
    chunk.agency,
    chunk.jurisdiction ? JURISDICTION_LABEL[chunk.jurisdiction] : null,
    chunk.effective_date ? formatDate(chunk.effective_date) : null,
    chunk.page != null ? `page ${chunk.page}` : "no page number",
  ].filter(Boolean);

  return (
    <li
      ref={cardRef}
      tabIndex={-1}
      className={cx(
        "border-t border-border py-4 first:border-t-0",
        highlighted && "border-s-[3px] border-s-accent ps-3",
        !chunk.used_in_context && !chunk.cited && "text-muted",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-muted">{chunk.rank}.</span>
        <ScopeBadge scope={chunk.scope} />
        {chunk.cited && <Badge tone="accent">cited</Badge>}
        {!chunk.cited && chunk.used_in_context && <Badge tone="info">used for the answer</Badge>}
        {chunk.is_table && <Badge>table</Badge>}
        {chunk.is_ocr && <Badge>scanned text</Badge>}
        {chunk.injection_flag && (
          <Badge tone="bad" title="This passage contains text that looks like instructions; it is treated as data only">
            looks like instructions
          </Badge>
        )}
      </div>
      <p className="mt-1 break-all font-medium text-fg">{chunk.file_name}</p>
      <p className="text-sm text-muted">
        {meta.join(", ")},{" "}
        <span lang={urdu ? "ur" : undefined} className="ui-ur">
          {chunk.language ? LANGUAGE_LABEL[chunk.language] : "language unknown"}
        </span>
      </p>

      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={textId}
        className="mt-2 min-h-9 text-accent underline underline-offset-4"
      >
        {expanded ? "Hide text" : quotes.length ? "Show the quoted passage" : "Show the text"}
      </button>
      {expanded && (
        <p
          id={textId}
          dir="auto"
          lang={urdu ? "ur" : undefined}
          className={cx(
            "mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words border-s-[3px] border-accent bg-accent-tint px-3 py-2 text-fg",
          )}
        >
          {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
        </p>
      )}
      {expanded && quotes.length > 0 && !parts.some((p) => p.hit) && (
        <p className="mt-1 text-sm text-muted">
          Quoted in the answer (approximate match): <q dir="auto">{quotes.join(" … ")}</q>
        </p>
      )}

      <div className="mt-2 flex flex-col gap-0.5 text-sm text-muted">
        <ScoreBar value={chunk.similarity} threshold={threshold} />
        <p>
          Rerank <span className="tabular-nums">{chunk.rerank_score != null ? chunk.rerank_score.toFixed(3) : "n/a"}</span>
          , sparse <span className="tabular-nums">{chunk.sparse_score?.toFixed(3) ?? "n/a"}</span>, RRF{" "}
          <span className="tabular-nums">{chunk.rrf_score?.toFixed(4) ?? "n/a"}</span>, passage{" "}
          <span className="tabular-nums">{chunk.chunk_index}</span>
        </p>
      </div>
    </li>
  );
}

export function ChunksPanel({
  response,
  focus,
  onClose,
}: {
  onClose?: () => void;
  response: AskResponse | null;
  /** Set by "See in sources"; `nonce` lets the same chunk be focused twice. */
  focus: { chunkId: string; nonce: number } | null;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [highlight, setHighlight] = useState<string | null>(null);
  const cards = useRef(new Map<string, HTMLLIElement>());
  const headingId = useId();

  const retrieval = response?.retrieval;
  const chunks = useMemo(() => retrieval?.chunks ?? [], [retrieval]);
  const quotesByChunk = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of response?.citations ?? []) m.set(c.chunk_id, [...(m.get(c.chunk_id) ?? []), c.quote]);
    return m;
  }, [response]);

  // New answer: reset the view.
  useEffect(() => {
    setFilter(response?.citations?.length ? "cited" : "all");
    setExpanded(new Set());
    setHighlight(null);
  }, [response?.request_id]);

  useEffect(() => {
    if (!focus) return;
    setFilter("all");
    setExpanded((s) => new Set(s).add(focus.chunkId));
    setHighlight(focus.chunkId);
    const t = setTimeout(() => {
      const el = cards.current.get(focus.chunkId);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus({ preventScroll: true });
    }, 30);
    return () => clearTimeout(t);
  }, [focus]);

  if (!response || !retrieval) {
    return (
      <section aria-labelledby={headingId} className="border-t border-border pt-3 text-muted">
        <h2 id={headingId} className="text-lg font-medium text-fg">
          Sources
        </h2>
        <p className="mt-1">Ask a question to see the official documents behind its answer.</p>
      </section>
    );
  }

  const cited = chunks.filter((c) => c.cited).length;
  const usedCount = chunks.filter((c) => c.used_in_context).length;
  const visible = chunks.filter((c) => (filter === "used" ? c.used_in_context : filter === "cited" ? c.cited : true));

  return (
    <section aria-labelledby={headingId} className="flex flex-col">
      <div className="border-b border-border pb-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id={headingId} className="text-lg font-semibold">
            Sources
          </h2>
          {onClose && (
            <IconButton label="Close sources" onClick={onClose} className="-me-2">
              <CloseIcon size={18} />
            </IconButton>
          )}
        </div>
        <p className="mt-0.5" aria-live="polite">
          {retrieval.candidates_fetched} found, {retrieval.chunks_used} used for the answer,{" "}
          <span className="font-medium text-accent">{cited} cited</span>.
        </p>
        <p className="text-sm text-muted">Minimum similarity: {retrieval.threshold.toFixed(2)}</p>
        <div role="radiogroup" aria-label="Filter sources" className="mt-2 flex gap-1">
          {(["all", "used", "cited"] as Filter[]).map((f) => (
            <label
              key={f}
              className={cx(
                "flex min-h-9 cursor-pointer items-center rounded-lg border px-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--focus)]",
                filter === f ? "border-fg font-medium text-fg" : "border-border text-muted hover:bg-surface-2",
              )}
            >
              <input
                type="radio"
                name="chunk-filter"
                className="sr-only"
                checked={filter === f}
                onChange={() => setFilter(f)}
              />
              {f === "all" ? `All (${chunks.length})` : f === "used" ? `Used (${usedCount})` : `Cited (${cited})`}
            </label>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="py-3 text-muted">
          {chunks.length === 0 ? "No documents were found for this question." : "No sources match this filter."}
        </p>
      ) : (
        <ol className="flex flex-col" aria-label="Sources by rank">
          {visible.map((c) => (
            <ChunkRow
              key={c.chunk_id}
              chunk={c}
              threshold={retrieval.threshold}
              quotes={quotesByChunk.get(c.chunk_id) ?? []}
              expanded={expanded.has(c.chunk_id)}
              highlighted={highlight === c.chunk_id}
              onToggle={() =>
                setExpanded((s) => {
                  const n = new Set(s);
                  if (n.has(c.chunk_id)) n.delete(c.chunk_id);
                  else n.add(c.chunk_id);
                  return n;
                })
              }
              cardRef={(el) => {
                if (el) cards.current.set(c.chunk_id, el);
                else cards.current.delete(c.chunk_id);
              }}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
