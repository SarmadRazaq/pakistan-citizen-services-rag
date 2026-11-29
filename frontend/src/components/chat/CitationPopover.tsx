"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { JURISDICTION_LABEL, formatDate } from "@/lib/labels";
import { isArabicScript } from "@/lib/text";
import type { Citation } from "@/lib/types";

import { Button, ScopeBadge } from "../ui";

const WIDTH = 360;

/**
 * Non-modal popover anchored to a citation chip. Escape or a click outside closes it and the
 * parent returns focus to the chip.
 */
export function CitationPopover({
  citation,
  anchor,
  onClose,
  onShowChunk,
}: {
  citation: Citation;
  anchor: HTMLElement;
  onClose: () => void;
  onShowChunk: (chunkId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight ?? 260;
      const w = Math.min(WIDTH, window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
      const below = r.bottom + 8;
      const top = below + h > window.innerHeight - 8 && r.top - h - 8 > 8 ? r.top - h - 8 : below;
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [anchor, onClose]);

  const urduQuote = isArabicScript(citation.quote);
  const meta = [
    citation.agency,
    citation.jurisdiction ? JURISDICTION_LABEL[citation.jurisdiction] : null,
    citation.effective_date ? formatDate(citation.effective_date) : null,
  ].filter(Boolean);
  const where = [citation.page != null ? `page ${citation.page}` : null, citation.section].filter(Boolean);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Source ${citation.marker}: ${citation.file_name}`}
      tabIndex={-1}
      dir="ltr"
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: Math.min(WIDTH, typeof window === "undefined" ? WIDTH : window.innerWidth - 16) }}
      className="anim-pop fixed z-50 rounded-xl border border-border bg-surface p-3 text-fg shadow-pop"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="font-medium">
          <span className="me-2 rounded-sm bg-accent-tint px-1 text-sm text-accent">{citation.marker}</span>
          <span className="break-all">{citation.file_name}</span>
        </p>
        <button type="button" onClick={onClose} aria-label="Close source" className="min-h-11 shrink-0 px-1 text-muted underline underline-offset-4 hover:text-fg">
          Close
        </button>
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
        <ScopeBadge scope={citation.scope} />
        <span>{[...meta, ...where].join(", ") || "No further details"}</span>
      </p>
      <blockquote
        dir="auto"
        lang={urduQuote ? "ur" : undefined}
        className="mt-2 border-s-[3px] border-accent bg-accent-tint px-3 py-1.5 text-fg"
      >
        <mark>{citation.quote}</mark>
      </blockquote>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          onClick={() => {
            onShowChunk(citation.chunk_id);
            onClose();
          }}
        >
          See in sources
        </Button>
        {citation.source_url && (
          <a
            href={citation.source_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-4"
          >
            Open the official source<span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </div>
    </div>
  );
}
