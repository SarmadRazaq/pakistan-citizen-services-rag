"use client";

// The chat state machine: saved messages, one live streamed turn, stop, regenerate, edit.
import { useCallback, useEffect, useRef, useState } from "react";

import { docFilter } from "@/lib/askdoc";
import { api, newRequestId } from "@/lib/client";
import { STAGE_LABEL } from "@/lib/labels";
import { ApiError, toProblem } from "@/lib/problem";
import {
  answerReadyMessage,
  keepMarkerAfterSend,
  markerKey,
  parseMarker,
  pendingQuestion,
  savedAnswer,
  type AbortWhy,
  type PendingQuestion,
} from "@/lib/saved";
import type { AskRequest, AskResponse, ChatMessageOut, StreamStage } from "@/lib/types";

import { useConversations } from "./Conversations";
import type { AskOptions } from "./Composer";

export type Turn = {
  id: string;
  question: string;
  /** streaming: waiting for `final`. stopped: the user pressed Stop, or the answer was never saved. */
  status: "streaming" | "done" | "error" | "stopped";
  stage: StreamStage | null;
  /** Text written so far; unchecked until `final`. */
  draft: string;
  /** A draft the guard withdrew (the final answer was a refusal). */
  withdrawn: string | null;
  response: AskResponse | null;
  error: ApiError | null;
  feedback: "up" | "down" | null;
  /** Shown after a reload while the server is still answering a saved question ("Still answering…"). */
  pending?: boolean;
};

export type LoadState = "idle" | "loading" | "notfound" | "error";

const blank = (id: string, question: string): Turn => ({
  id,
  question,
  status: "streaming",
  stage: "understanding",
  draft: "",
  withdrawn: null,
  response: null,
  error: null,
  feedback: null,
});

/** Saved messages come as a flat list; pair each question with the answer that follows it. */
export function messagesToTurns(messages: ChatMessageOut[]): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      turns.push({ ...blank(m.id, m.content), status: "stopped", stage: null });
    } else {
      const last = turns[turns.length - 1];
      if (last && !last.response) {
        last.response = m.response;
        last.draft = m.response ? "" : m.content;
        last.status = m.response ? "done" : "stopped";
      }
    }
  }
  return turns;
}

/** No bytes at all (the server sends a keep-alive every 10 s) for this long means the stream is dead. */
const STALL_MS = 45_000;
const RECOVER_TRIES = 8;
const RECOVER_EVERY_MS = 4_000;

/** After a reload: poll the saved chat this often, for at most this long, for a pending answer. */
const PENDING_EVERY_MS = 3_000;
const PENDING_MAX_MS = 3 * 60_000;

function readMarker(cid: string) {
  try {
    return parseMarker(window.sessionStorage.getItem(markerKey(cid)));
  } catch {
    return null;
  }
}
function writeMarker(cid: string, question: string) {
  try {
    window.sessionStorage.setItem(markerKey(cid), JSON.stringify({ q: question, at: Date.now() }));
  } catch {
    // storage unavailable: a reload just will not see the pending question
  }
}
function clearMarker(cid: string | null) {
  if (!cid) return;
  try {
    window.sessionStorage.removeItem(markerKey(cid));
  } catch {
    // ignore
  }
}

/** Turns for the saved messages, with the unanswered question (if any) marked as still answering. */
function turnsWithPending(messages: ChatMessageOut[], pending: PendingQuestion | null): Turn[] {
  const turns = messagesToTurns(messages);
  if (!pending) return turns;
  const last = turns[turns.length - 1];
  const mark = (t: Turn): Turn => ({ ...t, status: "streaming", stage: null, pending: true });
  if (last && last.id === pending.id) return [...turns.slice(0, -1), mark(last)];
  return [...turns, mark(blank(pending.id, pending.question))];
}

const truncateTitle = (q: string) => (q.length > 60 ? `${q.slice(0, 57)}...` : q);

