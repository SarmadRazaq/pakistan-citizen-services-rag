// Finding an answer in a saved chat, used when a stream drops before `final` arrives.
import type { AskResponse, ChatMessageOut } from "./types";

/**
 * The saved answer to `question`: the assistant message right after the last user message with
 * that text. Null if it is not saved (yet), or was saved without a response.
 */
export function savedAnswer(messages: ChatMessageOut[], question: string): AskResponse | null {
  const q = question.trim();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && m.content.trim() === q) {
      const next = messages[i + 1];
      return next?.role === "assistant" && next.response ? next.response : null;
    }
  }
  return null;
}

/** A question the server may still be answering: shown as pending after a reload. */
export type PendingQuestion = { id: string; question: string };

/** The in-flight question remembered in sessionStorage; older than this it is ignored. */
export type PendingMarker = { q: string; at: number };
export const MARKER_MAX_AGE_MS = 5 * 60_000;

export const markerKey = (conversationId: string) => `rag.pending.${conversationId}`;

export function parseMarker(raw: string | null): PendingMarker | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<PendingMarker> | null;
    return typeof v?.q === "string" && typeof v.at === "number" ? { q: v.q, at: v.at } : null;
  } catch {
    return null;
  }
}

/**
 * The question of a saved chat that has no answer yet, or null. Pending when the last saved message
 * is a user message, or when the remembered in-flight question (`marker`) is not answered in the
 * saved messages (the server may not have stored it yet).
 */
export function pendingQuestion(
  messages: ChatMessageOut[],
  marker: PendingMarker | null,
  now: number = Date.now(),
): PendingQuestion | null {
  const last = messages[messages.length - 1];
  if (last?.role === "user") return { id: last.id, question: last.content };
  if (!marker || now - marker.at > MARKER_MAX_AGE_MS) return null;
  const q = marker.q.trim();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && m.content.trim() === q) {
      const next = messages[i + 1];
      if (next?.role === "assistant") return null; // answered (or saved without a response)
      break;
    }
  }
  return { id: `pending-${marker.at}`, question: marker.q };
}

/** The screen-reader announcement for a finished answer, with a correct singular/plural. */
export function answerReadyMessage(citations: number): string {
  return `Answer ready with ${citations} ${citations === 1 ? "citation" : "citations"}.`;
}

/** Why an in-flight ask was aborted: the user pressed Stop, or the view moved on (another chat, New chat, leaving). */
export type AbortWhy = "stop" | "switch";

/**
 * Whether the remembered in-flight question must survive the end of a send. Only a switch-abort
 * keeps it: the server is still answering, and coming back to the chat shows the question as
 * pending and waits for the saved answer. A finished turn, a user Stop, a stall or a real failure
 * clear it.
 */
export function keepMarkerAfterSend(o: {
  finished: boolean;
  aborted: boolean;
  stalled: boolean;
  why: AbortWhy | null;
}): boolean {
  return o.aborted && !o.finished && !o.stalled && o.why === "switch";
}
