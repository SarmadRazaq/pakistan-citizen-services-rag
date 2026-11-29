"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { docParam } from "@/lib/askdoc";
import { api } from "@/lib/client";
import { TOPIC_STARTERS } from "@/lib/labels";
import { ApiError } from "@/lib/problem";
import { useMemorySetting, useVoiceSetting } from "@/lib/settings";
import { isArabicScript } from "@/lib/text";

import { ArrowDownIcon } from "../Icons";
import { useToast } from "../Toast";
import { useSession } from "../Session";
import { Button, ProblemAlert } from "../ui";
import { AssistantMessage } from "./AssistantMessage";
import { ChunksPanel } from "./ChunksPanel";
import { Composer, DEFAULT_OPTIONS, type AskOptions, type ComposerHandle } from "./Composer";
import { useConversations } from "./Conversations";
import { DebugDrawer } from "./DebugDrawer";
import { UserMessage } from "./UserMessage";
import { useChat } from "./useChat";
import { useSpeech } from "./useSpeech";
import { useStickToBottom } from "./useStickToBottom";

const STARTERS = TOPIC_STARTERS.slice(0, 4);

function EmptyState({ onPick }: { onPick: (question: string) => void }) {
  return (
    <section aria-labelledby="ask-heading" className="flex min-h-full flex-1 flex-col items-center justify-center pb-8 text-center">
      <h1 id="ask-heading">
        <span lang="ur" dir="rtl" className="block text-4xl font-bold sm:text-5xl" style={{ lineHeight: 1.9 }}>
          اپنا سوال پوچھیں
        </span>
        <span className="sr-only">Ask a question</span>
      </h1>
      <p className="mt-1 max-w-[52ch] text-lg text-muted">
        Ask about your CNIC, passport, taxes, driving licence or consumer rights. Write in English, Urdu or Roman Urdu.
      </p>
      <ul aria-label="Example questions" className="mt-8 grid w-full max-w-[640px] gap-2 text-start sm:grid-cols-2">
        {STARTERS.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onPick(t.question)}
              className="flex h-full min-h-11 w-full flex-col items-start gap-1 rounded-xl border border-border bg-surface px-4 py-3 text-start hover:border-control hover:bg-surface-2"
            >
              <span className="text-sm text-muted">{t.label}</span>
              <span dir="auto" lang={isArabicScript(t.question) ? "ur" : undefined} className="w-full text-base">
                {t.question}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-8 max-w-[52ch] text-sm text-muted">Every fact links to the official document it came from.</p>
    </section>
  );
}

function MessagesSkeleton() {
  return (
    <div role="status" aria-label="Loading chat" className="flex flex-col gap-8 pt-4">
      <div className="skeleton ms-auto h-11 w-2/5 rounded-2xl" />
      <div className="flex flex-col gap-2.5">
        <div className="skeleton h-4 w-[92%]" />
        <div className="skeleton h-4 w-[78%]" style={{ animationDelay: "120ms" }} />
        <div className="skeleton h-4 w-[64%]" style={{ animationDelay: "240ms" }} />
      </div>
      <div className="skeleton ms-auto h-11 w-1/3 rounded-2xl" style={{ animationDelay: "160ms" }} />
      <div className="flex flex-col gap-2.5">
        <div className="skeleton h-4 w-[85%]" style={{ animationDelay: "200ms" }} />
        <div className="skeleton h-4 w-[55%]" style={{ animationDelay: "320ms" }} />
      </div>
    </div>
  );
}

/** Shown by the page's Suspense boundary while the URL is being read. */
export function ChatFallback() {
  return (
    <div className="mx-auto h-full w-full max-w-[720px] px-4">
      <MessagesSkeleton />
    </div>
  );
}

const LOAD_FAILED = new ApiError({
  type: "about:blank",
  title: "Could not load this chat",
  status: 0,
  code: "load_failed",
  detail: "Check your connection and try again.",
  request_id: null,
  extra: {},
  errors: [],
});

