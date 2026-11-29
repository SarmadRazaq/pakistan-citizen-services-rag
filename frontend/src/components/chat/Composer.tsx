"use client";

import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";

import type { SelectedDoc } from "@/lib/askdoc";
import { api } from "@/lib/client";
import { MAX_QUESTION_CHARS } from "@/lib/config";
import { ANSWER_LANGUAGE_OPTIONS, JURISDICTION_LABEL, SCOPE_OPTIONS } from "@/lib/labels";
import { isArabicScript } from "@/lib/text";
import type { AnswerLanguage, DocumentOut, Jurisdiction, Scope } from "@/lib/types";

import { ArrowUpIcon, CheckIcon, CloseIcon, FileIcon, MicIcon, SlidersIcon, StopIcon } from "../Icons";
import { cx } from "../ui";
import { IconButton } from "./IconButton";
import { MAX_RECORDING_S, useVoiceInput } from "./useVoiceInput";

export type AskOptions = {
  answerLanguage: AnswerLanguage;
  scope: Scope;
  jurisdiction: Jurisdiction | "auto";
  /** The one Document every ask is limited to, or null for all Documents. */
  document: SelectedDoc | null;
};

export const DEFAULT_OPTIONS: AskOptions = { answerLanguage: "auto", scope: "all", jurisdiction: "auto", document: null };

export type ComposerHandle = {
  focus: () => void;
  /** Replace the text (a suggestion chip) and focus the box. */
  setText: (text: string) => void;
};

const SELECT = "min-h-11 rounded-lg border border-control bg-surface px-2 py-1 text-fg";

