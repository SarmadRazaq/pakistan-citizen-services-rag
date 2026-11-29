"use client";

import { useState } from "react";

import { LANGUAGE_LABEL, REFUSAL_LABEL, STAGE_LABEL } from "@/lib/labels";
import { isGuardrailBlock } from "@/lib/problem";
import { stripMarkers } from "@/lib/text";

import { BookIcon, CheckIcon, CopyIcon, InfoIcon, RefreshIcon, ThumbDownIcon, ThumbUpIcon, VolumeIcon, StopIcon } from "../Icons";
import { Badge, Button, ProblemAlert, cx } from "../ui";
import { IconButton } from "./IconButton";
import { Markdown } from "./Markdown";
import { NoticeStrip } from "./NoticeStrip";
import type { SpeechState } from "./useSpeech";
import type { Turn } from "./useChat";

function Blocked({ title, detail, requestId }: { title: string; detail: string; requestId?: string | null }) {
  return (
    <div role="alert" className="border-s-[3px] border-bad ps-4">
      <p className="font-medium text-bad">We could not process this question</p>
      <p className="mt-1 max-w-[68ch] text-fg">
        <span className="font-medium">{title}.</span> {detail}
      </p>
      <p className="mt-1 text-muted">Ask again as a plain question about a citizen service.</p>
      {requestId && <p className="mt-1 text-sm text-muted">Request ID: {requestId}</p>}
    </div>
  );
}

export function StageLine({ stage }: { stage: Turn["stage"] }) {
  return <span className="shimmer text-sm">{stage ? STAGE_LABEL[stage] : STAGE_LABEL.understanding}&hellip;</span>;
}

export type AssistantActions = {
  speech: SpeechState;
  sourcesOpen: boolean;
  onSpeak: (id: string, text: string) => void;
  onShowChunk: (chunkId: string) => void;
  onToggleSources: () => void;
  onOpenDebug: () => void;
  onRegenerate: () => void;
  onFeedback: (rating: "up" | "down") => void;
};

