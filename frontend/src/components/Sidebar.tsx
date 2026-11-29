"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { api } from "@/lib/client";
import { USE_MOCKS } from "@/lib/config";
import { groupByDate } from "@/lib/groups";
import { componentDetail, SERVICE_LABEL, serviceState, type Component } from "@/lib/health";
import { isArabicScript } from "@/lib/text";
import type { ConversationOut } from "@/lib/types";

import { Dialog } from "./Dialog";
import { ChartIcon, ChevronDownIcon, ClipboardCheckIcon, CloseIcon, DotsIcon, FileIcon, GearIcon, LogoutIcon, PencilIcon, PlusIcon, SearchIcon, SidebarIcon, TrashIcon, UserIcon } from "./Icons";
import { useSession } from "./Session";
import { useConversations } from "./chat/Conversations";
import { IconButton } from "./chat/IconButton";
import { Badge, Button, cx } from "./ui";

function HealthDot() {
  const [health, setHealth] = useState<{ status: string; components?: Component[] } | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      api.health().then((h) => {
        if (alive) setHealth(h);
      });
    check();
    const t = setInterval(check, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  // Citizens see only whether the required parts work; the full per-component list stays in the tooltip.
  const state = serviceState(health);
  const tone = state === "working" ? "bg-ok" : state === "problems" ? "bg-bad" : "bg-muted";
  const detail = componentDetail(health?.components);
  return (
    <span className="inline-flex items-center" title={detail ? SERVICE_LABEL[state] + "\n" + detail : SERVICE_LABEL[state]}>
      <span aria-hidden="true" className={cx("h-2.5 w-2.5 rounded-full", tone)} />
      <span className="sr-only">{SERVICE_LABEL[state]}</span>
    </span>
  );
}

function ChatRow({
  chat,
  active,
  editing,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onStartRename,
  onRename,
  onCancelRename,
  onDelete,
  onNavigate,
}: {
  chat: ConversationOut;
  active: boolean;
  editing: boolean;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onStartRename: () => void;
  onRename: (title: string) => void;
  onCancelRename: () => void;
  onDelete: () => void;
  onNavigate: () => void;
}) {
  const [value, setValue] = useState(chat.title);
  const renameId = useId();
  const wrap = useRef<HTMLLIElement>(null);
  const urdu = isArabicScript(chat.title);

  useEffect(() => {
    if (editing) setValue(chat.title);
  }, [editing, chat.title]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) onCloseMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseMenu();
        wrap.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen, onCloseMenu]);

  if (editing) {
    return (
      <li className="px-1">
        <label className="sr-only" htmlFor={renameId}>
          Chat name
        </label>
        <input
          id={renameId}
          autoFocus
          value={value}
          maxLength={120}
          dir="auto"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => onRename(value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onRename(value);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              onCancelRename();
            }
          }}
          className="min-h-11 w-full rounded-lg border border-accent bg-surface px-3 text-fg"
        />
      </li>
    );
  }

  return (
    <li ref={wrap} className="group/row relative">
      <Link
        href={`/?c=${encodeURIComponent(chat.id)}`}
        title={chat.title}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
        className={cx(
          "flex min-h-11 items-center rounded-lg py-2 ps-3 pe-11 hover:bg-surface",
          active && "bg-surface font-medium",
        )}
      >
        <span dir="auto" lang={urdu ? "ur" : undefined} className="ui-ur line-clamp-2 break-words">
          {chat.title}
        </span>
      </Link>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`Options for ${chat.title}`}
        onClick={onToggleMenu}
        className={cx(
          "absolute end-1 top-1 inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg focus-visible:opacity-100",
          "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100",
          menuOpen && "!opacity-100 bg-surface-2 text-fg",
        )}
      >
        <DotsIcon size={18} />
      </button>
      {menuOpen && (
        <div
          role="menu"
          aria-label={`Actions for ${chat.title}`}
          className="anim-pop absolute end-1 top-full z-30 mt-1 w-44 rounded-xl border border-border bg-surface p-1 shadow-pop"
        >
          <button
            type="button"
            role="menuitem"
            autoFocus
            onClick={() => {
              onCloseMenu();
              onStartRename();
            }}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-start hover:bg-surface-2"
          >
            <PencilIcon size={18} /> Rename
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onDelete();
            }}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-start text-bad hover:bg-bad/10"
          >
            <TrashIcon size={18} /> Delete
          </button>
        </div>
      )}
    </li>
  );
}

