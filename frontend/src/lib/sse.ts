// Server-sent events over fetch (the stream is a POST, so EventSource cannot be used).
// Pure functions only, so `npm test` runs them under plain Node.
import type { AskResponse, Problem, StreamEvent, StreamStage } from "./types";

export type SseFrame = { event: string; data: string };

const STAGES: ReadonlySet<string> = new Set(["understanding", "searching", "writing", "checking"]);

/**
 * Incremental SSE parser. Feed decoded text in whatever chunks the network delivers; complete
 * frames come back, partial ones are kept for the next call. Handles LF, CRLF and CR line ends,
 * multi-line `data:`, comment lines (`:` keep-alives) and a single optional space after the colon.
 */
export function createSseParser(): { feed(chunk: string): SseFrame[]; flush(): SseFrame[] } {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  let hasData = false;

  const emit = (out: SseFrame[]) => {
    if (hasData) out.push({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
    hasData = false;
  };

  const line = (l: string, out: SseFrame[]) => {
    if (l === "") return emit(out);
    if (l.startsWith(":")) return;
    const i = l.indexOf(":");
    const field = i < 0 ? l : l.slice(0, i);
    let value = i < 0 ? "" : l.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") {
      data.push(value);
      hasData = true;
    }
  };

  return {
    feed(chunk) {
      buffer += chunk;
      const out: SseFrame[] = [];
      // A CR at the very end may be half of a CRLF: wait for the next chunk before splitting there.
      const hold = buffer.endsWith("\r") ? 1 : 0;
      const ready = buffer.slice(0, buffer.length - hold);
      const parts = ready.split(/\r\n|\n|\r/);
      const rest = parts.pop() ?? "";
      buffer = rest + buffer.slice(buffer.length - hold);
      for (const p of parts) line(p, out);
      return out;
    },
    /** End of stream: a final frame without its blank line still counts. */
    flush() {
      const out: SseFrame[] = [];
      if (buffer) line(buffer.replace(/\r$/, ""), out);
      buffer = "";
      emit(out);
      return out;
    },
  };
}

/** Turn a frame into a typed event; unknown events and malformed JSON become null. */
export function toStreamEvent(frame: SseFrame): StreamEvent | null {
  let data: unknown;
  try {
    data = frame.data ? JSON.parse(frame.data) : {};
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  switch (frame.event) {
    case "meta":
      if (typeof d.conversation_id !== "string") return null;
      return { type: "meta", request_id: String(d.request_id ?? ""), conversation_id: d.conversation_id };
    case "status":
      return typeof d.stage === "string" && STAGES.has(d.stage) ? { type: "status", stage: d.stage as StreamStage } : null;
    case "draft":
      return typeof d.delta === "string" ? { type: "draft", delta: d.delta } : null;
    case "draft_reset":
      return { type: "draft_reset" };
    case "final":
      return typeof d.answer === "string" ? { type: "final", response: data as AskResponse } : null;
    case "error":
      return { type: "error", problem: d as unknown as Problem };
    default:
      return null;
  }
}