export function useChat({
  options,
  useMemory,
  onSettled,
}: {
  options: AskOptions;
  useMemory: boolean;
  /** Called after a turn ends (final, error or stop), e.g. to restore focus. */
  onSettled?: () => void;
}) {
  const conv = useConversations();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [load, setLoad] = useState<LoadState>("idle");
  const [live, setLive] = useState("");
  const convIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Why each stream was aborted: the user pressing Stop is different from the view moving to another chat.
  const abortWhy = useRef(new WeakMap<AbortController, AbortWhy>());
  const loadSeq = useRef(0);
  const pollSeq = useRef(0);
  const mounted = useRef(true);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const memoryRef = useRef(useMemory);
  memoryRef.current = useMemory;
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const convRef = useRef(conv);
  convRef.current = conv;

  const busy = turns.some((t) => t.status === "streaming" && !t.pending);

  const patch = useCallback((id: string, f: (t: Turn) => Turn) => {
    setTurns((ts) => ts.map((t) => (t.id === id ? f(t) : t)));
  }, []);

  const abortCurrent = useCallback((why: AbortWhy) => {
    const ctrl = abortRef.current;
    if (!ctrl) return;
    abortWhy.current.set(ctrl, why);
    ctrl.abort();
  }, []);

  const stop = useCallback(() => abortCurrent("stop"), [abortCurrent]);

  const reset = useCallback(() => {
    loadSeq.current++;
    pollSeq.current++;
    abortCurrent("switch");
    convIdRef.current = null;
    setTurns([]);
    setLoad("idle");
    setLive("");
  }, [abortCurrent]);

  const open = useCallback(async (id: string) => {
    const seq = ++loadSeq.current;
    const poll = ++pollSeq.current;
    abortCurrent("switch");
    convIdRef.current = id;
    setTurns([]);
    setLoad("loading");
    setLive("");
    try {
      const detail = await api.getConversation(id);
      if (seq !== loadSeq.current) return;
      const pending = pendingQuestion(detail.messages, readMarker(id));
      setTurns(turnsWithPending(detail.messages, pending));
      setLoad("idle");
      if (pending) {
        setLive("Still answering…");
        void pollPending(id, seq, poll);
      }
    } catch (err) {
      if (seq !== loadSeq.current) return;
      convIdRef.current = null;
      setLoad(err instanceof ApiError && err.status === 404 ? "notfound" : "error");
    }
  }, [abortCurrent]);

  /** The chat has a question the server is still answering: wait for the saved answer. */
  async function pollPending(cid: string, seq: number, poll: number): Promise<void> {
    const stale = () => !mounted.current || seq !== loadSeq.current || poll !== pollSeq.current;
    const started = Date.now();
    while (Date.now() - started < PENDING_MAX_MS) {
      await new Promise((r) => window.setTimeout(r, PENDING_EVERY_MS));
      if (stale()) return;
      try {
        const detail = await api.getConversation(cid);
        if (stale()) return;
        const still = pendingQuestion(detail.messages, readMarker(cid));
        setTurns(turnsWithPending(detail.messages, still));
        if (!still) {
          clearMarker(cid);
          const last = detail.messages[detail.messages.length - 1];
          setLive(last?.response ? answerReadyMessage(last.response.citations?.length ?? 0) : "The answer is ready.");
          void convRef.current.refresh();
          return;
        }
      } catch {
        // keep trying until the time runs out
      }
    }
    if (stale()) return;
    clearMarker(cid);
    const error = new ApiError(
      toProblem(0, {
        code: "stream_closed",
        title: "The connection was lost",
        detail: "The answer did not arrive. Open this chat again in a minute, or try again.",
      }),
    );
    setTurns((ts) => ts.map((t) => (t.pending ? { ...t, status: "error", stage: null, pending: false, error } : t)));
    setLive("The connection was lost before the answer arrived.");
  }

  const send = useCallback(
    async (question: string, opts: { replaceLast?: boolean } = {}) => {
      const text = question.trim();
      if (!text) return;
      abortRef.current?.abort();
      pollSeq.current++; // a new question ends any wait for an earlier pending answer
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const id = newRequestId();
      setTurns((ts) => [
        ...(opts.replaceLast ? ts.slice(0, -1) : ts).map((t) =>
          t.pending ? { ...t, status: "stopped" as const, pending: false } : t,
        ),
        blank(id, text),
      ]);
      // Remember the question so a reload mid-answer can pick it up again (cleared when it settles).
      const markedConv = convIdRef.current;
      if (markedConv) writeMarker(markedConv, text);
      setLive(`${STAGE_LABEL.understanding}.`);

      const o = optionsRef.current;
      const body: AskRequest = {
        question: text,
        ...docFilter(o.document, o.scope),
        answer_language: o.answerLanguage,
        jurisdictions: o.jurisdiction === "auto" ? null : [o.jurisdiction],
        agencies: null,
        top_k: 5,
        conversation_id: convIdRef.current,
        use_memory: memoryRef.current,
      };

      let draft = "";
      let finished = false;
      let sentConv: string | null = null; // the id this send created (a new chat)
      // The server keeps working (and saves the answer) when the connection drops, so a lost or
      // stalled stream is recovered from the saved chat instead of being left spinning.
      let stalled = false;
      let recoverable = false;
      let lastActivity = Date.now();
      const seq = loadSeq.current;
      const watchdog = window.setInterval(() => {
        if (Date.now() - lastActivity > STALL_MS) {
          stalled = true;
          ctrl.abort();
        }
      }, 5_000);
      try {
        for await (const ev of api.askStream(body, ctrl.signal, () => (lastActivity = Date.now()))) {
          switch (ev.type) {
            case "meta": {
              if (!convIdRef.current) {
                // First message of a new chat: adopt the id, put it in the URL and in the sidebar.
                convIdRef.current = ev.conversation_id;
                sentConv = ev.conversation_id;
                writeMarker(ev.conversation_id, text);
                window.history.replaceState(null, "", `/?c=${encodeURIComponent(ev.conversation_id)}`);
                const now = new Date().toISOString();
                convRef.current.setActiveId(ev.conversation_id);
                convRef.current.upsert({
                  id: ev.conversation_id,
                  title: truncateTitle(text),
                  created_at: now,
                  updated_at: now,
                  message_count: 1,
                });
              }
              break;
            }
            case "status":
              patch(id, (t) => ({ ...t, stage: ev.stage }));
              setLive(`${STAGE_LABEL[ev.stage]}.`);
              break;
            case "draft":
              draft += ev.delta;
              patch(id, (t) => ({ ...t, draft }));
              break;
            case "draft_reset":
              draft = "";
              patch(id, (t) => ({ ...t, draft: "" }));
              break;
            case "final": {
              finished = true;
              const r = ev.response;
              const refused = !r.answerable || r.guardrails?.output === "refused";
              patch(id, (t) => ({
                ...t,
                status: "done",
                stage: null,
                response: r,
                draft: "",
                withdrawn: refused && draft.trim() ? draft : null,
              }));
              setLive(
                refused
                  ? "The question was not answered. The reason is shown in the answer."
                  : answerReadyMessage(r.citations?.length ?? 0),
              );
              const cid = r.conversation_id ?? convIdRef.current;
              if (cid) {
                const now = new Date().toISOString();
                const existing = convRef.current.items.find((c) => c.id === cid);
                convRef.current.upsert({
                  id: cid,
                  title: existing?.title ?? truncateTitle(text),
                  created_at: existing?.created_at ?? now,
                  updated_at: now,
                  message_count: (existing?.message_count ?? 0) + 2,
                });
                // The server may retitle the chat in the background; pick that up shortly.
                void convRef.current.refresh();
                window.setTimeout(() => void convRef.current.refresh(), 3500);
              }
              break;
            }
            case "error": {
              finished = true;
              const error = new ApiError(toProblem(ev.problem.status ?? 0, ev.problem));
              patch(id, (t) => ({ ...t, status: "error", stage: null, error }));
              setLive(`Error: ${error.title}.`);
              break;
            }
          }
        }
        if (!finished && !ctrl.signal.aborted) recoverable = true; // closed early without `final`
      } catch (err) {
        if (stalled) {
          recoverable = true;
        } else if (ctrl.signal.aborted) {
          if (abortWhy.current.get(ctrl) !== "switch") {
            patch(id, (t) => ({ ...t, status: "stopped", stage: null }));
            setLive("Stopped.");
          }
        } else if (err instanceof ApiError && err.status > 0) {
          // A real answer from the server (401, 422, 429, ...): nothing to recover.
          const error = err;
          patch(id, (t) => ({ ...t, status: "error", stage: null, error }));
          setLive(`Error: ${error.title}.`);
        } else if (err instanceof ApiError && err.status === 0 && err.code === "network_error") {
          // The request itself failed (offline, DNS, connection refused): no response at all, so
          // there is no stream and no saved answer to wait for. Say so now instead of polling.
          const error = new ApiError(
            toProblem(0, {
              code: "stream_closed",
              title: "The connection was lost",
              detail: "Your question did not reach the server. Check your internet connection, then try again.",
            }),
          );
          patch(id, (t) => ({ ...t, status: "error", stage: null, error }));
          setLive("The connection was lost. Your question did not reach the server.");
        } else {
          recoverable = true; // the stream started and then broke
        }
      } finally {
        window.clearInterval(watchdog);
        if (ctrl.signal.aborted && !finished && !stalled && abortWhy.current.get(ctrl) !== "switch") {
          patch(id, (t) => (t.status === "streaming" ? { ...t, status: "stopped", stage: null } : t));
        }
        if (abortRef.current === ctrl) abortRef.current = null;
      }
      // The view moved to another chat (or this one is closing) while the server was answering: leave
      // the question marked pending so coming back shows "Still answering…" and waits for the saved
      // answer. Nothing here may touch the chat that is on screen now.
      if (
        keepMarkerAfterSend({ finished, aborted: ctrl.signal.aborted, stalled, why: abortWhy.current.get(ctrl) ?? null })
      ) {
        if (!markedConv) window.setTimeout(() => void convRef.current.refresh(), 1500); // a new chat reaches the sidebar
        return;
      }
      if (recoverable) await recover(id, text, seq);
      if (seq !== loadSeq.current) return; // switched chats while recovering: the marker stays for the way back
      // `convIdRef` may now be another chat; the marker to clear is this send's chat.
      clearMarker(sentConv ?? markedConv);
      settledRef.current?.();
    },
    [patch],
  );

  /**
   * The stream was lost before `final`. Poll the saved chat for this question's answer for a while
   * (the server may still be writing it); show it if it arrives, otherwise a "connection lost" error.
   */
  async function recover(id: string, question: string, seq: number): Promise<void> {
    const cid = convIdRef.current;
    patch(id, (t) => ({ ...t, stage: null }));
    setLive("Connection lost. Fetching the answer…");
    for (let attempt = 0; cid && attempt < RECOVER_TRIES; attempt++) {
      if (attempt > 0) await new Promise((r) => window.setTimeout(r, RECOVER_EVERY_MS));
      if (seq !== loadSeq.current) return; // the user opened another chat meanwhile
      try {
        const saved = savedAnswer((await api.getConversation(cid)).messages, question);
        if (seq !== loadSeq.current) return;
        if (saved) {
          patch(id, (t) => ({ ...t, status: "done", stage: null, draft: "", response: saved }));
          setLive(answerReadyMessage(saved.citations?.length ?? 0));
          void convRef.current.refresh();
          return;
        }
      } catch {
        // keep trying until the attempts run out
      }
    }
    if (seq !== loadSeq.current) return;
    const error = new ApiError(
      toProblem(0, {
        code: "stream_closed",
        title: "The connection was lost",
        detail: "The answer did not arrive. Open this chat again in a minute, or try again.",
      }),
    );
    patch(id, (t) => ({ ...t, status: "error", stage: null, error }));
    setLive("The connection was lost before the answer arrived.");
  }

  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  const setFeedback = useCallback(
    (turnId: string, rating: "up" | "down"): Promise<void> => {
      const t = turnsRef.current.find((x) => x.id === turnId);
      if (!t?.response) return Promise.resolve();
      const prev = t.feedback;
      const next = prev === rating ? null : rating;
      patch(turnId, (x) => ({ ...x, feedback: next }));
      // Clearing a rating is local only (the API has no undo).
      if (!next) return Promise.resolve();
      return api.feedback(t.response.request_id, next).catch((err) => {
        patch(turnId, (x) => ({ ...x, feedback: prev }));
        throw err;
      });
    },
    [patch],
  );

  // Leaving the page must not leave a stream running. Polls check `mounted` instead of being
  // cancelled here: React Strict Mode unmounts and remounts once in development, and a poll that
  // was cancelled then would never restart (ChatView does not call open() again for the same chat).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortCurrent("switch");
    };
  }, [abortCurrent]);

  return { turns, busy, load, live, send, stop, reset, open, setFeedback, convIdRef };
}