export function ChatView() {
  const params = useSearchParams();
  const urlId = params.get("c");
  const router = useRouter();
  const linkedDoc = docParam(params.get("doc"));
  const conv = useConversations();
  const { setActiveId, newChatNonce } = conv;
  const toast = useToast();
  const { isGuest } = useSession();
  const [options, setOptions] = useState<AskOptions>(DEFAULT_OPTIONS);
  // "Ask about this document" link from the Documents page: /?doc=<id>. Only the id is read from
  // the URL; the name shown comes from the server. The param is removed so a refresh does not re-pin.
  useEffect(() => {
    if (!params.has("doc")) return; // presence, not value: an empty ?doc= is removed too
    const rest = new URLSearchParams(params.toString());
    rest.delete("doc");
    router.replace(rest.size ? `/?${rest}` : "/");
  }, [params, router]);
  const pinnedFor = useRef<string | null>(null);
  useEffect(() => {
    // Not cancelled on cleanup: the param is removed from the URL right away, which must not drop the lookup.
    if (!linkedDoc || pinnedFor.current === linkedDoc) return;
    pinnedFor.current = linkedDoc;
    api
      .getDocument(linkedDoc)
      .then((d) => {
        // Only a READY Document can be searched; the same rule as the Document picker.
        if (d.status !== "READY") {
          pinnedFor.current = null; // the same link can pin it once it is ready
          toast({ tone: "warn", title: "Document not ready", detail: `${d.file_name} is still being read or failed to load. Ask without it, or pick another document.` });
          return;
        }
        setOptions((o) => ({ ...o, document: { id: d.id, name: d.file_name } }));
      })
      .catch((err: unknown) => {
        pinnedFor.current = null; // a retry of the same link looks it up again
        if (err instanceof ApiError && err.status === 404) {
          toast({ tone: "warn", title: "Document not found", detail: "It may have been deleted. Ask without it, or pick another document." });
        } else {
          const detail = err instanceof ApiError ? err.detail || err.title : "Try the link again.";
          toast({ tone: "warn", title: "Could not load the document", detail });
        }
      });
  }, [linkedDoc, toast]);

  const [useMemory] = useMemorySetting();
  const [voice] = useVoiceSetting();
  const composer = useRef<ComposerHandle>(null);
  const [sources, setSources] = useState<{ turnId: string; focus: { chunkId: string; nonce: number } | null } | null>(null);
  const [debugTurn, setDebugTurn] = useState<string | null>(null);
  const sourcesPanel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // After a turn ends the Stop button turns into Send (or vanishes): keep the keyboard user in the box.
  const restoreFocus = useCallback(() => {
    requestAnimationFrame(() => {
      const a = document.activeElement as HTMLElement | null;
      const label = a?.getAttribute("aria-label");
      if (!a || a === document.body || label === "Stop generating" || label === "Send question") composer.current?.focus();
    });
  }, []);

  const chat = useChat({ options, useMemory, onSettled: restoreFocus });
  const { turns, busy, load, open, reset, send, stop, convIdRef } = chat;
  const speech = useSpeech(voice);
  const { stop: stopSpeech } = speech;
  const scroll = useStickToBottom();
  const { scrollToBottom } = scroll;

  const closeSources = useCallback(() => {
    setSources(null);
    const o = opener.current;
    opener.current = null;
    if (o?.isConnected) o.focus();
  }, []);

  // The URL is the source of truth for which chat is open.
  useEffect(() => {
    setActiveId(urlId);
    return () => setActiveId(null);
  }, [urlId, setActiveId]);

  useEffect(() => {
    if (urlId === convIdRef.current) return; // this view created or already shows that chat
    setSources(null);
    setDebugTurn(null);
    stopSpeech();
    if (urlId) void open(urlId);
    else reset();
  }, [urlId, open, reset, stopSpeech, convIdRef]);

  const firstNonce = useRef(newChatNonce);
  useEffect(() => {
    if (newChatNonce === firstNonce.current) return;
    reset();
    setOptions((o) => (o.document ? { ...o, document: null } : o)); // a new chat starts with all documents
    setSources(null);
    setDebugTurn(null);
    stopSpeech();
    requestAnimationFrame(() => composer.current?.focus());
  }, [newChatNonce, reset, stopSpeech]);

  // A saved chat opens at its latest message, with the cursor in the box on devices with a keyboard.
  useEffect(() => {
    if (load !== "idle") return;
    if (turns.length > 0) scrollToBottom();
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) composer.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // Esc closes the sources panel, otherwise stops a streaming answer. Menus and dialogs handle their own Esc.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (sources) {
        e.preventDefault();
        closeSources();
      } else if (busy) {
        e.preventDefault();
        stop();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sources, busy, stop, closeSources]);

  const submit = useCallback(
    (question: string, replaceLast = false) => {
      scrollToBottom();
      void send(question, { replaceLast });
    },
    [send, scrollToBottom],
  );

  const regenerate = useCallback(() => {
    const last = turns[turns.length - 1];
    if (last) submit(last.question, true);
  }, [turns, submit]);

  const openSources = (turnId: string, chunkId?: string) => {
    if (!sources) opener.current = document.activeElement as HTMLElement | null;
    setSources({ turnId, focus: chunkId ? { chunkId, nonce: Date.now() } : null });
    if (!chunkId) requestAnimationFrame(() => sourcesPanel.current?.focus({ preventScroll: true }));
  };

  const fail = (title: string) => (err: unknown) =>
    toast({ tone: "bad", title, detail: err instanceof ApiError ? err.detail || err.title : undefined });

  const sourcesTurn = sources ? turns.find((t) => t.id === sources.turnId) : undefined;
  const debugResponse = debugTurn ? (turns.find((t) => t.id === debugTurn)?.response ?? null) : null;
  const lastIndex = turns.length - 1;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="sr-only" role="status" aria-live="polite">
          {chat.live}
        </p>

        <div ref={scroll.scrollerRef} onScroll={scroll.onScroll} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div ref={scroll.contentRef} className="mx-auto flex min-h-full w-full max-w-[720px] flex-col px-4 pb-6 pt-2">
            {load === "loading" ? (
              <MessagesSkeleton />
            ) : load === "notfound" ? (
              <div className="m-auto text-center">
                <p className="text-lg font-medium">This chat is no longer available</p>
                <p className="mt-1 text-muted">It may have been deleted.</p>
                <Button variant="primary" className="mt-4" onClick={conv.newChat}>
                  Start a new chat
                </Button>
              </div>
            ) : load === "error" ? (
              <div className="m-auto flex w-full max-w-md flex-col items-start gap-3">
                <ProblemAlert error={LOAD_FAILED} />
                <Button onClick={() => urlId && void open(urlId)}>Try again</Button>
              </div>
            ) : turns.length === 0 ? (
              <EmptyState onPick={(q) => composer.current?.setText(q)} />
            ) : (
              <ol className="flex flex-col gap-8" aria-label="Conversation">
                {turns.map((t, i) => (
                  <li key={t.id} className="anim-rise flex flex-col gap-3">
                    <UserMessage text={t.question} canEdit={i === lastIndex && !busy} onEdit={(text) => submit(text, true)} />
                    <AssistantMessage
                      turn={t}
                      isLast={i === lastIndex}
                      busy={busy}
                      actions={{
                        speech: speech.state,
                        sourcesOpen: sources?.turnId === t.id,
                        onSpeak: (id, text) => void speech.toggle(id, text).catch(fail("Could not read the answer aloud")),
                        onShowChunk: (chunkId) => openSources(t.id, chunkId),
                        onToggleSources: () => (sources?.turnId === t.id ? closeSources() : openSources(t.id)),
                        onOpenDebug: () => setDebugTurn(t.id),
                        onRegenerate: regenerate,
                        onFeedback: (rating) => void chat.setFeedback(t.id, rating).catch(fail("Could not send your feedback")),
                      }}
                    />
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

        <div className="relative shrink-0 px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1">
          {!scroll.atBottom && turns.length > 0 && (
            <button
              type="button"
              onClick={scroll.scrollToBottom}
              className="anim-pop absolute -top-12 start-1/2 z-10 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-surface px-4 text-sm font-medium shadow-pop hover:bg-surface-2 rtl:translate-x-1/2"
            >
              <ArrowDownIcon size={16} /> Jump to latest
            </button>
          )}
          <div className="mx-auto w-full max-w-[720px]">
            <Composer ref={composer} busy={busy} onSend={(q) => submit(q)} onStop={stop} options={options} onOptionsChange={setOptions} />
            <p className="mt-2 text-center text-sm text-muted">
              {isGuest ? "Chats are saved in this browser's guest session." : "Chats are saved to your account."} Check the cited sources before you act on an answer.
            </p>
          </div>
        </div>
      </div>

      {sourcesTurn?.response && (
        <>
          <button
            type="button"
            aria-label="Close sources"
            tabIndex={-1}
            onClick={closeSources}
            className="anim-fade fixed inset-0 z-30 bg-[var(--scrim)] lg:hidden"
          />
          <aside
            ref={sourcesPanel}
            tabIndex={-1}
            aria-label="Sources panel"
            className="drawer-end fixed inset-y-0 end-0 z-40 w-[min(26rem,100vw)] overflow-y-auto border-s border-border bg-surface px-4 py-3 shadow-pop outline-none lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:shadow-none"
          >
            <ChunksPanel response={sourcesTurn.response} focus={sources?.focus ?? null} onClose={closeSources} />
          </aside>
        </>
      )}

      <DebugDrawer response={debugResponse} open={debugTurn !== null} onClose={() => setDebugTurn(null)} />
    </div>
  );
}
