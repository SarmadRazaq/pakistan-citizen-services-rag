"use client";

// Renders an answer. Markdown becomes React elements through the safe parser in lib/markdown.ts
// (nothing is ever injected as HTML), and `[S1]` markers become citation pills that open a popover
// when a verified citation exists. A draft has no citations yet, so its markers stay plain text.
import { Fragment, useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { isAmountCell } from "@/lib/amount";
import { parseMarkdown, type Block, type Inline } from "@/lib/markdown";
import { isArabicScript, splitMarkers } from "@/lib/text";
import type { Citation } from "@/lib/types";

import { cx } from "../ui";
import { CitationPopover } from "./CitationPopover";

function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => (n.t === "text" || n.t === "code" ? n.text : n.t === "br" ? " " : inlineText(n.children)))
    .join("");
}

function blockLang(nodes: Inline[]): string | undefined {
  return isArabicScript(inlineText(nodes)) ? "ur" : undefined;
}

type OpenCite = { key: string; marker: string; anchor: HTMLElement };

export function Markdown({
  text,
  citations,
  onShowChunk,
  caret = false,
  className,
}: {
  text: string;
  /** Verified citations; omit for an unchecked draft. */
  citations?: Citation[];
  onShowChunk?: (chunkId: string) => void;
  /** Show a blinking caret after the last character (a streaming draft). */
  caret?: boolean;
  className?: string;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const byMarker = useMemo(() => new Map((citations ?? []).map((c) => [c.marker, c])), [citations]);
  const [open, setOpen] = useState<OpenCite | null>(null);
  const chips = useRef(new Map<string, HTMLButtonElement>());

  const openKey = open?.key ?? null;
  const close = useCallback(() => {
    setOpen(null);
    if (openKey) chips.current.get(openKey)?.focus(); // hand focus back to the pill that opened it
  }, [openKey]);

  const renderText = (value: string, key: string): ReactNode =>
    splitMarkers(value).map((seg, i) => {
      const k = `${key}.${i}`;
      if (seg.kind === "text") return <Fragment key={k}>{seg.text}</Fragment>;
      if (!citations) {
        return (
          <span key={k} className="text-muted" dir="ltr">
            [{seg.marker}]
          </span>
        );
      }
      const c = byMarker.get(seg.marker);
      if (!c) {
        return (
          <span
            key={k}
            title="No verified citation for this marker"
            className="mx-0.5 inline-block rounded-md border border-dashed border-bad px-1 align-baseline text-[0.75em] font-medium text-bad"
            style={{ lineHeight: 1.4 }}
          >
            {seg.marker}?
          </span>
        );
      }
      const isOpen = open?.key === k;
      return (
        <button
          key={k}
          ref={(el) => {
            if (el) chips.current.set(k, el);
            else chips.current.delete(k);
          }}
          type="button"
          dir="ltr"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={`Source ${seg.marker}: ${c.file_name}${c.page != null ? `, page ${c.page}` : ""}`}
          onClick={(e) => setOpen(isOpen ? null : { key: k, marker: seg.marker, anchor: e.currentTarget })}
          className={cx(
            "relative mx-0.5 inline-flex min-w-[1.5em] items-center justify-center rounded-full border px-1.5 align-baseline text-[0.78em] font-semibold tabular-nums before:absolute before:-inset-x-1 before:-inset-y-2.5 before:content-['']",
            isOpen
              ? "border-accent bg-accent text-accent-fg"
              : "border-accent/25 bg-accent-tint text-accent hover:border-accent/60",
          )}
          style={{ lineHeight: 1.5 }}
        >
          {seg.marker.replace(/^S/, "")}
        </button>
      );
    });

  const renderInline = (nodes: Inline[], key: string): ReactNode =>
    nodes.map((n, i) => {
      const k = `${key}.${i}`;
      switch (n.t) {
        case "text":
          return <Fragment key={k}>{renderText(n.text, k)}</Fragment>;
        case "b":
          return <strong key={k}>{renderInline(n.children, k)}</strong>;
        case "i":
          return <em key={k}>{renderInline(n.children, k)}</em>;
        case "code":
          return <code key={k}>{n.text}</code>;
        case "br":
          return <br key={k} />;
        case "a":
          return (
            <a key={k} href={n.href} target="_blank" rel="noopener noreferrer">
              {renderInline(n.children, k)}
            </a>
          );
      }
    });

  const renderBlock = (b: Block, key: string, last: boolean): ReactNode => {
    const tail = caret && last ? "caret" : undefined;
    switch (b.t) {
      case "p":
        return (
          <p key={key} dir="auto" lang={blockLang(b.inline)} className={cx("break-words", tail)}>
            {renderInline(b.inline, key)}
          </p>
        );
      case "h": {
        const Tag = (`h${b.level}` as "h2" | "h3" | "h4");
        return (
          <Tag key={key} dir="auto" lang={blockLang(b.inline)} className={tail}>
            {renderInline(b.inline, key)}
          </Tag>
        );
      }
      case "list": {
        const Tag = b.ordered ? "ol" : "ul";
        return (
          <Tag key={key} start={b.ordered && b.start !== 1 ? b.start : undefined} dir="auto">
            {b.items.map((it, i) => (
              <li key={i} dir="auto" lang={blockLang(it.inline)} className={cx("break-words", last && i === b.items.length - 1 && !it.sub ? tail : undefined)}>
                {renderInline(it.inline, `${key}.${i}`)}
                {it.sub && renderBlock(it.sub, `${key}.${i}s`, last && i === b.items.length - 1)}
              </li>
            ))}
          </Tag>
        );
      }
      case "quote":
        return (
          <blockquote key={key} dir="auto">
            {b.blocks.map((x, i) => renderBlock(x, `${key}.${i}`, last && i === b.blocks.length - 1))}
          </blockquote>
        );
      case "code":
        return (
          <pre key={key} dir="ltr" tabIndex={0} aria-label="Code">
            <code>{b.text}</code>
          </pre>
        );
      case "hr":
        return <hr key={key} />;
      case "table":
        return (
          <div key={key} className="not-prose max-w-full overflow-x-auto" tabIndex={0} role="group" aria-label="Table">
            <table dir="auto">
              <thead>
                <tr>
                  {b.head.map((h, i) => (
                    <th key={i} style={b.align[i] ? { textAlign: b.align[i]! } : undefined} lang={blockLang(h)}>
                      {renderInline(h, `${key}.h${i}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} style={b.align[c] ? { textAlign: b.align[c]! } : undefined} lang={blockLang(cell)} className={isAmountCell(inlineText(cell)) ? "amount" : undefined}>
                        {renderInline(cell, `${key}.${r}.${c}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  };

  const openCitation = open ? byMarker.get(open.marker) : undefined;
  return (
    <div className={cx("prose-chat", className)}>
      {blocks.map((b, i) => renderBlock(b, `b${i}`, i === blocks.length - 1))}
      {caret && blocks.length === 0 && <p className="caret" />}
      {open && openCitation && onShowChunk && (
        <CitationPopover citation={openCitation} anchor={open.anchor} onClose={close} onShowChunk={onShowChunk} />
      )}
    </div>
  );
}
