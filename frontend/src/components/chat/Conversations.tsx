"use client";

// The saved-chat list, shared by the sidebar and the chat view. The active chat id lives in the URL
// (`/?c=<id>`), so a reload restores it; ChatView reports it here so the sidebar can highlight it.
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { api } from "@/lib/client";
import { ApiError } from "@/lib/problem";
import type { ConversationOut } from "@/lib/types";

import { useToast } from "../Toast";

type Status = "loading" | "ready" | "error";

type Ctx = {
  items: ConversationOut[];
  status: Status;
  hasMore: boolean;
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  /** Bumps on every "new chat", so a ChatView that is already on `/` knows to reset. */
  newChatNonce: number;
  newChat: () => void;
  /** Mobile drawer. */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  upsert: (c: ConversationOut) => void;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  removeAll: () => Promise<void>;
};

const noop = async () => {};
const ConversationsContext = createContext<Ctx>({
  items: [],
  status: "loading",
  hasMore: false,
  activeId: null,
  setActiveId: () => {},
  newChatNonce: 0,
  newChat: () => {},
  sidebarOpen: false,
  setSidebarOpen: () => {},
  refresh: noop,
  loadMore: noop,
  upsert: () => {},
  rename: noop,
  remove: noop,
  removeAll: noop,
});

export function useConversations() {
  return useContext(ConversationsContext);
}

const byNewest = (a: ConversationOut, b: ConversationOut) => b.updated_at.localeCompare(a.updated_at);

function problemText(err: unknown): { title: string; detail?: string } {
  return err instanceof ApiError ? { title: err.title, detail: err.detail } : { title: "Something went wrong" };
}

export function ConversationsProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState<ConversationOut[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  const [cursor, setCursor] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [newChatNonce, setNewChatNonce] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeId;

  const refresh = useCallback(async () => {
    try {
      const page = await api.listConversations({ limit: 50 });
      setItems(page.items.slice().sort(byNewest));
      setCursor(page.next_cursor);
      setStatus("ready");
    } catch {
      setStatus((s) => (s === "ready" ? s : "error"));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    try {
      const page = await api.listConversations({ limit: 50, cursor });
      setItems((xs) => {
        const seen = new Set(xs.map((x) => x.id));
        return [...xs, ...page.items.filter((x) => !seen.has(x.id))];
      });
      setCursor(page.next_cursor);
    } catch (err) {
      toast({ tone: "bad", ...problemText(err) });
    }
  }, [cursor, toast]);

  const upsert = useCallback((c: ConversationOut) => {
    setItems((xs) => [c, ...xs.filter((x) => x.id !== c.id)].sort(byNewest));
  }, []);

  const newChat = useCallback(() => {
    setNewChatNonce((n) => n + 1);
    setSidebarOpen(false);
    router.push("/");
  }, [router]);

  const rename = useCallback(
    async (id: string, title: string) => {
      const next = title.trim();
      const before = items.find((x) => x.id === id);
      if (!before || !next || next === before.title) return;
      setItems((xs) => xs.map((x) => (x.id === id ? { ...x, title: next } : x)));
      try {
        const saved = await api.renameConversation(id, next);
        setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...saved } : x)));
      } catch (err) {
        setItems((xs) => xs.map((x) => (x.id === id ? { ...x, title: before.title } : x)));
        toast({ tone: "bad", title: "Could not rename the chat", detail: problemText(err).detail ?? problemText(err).title });
      }
    },
    [items, toast],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await api.deleteConversation(id);
      } catch (err) {
        // Already gone is fine; anything else keeps the chat in the list.
        if (!(err instanceof ApiError && err.status === 404)) {
          toast({ tone: "bad", title: "Could not delete the chat", detail: problemText(err).detail ?? problemText(err).title });
          return;
        }
      }
      setItems((xs) => xs.filter((x) => x.id !== id));
      if (activeRef.current === id) newChat();
      toast({ tone: "ok", title: "Chat deleted" });
    },
    [newChat, toast],
  );

  const removeAll = useCallback(async () => {
    try {
      await api.deleteAllConversations();
    } catch (err) {
      toast({ tone: "bad", title: "Could not delete your chats", detail: problemText(err).detail ?? problemText(err).title });
      throw err;
    }
    setItems([]);
    setCursor(null);
    if (activeRef.current) newChat();
    toast({ tone: "ok", title: "All chats deleted" });
  }, [newChat, toast]);

  const value = useMemo<Ctx>(
    () => ({
      items,
      status,
      hasMore: cursor !== null,
      activeId,
      setActiveId,
      newChatNonce,
      newChat,
      sidebarOpen,
      setSidebarOpen,
      refresh,
      loadMore,
      upsert,
      rename,
      remove,
      removeAll,
    }),
    [items, status, cursor, activeId, newChatNonce, newChat, sidebarOpen, refresh, loadMore, upsert, rename, remove, removeAll],
  );

  return <ConversationsContext.Provider value={value}>{children}</ConversationsContext.Provider>;
}