export function AssistantMessage({
  turn,
  isLast,
  busy,
  actions,
}: {
  turn: Turn;
  isLast: boolean;
  /** Something is streaming (this turn or another): regenerate is not offered. */
  busy: boolean;
  actions: AssistantActions;
}) {
  const [copied, setCopied] = useState(false);
  const { response: r, draft } = turn;

  // ---- still writing, or stopped before the final answer
  if (turn.status === "streaming" || turn.status === "stopped") {
    const stopped = turn.status === "stopped";
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {draft && (
            <Badge tone="warn" title="This text has not been checked against the official sources yet">
              {stopped ? "Stopped, not checked" : "Checking sources…"}
            </Badge>
          )}
          {turn.pending ? <span className="shimmer text-sm">Still answering&hellip;</span> : !stopped && <StageLine stage={turn.stage} />}
          {stopped && !draft && <span className="text-muted">{turn.question ? "No answer was saved for this question." : "Stopped."}</span>}
        </div>
        {draft && (
          <div className="border-s-2 border-dashed border-control ps-4">
            <Markdown text={draft} caret={!stopped} />
          </div>
        )}
        {stopped && isLast && !busy && (
          <div>
            <Button size="sm" onClick={actions.onRegenerate}>
              <RefreshIcon size={16} /> Try again
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (turn.status === "error" && turn.error) {
    return (
      <div className="flex flex-col gap-3">
        {draft && <Markdown text={draft} className="text-muted" />}
        {isGuardrailBlock(turn.error) ? (
          <Blocked title={turn.error.title} detail={turn.error.detail} requestId={turn.error.requestId} />
        ) : (
          <ProblemAlert error={turn.error} />
        )}
        {isLast && !busy && (
          <div>
            <Button size="sm" onClick={actions.onRegenerate}>
              <RefreshIcon size={16} /> Try again
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (!r) return null;

  if (r.guardrails?.input === "blocked") {
    return <Blocked title="Input blocked" detail={r.answer || "This question was not processed."} requestId={r.request_id} />;
  }

  const notices = r.notices ?? [];
  const emergency = notices.filter((n) => n.code === "emergency");
  const rest = notices.filter((n) => n.code !== "emergency");
  const answerLang = r.language.answer;
  const rtl = answerLang === "ur";
  const outputRefused = r.guardrails?.output === "refused";
  const noAnswer = !r.answerable || outputRefused;
  const citations = r.citations ?? [];
  const unanswered = r.unanswered_parts ?? [];
  // Sources chip: the cited ones when there are any, else everything that was retrieved.
  const chunkCount = citations.length > 0 ? new Set(citations.map((c) => c.chunk_id)).size : (r.retrieval.chunks?.length ?? 0);
  const messageKey = r.message_id ?? r.request_id;
  const speaking = actions.speech?.id === messageKey ? actions.speech.phase : null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(stripMarkers(r.answer));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard blocked: nothing to do
    }
  };

  return (
    <article dir={rtl ? "rtl" : "ltr"} aria-label="Answer" tabIndex={-1} className="group/msg flex flex-col gap-4 outline-none">
      {emergency.length > 0 && <NoticeStrip notices={emergency} label="Emergency notice" />}

      {r.degraded && (
        <p role="status" className="max-w-[68ch] rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-fg" dir="ltr">
          <span className="font-medium text-warn">This answer came from a backup model.</span> The main model was
          unavailable, so {r.provider.model ?? r.provider.endpoint} answered. It may be less accurate, so check the
          sources.
        </p>
      )}

      {turn.withdrawn && (
        <details className="max-w-[68ch] rounded-lg border border-border px-3 py-2" dir="ltr">
          <summary className="cursor-pointer select-none text-muted">
            <span className="font-medium text-warn">Draft withdrawn:</span> it couldn&apos;t be verified against the sources
          </summary>
          <div className="mt-2 line-through decoration-muted/70">
            <Markdown text={turn.withdrawn} className="text-muted" />
          </div>
        </details>
      )}

      {noAnswer ? (
        <div>
          <p className="font-medium text-warn" dir="ltr">
            {r.refusal_reason ? REFUSAL_LABEL[r.refusal_reason] : outputRefused ? REFUSAL_LABEL.guardrail_output : "No answer"}
          </p>
          <p dir="auto" lang={rtl ? "ur" : undefined} className="mt-1 max-w-[68ch] text-fg">
            {r.answer || "The official documents available to this helpdesk do not contain an answer to this question."}
          </p>
          {unanswered.length > 0 && (
            <>
              <p className="mt-3 font-medium" dir="ltr">
                Not covered by the sources
              </p>
              <ul className="list-disc ps-5 text-fg">
                {unanswered.map((u) => (
                  <li key={u} dir="auto">
                    {u}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <>
          <Markdown text={r.answer} citations={citations} onShowChunk={actions.onShowChunk} />
          {unanswered.length > 0 && (
            <div className="max-w-[68ch] rounded-lg border border-warn/40 bg-warn/10 px-3 py-2" dir="ltr">
              <p className="font-medium text-warn">Not covered by the sources</p>
              <ul className="list-disc ps-5 text-fg">
                {unanswered.map((u) => (
                  <li key={u} dir="auto">
                    {u}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <NoticeStrip notices={rest} label="Notices about this answer" />

      <div className="flex flex-col gap-1" dir="ltr">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>
            Answered in{" "}
            <span lang={answerLang === "ur" ? "ur" : undefined} className="ui-ur">
              {LANGUAGE_LABEL[answerLang]}
            </span>
          </span>
          {citations.length > 0 && <span>{citations.length === 1 ? "1 source cited" : `${citations.length} sources cited`}</span>}
          {r.guardrails?.output === "repaired" && <Badge tone="warn" wrap title="Some sentences were removed or rewritten because the sources did not support them.">Checked and corrected</Badge>}
          <span className="hidden sm:inline">
            {r.provider.endpoint === "none" ? "No model used" : `Model ${r.provider.model ?? r.provider.endpoint}`}
            {r.latency_ms?.total != null && `, ${(r.latency_ms.total / 1000).toFixed(1)} s`}
          </span>
        </p>

        <div className="-ms-2 flex flex-wrap items-center gap-0.5">
          {chunkCount > 0 && (
            <button
              type="button"
              onClick={actions.onToggleSources}
              aria-pressed={actions.sourcesOpen}
              className={cx(
                "me-1 inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium [@media(hover:hover)]:min-h-9",
                actions.sourcesOpen ? "border-accent bg-accent-tint text-accent" : "border-border text-fg hover:bg-surface-2",
              )}
            >
              <BookIcon size={16} />
              Sources ({chunkCount})
            </button>
          )}
          <div
            role="group"
            aria-label="Message actions"
            className={cx(
              "flex flex-wrap items-center gap-0.5 transition-opacity duration-200",
              !isLast &&
                "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/msg:opacity-100 [@media(hover:hover)]:group-hover/msg:opacity-100",
            )}
          >
            <IconButton label={copied ? "Copied" : "Copy answer"} onClick={() => void copy()}>
              {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
            </IconButton>
            <IconButton
              label={speaking ? "Stop reading aloud" : "Read aloud"}
              pressed={speaking !== null}
              disabled={speaking === "loading"}
              onClick={() => actions.onSpeak(messageKey, stripMarkers(r.answer))}
            >
              {speaking === "playing" ? <StopIcon size={18} /> : <VolumeIcon size={18} className={speaking === "loading" ? "animate-pulse" : undefined} />}
            </IconButton>
            {isLast && !busy && (
              <IconButton label="Regenerate answer" onClick={actions.onRegenerate}>
                <RefreshIcon size={18} />
              </IconButton>
            )}
            <IconButton label="Good answer" pressed={turn.feedback === "up"} onClick={() => actions.onFeedback("up")}>
              <ThumbUpIcon size={18} filled={turn.feedback === "up"} />
            </IconButton>
            <IconButton label="Bad answer" pressed={turn.feedback === "down"} onClick={() => actions.onFeedback("down")}>
              <ThumbDownIcon size={18} filled={turn.feedback === "down"} />
            </IconButton>
            <IconButton label="Technical details" onClick={actions.onOpenDebug}>
              <InfoIcon size={18} />
            </IconButton>
          </div>
        </div>
      </div>
    </article>
  );
}