function ChatList({ onNavigate }: { onNavigate: () => void }) {
  const { items, status, hasMore, activeId, rename, remove, loadMore, refresh } = useConversations();
  const [query, setQuery] = useState("");
  const searchId = useId();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ConversationOut | null>(null);
  // Server-side search: the loaded list only holds the newest chats, so a typed query asks the API.
  // While that request is in flight the loaded chats are filtered instantly; the server result wins.
  const [found, setFound] = useState<{ q: string; items: ConversationOut[]; cursor: string | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);
  const trimmed = query.trim();
  useEffect(() => {
    const seq = ++searchSeq.current;
    if (!trimmed) {
      setFound(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .listConversations({ q: trimmed, limit: 50 })
        .then((page) => {
          if (seq !== searchSeq.current) return;
          setFound({ q: trimmed, items: page.items, cursor: page.next_cursor });
        })
        .catch(() => {
          // keep the instant filter of the loaded chats
        })
        .finally(() => {
          if (seq === searchSeq.current) setSearching(false);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [trimmed]);
  const loadMoreFound = async () => {
    const cur = found;
    if (!cur?.cursor) return;
    const seq = searchSeq.current;
    try {
      const page = await api.listConversations({ q: cur.q, limit: 50, cursor: cur.cursor });
      if (seq !== searchSeq.current) return;
      setFound((f) => {
        if (!f || f.q !== cur.q) return f;
        const seen = new Set(f.items.map((x) => x.id));
        return { ...f, items: [...f.items, ...page.items.filter((x) => !seen.has(x.id))], cursor: page.next_cursor };
      });
    } catch {
      // the button stays; try again
    }
  };
  const serverResult = trimmed && found && found.q === trimmed ? found : null;
  const filtered = useMemo(() => {
    if (!trimmed) return items;
    if (serverResult) return serverResult.items;
    const q = trimmed.toLowerCase();
    return items.filter((c) => c.title.toLowerCase().includes(q));
  }, [items, trimmed, serverResult]);
  // `now` is read when the list changes, so a tab left open overnight regroups on the next update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => groupByDate(filtered, new Date()), [filtered]);

  return (
    <>
      <div className="px-3 pb-2">
        <div className="relative">
          <SearchIcon size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
          <label htmlFor={searchId} className="sr-only">
            Search chats
          </label>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats"
            autoComplete="off"
            className="min-h-11 w-full rounded-lg border border-border bg-surface ps-10 pe-3 text-fg placeholder:text-muted"
          />
        </div>
      </div>

      <nav aria-label="Chats" aria-busy={searching || undefined} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {status === "loading" ? (
          <ul aria-label="Loading chats" className="flex flex-col gap-1.5 px-1 pt-2">
            {[70, 90, 55, 80, 65, 85].map((w, i) => (
              <li key={i} className="skeleton h-9" style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }} />
            ))}
          </ul>
        ) : status === "error" && items.length === 0 ? (
          <div className="px-3 py-4 text-sm text-muted">
            <p>Could not load your chats.</p>
            <Button size="sm" className="mt-2" onClick={() => void refresh()}>
              Retry
            </Button>
          </div>
        ) : groups.length === 0 ? (
          <p className="px-3 py-4 text-sm text-muted">
            {trimmed ? (searching ? "Searching…" : "No chats match your search.") : "Your chats will appear here."}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.label} aria-label={g.label} className="mb-2">
              <h2 className="px-3 pb-1 pt-3 text-sm font-medium text-muted">{g.label}</h2>
              <ul className="flex flex-col gap-0.5">
                {g.items.map((c) => (
                  <ChatRow
                    key={c.id}
                    chat={c}
                    active={c.id === activeId}
                    editing={editing === c.id}
                    menuOpen={menuFor === c.id}
                    onToggleMenu={() => setMenuFor((m) => (m === c.id ? null : c.id))}
                    onCloseMenu={() => setMenuFor((m) => (m === c.id ? null : m))}
                    onStartRename={() => setEditing(c.id)}
                    onRename={(t) => {
                      setEditing(null);
                      void rename(c.id, t);
                    }}
                    onCancelRename={() => setEditing(null)}
                    onDelete={() => setDeleting(c)}
                    onNavigate={onNavigate}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        {trimmed && searching && groups.length > 0 && <p className="px-3 py-1 text-sm text-muted">Searching…</p>}
        {!trimmed && hasMore && (
          <Button variant="ghost" size="sm" className="mx-2 mt-1" onClick={() => void loadMore()}>
            Show more
          </Button>
        )}
        {serverResult?.cursor && (
          <Button variant="ghost" size="sm" className="mx-2 mt-1" onClick={() => void loadMoreFound()}>
            Show more
          </Button>
        )}
      </nav>

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this chat?"
        footer={
          <>
            <Button onClick={() => setDeleting(null)} autoFocus>
              Keep it
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const c = deleting;
                setDeleting(null);
                if (c) void remove(c.id);
              }}
            >
              Delete chat
            </Button>
          </>
        }
      >
        <p>
          <span dir="auto" className="font-medium">
            {deleting?.title}
          </span>{" "}
          and its messages will be deleted for good. This cannot be undone.
        </p>
      </Dialog>
    </>
  );
}

function AccountMenu({ onOpenSettings, onNavigate }: { onOpenSettings: () => void; onNavigate: () => void }) {
  const { user, isGuest, isAdmin, logout } = useSession();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const name = isGuest ? "Guest" : user?.display_name || user?.email || "Account";
  const initial = (name.trim()[0] ?? "?").toUpperCase();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        wrap.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const item = "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-start hover:bg-surface-2";
  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-start hover:bg-surface"
      >
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-medium text-accent-fg">
          {isGuest ? <UserIcon size={18} /> : initial}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {isGuest && <span className="block truncate text-sm text-muted">Chats stay on this browser</span>}
        </span>
        <ChevronDownIcon size={18} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Account"
          className="anim-pop absolute inset-x-0 bottom-full z-30 mb-2 rounded-xl border border-border bg-surface p-1 shadow-pop"
        >
          {user && !isGuest && (
            <p className="truncate px-3 py-2 text-sm text-muted">
              {user.email}
              {isAdmin && (
                <>
                  {" "}
                  <Badge tone="info">admin</Badge>
                </>
              )}
            </p>
          )}
          <button
            type="button"
            role="menuitem"
            autoFocus
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
            className={item}
          >
            <GearIcon size={18} /> Settings
          </button>
          {isGuest ? (
            <>
              <Link role="menuitem" href="/login" onClick={onNavigate} className={item}>
                <UserIcon size={18} /> Sign in
              </Link>
              <Link role="menuitem" href="/signup" onClick={onNavigate} className={item}>
                <PlusIcon size={18} /> Create account
              </Link>
            </>
          ) : (
            <button type="button" role="menuitem" onClick={() => void logout()} className={item}>
              <LogoutIcon size={18} /> Sign out
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const NAV = [
  { href: "/documents", label: "Documents", Icon: FileIcon },
  { href: "/evaluation", label: "Evaluation", Icon: ClipboardCheckIcon },
  { href: "/metrics", label: "Metrics", Icon: ChartIcon },
];

/** Everything inside the sidebar; the shell decides whether it sits in a column or a drawer. */
export function SidebarContent({
  onNavigate,
  onOpenSettings,
  onCollapse,
  onClose,
}: {
  onNavigate: () => void;
  onOpenSettings: () => void;
  /** Desktop: hide the column. */
  onCollapse?: () => void;
  /** Mobile: close the drawer. */
  onClose?: () => void;
}) {
  const pathname = usePathname();
  const { newChat } = useConversations();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-3">
        <Link href="/" onClick={onNavigate} className="flex min-w-0 items-center gap-2.5 rounded-lg py-1">
          <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg">
            <span lang="ur" className="ui-ur text-lg font-bold" style={{ lineHeight: 1 }}>
              خ
            </span>
          </span>
          <span className="min-w-0">
            <span className="block truncate font-semibold leading-tight">Citizen Services</span>
            <span lang="ur" className="ui-ur block truncate text-sm text-muted" style={{ lineHeight: 1.3 }}>
              شہری خدمات
            </span>
          </span>
        </Link>
        {onCollapse && (
          <IconButton label="Close sidebar" onClick={onCollapse}>
            <SidebarIcon size={20} />
          </IconButton>
        )}
        {onClose && (
          <IconButton label="Close menu" onClick={onClose} className="h-11 w-11">
            <CloseIcon size={20} />
          </IconButton>
        )}
      </div>

      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={newChat}
          title="New chat (Ctrl+Shift+O)"
          className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-surface-2"
        >
          <PlusIcon size={18} /> New chat
        </button>
      </div>

      <ChatList onNavigate={onNavigate} />

      <div className="border-t border-border px-3 py-2">
        <nav aria-label="Main" className="mb-1 flex flex-col">
          {NAV.map(({ href, label, Icon }) => {
            const active = pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-surface",
                  active ? "bg-surface font-medium" : "text-muted hover:text-fg",
                )}
              >
                <Icon size={18} /> {label}
              </Link>
            );
          })}
        </nav>
        <AccountMenu onOpenSettings={onOpenSettings} onNavigate={onNavigate} />
        <div className="mt-1 flex items-center gap-2 px-2 pb-1 text-sm text-muted">
          <HealthDot />
          <span>Service status</span>
          {USE_MOCKS && <Badge tone="warn">Mock data</Badge>}
        </div>
      </div>
    </div>
  );
}