function clock(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function Meter({ level }: { level: number }) {
  // Transform-only bars: five columns that scale with the microphone level.
  const weights = [0.55, 0.85, 1, 0.8, 0.5];
  return (
    <span aria-hidden="true" className="flex h-6 items-center gap-1">
      {weights.map((w, i) => (
        <span
          key={i}
          className="h-6 w-1 origin-center rounded-full bg-accent transition-transform duration-100"
          style={{ transform: `scaleY(${Math.max(0.15, Math.min(1, level * w * 1.4))})` }}
        />
      ))}
    </span>
  );
}

function OptionsPopover({ options, onChange }: { options: AskOptions; onChange: (o: AskOptions) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const ids = { lang: useId(), scope: useId(), prov: useId(), doc: useId(), pop: useId() };
  const custom =
    options.answerLanguage !== "auto" || options.scope !== "all" || options.jurisdiction !== "auto" || options.document !== null;

  // The Document list is fetched the first time the popover opens (first page only).
  const [docs, setDocs] = useState<DocumentOut[] | null>(null);
  const docsRequested = useRef(false);
  useEffect(() => {
    if (!open || docsRequested.current) return;
    docsRequested.current = true;
    api
      .listDocuments({ scope: "all", limit: 100 })
      .then((page) => setDocs(page.items.filter((d) => d.status === "READY")))
      .catch(() => {
        docsRequested.current = false; // try again next time it opens
        setDocs([]);
      });
  }, [open]);
  const sel = options.document;
  const docList = docs ?? [];
  const docChoices = sel && !docList.some((d) => d.id === sel.id) ? [{ id: sel.id, file_name: sel.name }, ...docList] : docList;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        wrap.current?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={ids.pop}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "relative inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg",
          open && "bg-surface-2 text-fg",
        )}
      >
        <SlidersIcon size={18} />
        <span className="hidden sm:inline">Options</span>
        <span className="sr-only sm:hidden">Options</span>
        {custom && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />}
        {custom && <span className="sr-only">(changed)</span>}
      </button>
      {open && (
        <div
          id={ids.pop}
          role="group"
          aria-label="Question options"
          className="anim-pop absolute bottom-full start-0 z-30 mb-2 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-4 rounded-xl border border-border bg-surface p-4 shadow-pop"
        >
          <fieldset className="flex flex-col gap-1">
            <legend id={ids.lang} className="mb-1 text-sm text-muted">
              Answer in
            </legend>
            <div role="radiogroup" aria-labelledby={ids.lang} className="flex overflow-hidden rounded-lg border border-control">
              {ANSWER_LANGUAGE_OPTIONS.map((o) => {
                const checked = options.answerLanguage === o.value;
                return (
                  <label
                    key={o.value}
                    className={cx(
                      "flex min-h-11 flex-1 cursor-pointer items-center justify-center px-2 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-[var(--focus)]",
                      checked ? "bg-accent font-medium text-accent-fg" : "bg-surface text-fg hover:bg-surface-2",
                    )}
                  >
                    <input
                      type="radio"
                      name="answer-language"
                      value={o.value}
                      checked={checked}
                      onChange={() => onChange({ ...options, answerLanguage: o.value })}
                      className="sr-only"
                    />
                    <span lang={o.lang} className="ui-ur">
                      {o.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.doc} className="text-sm text-muted">
              Document
            </label>
            <select
              id={ids.doc}
              value={sel?.id ?? ""}
              onChange={(e) => {
                const d = docChoices.find((x) => x.id === e.target.value);
                onChange({ ...options, document: d ? { id: d.id, name: d.file_name } : null });
              }}
              className={SELECT}
            >
              <option value="">All documents</option>
              {docChoices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.file_name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.scope} className="text-sm text-muted">
              Search in
            </label>
            <select
              id={ids.scope}
              value={sel ? "all" : options.scope}
              disabled={sel !== null}
              onChange={(e) => onChange({ ...options, scope: e.target.value as Scope })}
              className={SELECT}
            >
              {SCOPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.prov} className="text-sm text-muted">
              Province
            </label>
            <select
              id={ids.prov}
              value={options.jurisdiction}
              onChange={(e) => onChange({ ...options, jurisdiction: e.target.value as AskOptions["jurisdiction"] })}
              className={SELECT}
            >
              <option value="auto">Auto-detect</option>
              {(Object.keys(JURISDICTION_LABEL) as Jurisdiction[]).map((j) => (
                <option key={j} value={j}>
                  {JURISDICTION_LABEL[j]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );
}

export function Composer({
  busy,
  onSend,
  onStop,
  options,
  onOptionsChange,
  ref,
}: {
  busy: boolean;
  onSend: (question: string) => void;
  onStop: () => void;
  options: AskOptions;
  onOptionsChange: (o: AskOptions) => void;
  ref?: Ref<ComposerHandle>;
}) {
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const ids = { q: useId(), count: useId(), err: useId() };
  const over = text.length > MAX_QUESTION_CHARS;
  const near = text.length > MAX_QUESTION_CHARS * 0.9;
  const blank = text.trim().length === 0;
  const urdu = isArabicScript(text);

  const focusAfterVoice = useRef(false);
  const voice = useVoiceInput({
    language: options.answerLanguage === "ur" ? "ur" : options.answerLanguage === "en" ? "en" : undefined,
    onText: (t) => {
      setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, "")} ${t}` : t));
      focusAfterVoice.current = true; // the box is not mounted while transcribing; focus it once it is back
    },
  });

  useEffect(() => {
    if (voice.phase === "idle" && focusAfterVoice.current) {
      focusAfterVoice.current = false;
      area.current?.focus();
    }
  }, [voice.phase]);

  // Esc while recording discards the recording (and does not also stop a stream).
  useEffect(() => {
    if (voice.phase !== "recording") return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        voice.cancel();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [voice.phase, voice.cancel]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    setText: (t) => {
      setText(t);
      requestAnimationFrame(() => area.current?.focus());
    },
  }));

  // Auto-grow up to 8 lines, then scroll inside the box.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 208)}px`;
    };
    fit();
    // Re-fit when the box width changes (wrapping changes) or the web fonts arrive.
    const ro = typeof ResizeObserver === "undefined" || !el.parentElement ? null : new ResizeObserver(fit);
    ro?.observe(el.parentElement!);
    void document.fonts?.ready.then(fit);
    return () => ro?.disconnect();
  }, [text, voice.phase]);

  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const online = () => setOffline(false);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  const submit = () => {
    if (busy || blank || over) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      // Nothing can be sent: keep the question in the box and say why.
      setOffline(true);
      return;
    }
    setOffline(false);
    onSend(text.trim());
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const recording = voice.phase === "recording";
  const transcribing = voice.phase === "transcribing";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="rounded-3xl border border-control bg-surface p-2 shadow-pop focus-within:border-accent"
    >
      {voice.error && (
        <div
          id={ids.err}
          role="alert"
          className="mx-1 mb-2 flex items-start justify-between gap-2 rounded-xl bg-bad/10 px-3 py-2 text-sm text-fg"
        >
          <span>{voice.error}</span>
          <button type="button" onClick={voice.clearError} aria-label="Dismiss message" className="-me-1 -mt-0.5 shrink-0 rounded-md p-1 text-muted hover:text-fg">
            <CloseIcon size={16} />
          </button>
        </div>
      )}

      {options.document && (
        <div className="mx-1 mb-2 flex">
          <span className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full bg-accent-tint ps-3 pe-1 text-sm text-fg">
            <FileIcon size={16} />
            <span className="min-w-0 [overflow-wrap:anywhere]" dir="auto">
              Asking about: <span className="font-bold">{options.document.name}</span>
            </span>
            <button
              type="button"
              onClick={() => onOptionsChange({ ...options, document: null })}
              aria-label={`Stop asking about ${options.document.name}`}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
            >
              <CloseIcon size={16} />
            </button>
          </span>
        </div>
      )}

      {offline && (
        <div role="alert" className="mx-1 mb-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-fg">
          You&apos;re offline. Connect to the internet and try again.
        </div>
      )}

      {recording ? (
        <div role="group" aria-label="Voice recording" className="flex min-h-[3.25rem] items-center gap-3 px-3 py-1">
          <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-bad" style={{ animation: "pulse-soft 1.2s ease-in-out infinite" }} />
          <span className="text-sm tabular-nums">
            <span className="sr-only">Recording, </span>
            {clock(voice.elapsed)} <span className="text-muted">of {clock(MAX_RECORDING_S)}</span>
          </span>
          <Meter level={voice.level} />
          <span className="ms-auto flex items-center gap-1">
            <IconButton label="Cancel recording" onClick={voice.cancel} className="h-11 w-11 [@media(hover:hover)]:h-11 [@media(hover:hover)]:w-11">
              <CloseIcon size={20} />
            </IconButton>
            <button
              type="button"
              onClick={voice.stop}
              aria-label="Finish recording and transcribe"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-fg hover:opacity-90"
            >
              <CheckIcon size={20} />
            </button>
          </span>
        </div>
      ) : (
        <>
          <label htmlFor={ids.q} className="sr-only">
            Your question
          </label>
          {transcribing ? (
            <div role="status" className="flex min-h-[3.25rem] items-center gap-3 px-3">
              <span className="shimmer text-sm">Transcribing your recording&hellip;</span>
            </div>
          ) : (
            <textarea
              ref={area}
              id={ids.q}
              dir="auto"
              lang={urdu ? "ur" : undefined}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder="Type your question in English, اردو or Roman Urdu"
              aria-describedby={`${ids.count}${voice.error ? ` ${ids.err}` : ""}`}
              aria-invalid={over || undefined}
              className="block max-h-52 min-h-[3.25rem] w-full resize-none bg-transparent px-3 py-3 text-base text-fg outline-none placeholder:text-muted"
            />
          )}
          <div className="flex items-center gap-1 px-1 pt-1">
            <OptionsPopover options={options} onChange={onOptionsChange} />
            <span className="ms-auto flex items-center gap-1">
              <span
                id={ids.count}
                className={cx("me-1 text-sm tabular-nums", over ? "font-medium text-bad" : "text-muted", !near && "sr-only")}
                aria-live={near ? "polite" : "off"}
              >
                {text.length.toLocaleString()} of {MAX_QUESTION_CHARS.toLocaleString()}
                {over && ". Too long, shorten it."}
              </span>
              <IconButton
                label="Dictate your question"
                disabled={transcribing || voice.phase === "starting"}
                onClick={() => void voice.start()}
                className="h-11 w-11 rounded-full [@media(hover:hover)]:h-11 [@media(hover:hover)]:w-11"
              >
                <MicIcon size={20} />
              </IconButton>
              {busy ? (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop generating"
                  title="Stop (Esc)"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-fg text-bg hover:opacity-90"
                >
                  <StopIcon size={20} />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={blank || over || transcribing}
                  aria-label="Send question"
                  title="Send (Enter)"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-fg hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted"
                >
                  <ArrowUpIcon size={20} />
                </button>
              )}
            </span>
          </div>
        </>
      )}
    </form>
  );
}
