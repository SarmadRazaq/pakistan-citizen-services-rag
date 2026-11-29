"use client";

import { useCallback, useEffect, useId, useState } from "react";

import { api } from "@/lib/client";
import { VOICE_OPTIONS } from "@/lib/labels";
import { ApiError } from "@/lib/problem";
import { useMemorySetting, useVoiceSetting } from "@/lib/settings";
import type { MemoryOut, VoiceName } from "@/lib/types";

import { Dialog } from "./Dialog";
import { TrashIcon } from "./Icons";
import { useConversations } from "./chat/Conversations";
import { IconButton } from "./chat/IconButton";
import { useToast } from "./Toast";
import { Button, ProblemAlert, cx } from "./ui";

type Tab = "memory" | "voice" | "data";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "memory", label: "Memory" },
  { id: "voice", label: "Voice" },
  { id: "data", label: "Data" },
];

function Switch({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; id: string }) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border",
        checked ? "border-accent bg-accent" : "border-control bg-surface-2",
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "inline-block h-5 w-5 rounded-full transition-transform duration-200",
          checked ? "translate-x-6 bg-accent-fg" : "translate-x-1 bg-control",
        )}
        style={{ transitionTimingFunction: "var(--ease)" }}
      />
    </button>
  );
}

function MemoryTab() {
  const [enabled, setEnabled] = useMemorySetting();
  const toast = useToast();
  const [items, setItems] = useState<MemoryOut[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const ids = { sw: useId(), add: useId() };

  const load = useCallback(async () => {
    try {
      setItems((await api.listMemories()).items);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) setError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const fail = (err: unknown, title: string) =>
    toast({ tone: "bad", title, detail: err instanceof ApiError ? err.detail || err.title : undefined });

  const add = async () => {
    const content = draft.trim();
    if (!content || adding) return;
    setAdding(true);
    try {
      const m = await api.addMemory(content);
      setItems((xs) => [m, ...(xs ?? [])]);
      setDraft("");
    } catch (err) {
      fail(err, "Could not save the memory");
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: string) => {
    const before = items;
    setItems((xs) => xs?.filter((m) => m.id !== id) ?? null);
    try {
      await api.deleteMemory(id);
    } catch (err) {
      setItems(before);
      fail(err, "Could not delete the memory");
    }
  };

  const clear = async () => {
    try {
      await api.clearMemories();
      setItems([]);
      setConfirmClear(false);
    } catch (err) {
      fail(err, "Could not clear your memories");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <label htmlFor={ids.sw} className="font-medium">
            Use memory
          </label>
          <p className="mt-0.5 max-w-[48ch] text-sm text-muted">
            When on, short facts you tell the helpdesk about yourself (for example your city) are remembered and used to
            tailor later answers. Turn it off to stop using and saving them.
          </p>
        </div>
        <Switch id={ids.sw} checked={enabled} onChange={setEnabled} label="Use memory" />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        className="flex gap-2"
      >
        <label htmlFor={ids.add} className="sr-only">
          Add a memory
        </label>
        <input
          id={ids.add}
          value={draft}
          maxLength={200}
          dir="auto"
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add something to remember, e.g. I live in Karachi"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-control bg-surface px-3 text-fg placeholder:text-muted"
        />
        <Button type="submit" variant="primary" disabled={!draft.trim() || adding}>
          Add
        </Button>
      </form>

      {error ? (
        <ProblemAlert error={error} />
      ) : items === null ? (
        <ul aria-label="Loading memories" className="flex flex-col gap-2">
          {[0, 1].map((i) => (
            <li key={i} className="skeleton h-11" />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-muted">Nothing remembered yet.</p>
      ) : (
        <>
          <ul aria-label="Saved memories" className="flex max-h-64 flex-col overflow-y-auto rounded-lg border border-border">
            {items.map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-t border-border px-3 py-1.5 first:border-t-0">
                <span dir="auto" className="min-w-0 flex-1 break-words">
                  {m.content}
                </span>
                <span className="shrink-0 text-sm text-muted">{m.source === "manual" ? "Added by you" : "Learned"}</span>
                <IconButton label={`Delete memory: ${m.content}`} onClick={() => void remove(m.id)}>
                  <TrashIcon size={18} />
                </IconButton>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-3">
            {confirmClear ? (
              <>
                <p className="text-sm">Delete all {items.length} memories?</p>
                <span className="flex gap-2">
                  <Button size="sm" onClick={() => setConfirmClear(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void clear()}>
                    Clear all
                  </Button>
                </span>
              </>
            ) : (
              <Button size="sm" variant="dangerOutline" onClick={() => setConfirmClear(true)}>
                Clear all
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function VoiceTab() {
  const [voice, setVoice] = useVoiceSetting();
  return (
    <fieldset>
      <legend className="font-medium">Read-aloud voice</legend>
      <p className="mt-0.5 text-sm text-muted">Used when you press the speaker button under an answer.</p>
      <div role="radiogroup" aria-label="Read-aloud voice" className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {VOICE_OPTIONS.map((v) => {
          const checked = voice === v.value;
          return (
            <label
              key={v.value}
              className={cx(
                "flex min-h-11 cursor-pointer items-center justify-center rounded-lg border px-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--focus)]",
                checked ? "border-accent bg-accent-tint font-medium text-accent" : "border-border text-fg hover:bg-surface-2",
              )}
            >
              <input
                type="radio"
                name="voice"
                value={v.value}
                checked={checked}
                onChange={() => setVoice(v.value as VoiceName)}
                className="sr-only"
              />
              {v.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function DataTab({ onDone }: { onDone: () => void }) {
  const { items, removeAll } = useConversations();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[56ch] text-muted">
        Your chats are saved to your account so you can come back to them. They are private to you and deleted with the
        account.
      </p>
      <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
        <div>
          <p className="font-medium">Delete all chats</p>
          <p className="mt-0.5 text-sm text-muted">
            Removes {items.length === 1 ? "your 1 saved chat" : `all ${items.length} saved chats`} for good. This cannot be undone.
          </p>
        </div>
        {confirm ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await removeAll();
                  onDone();
                } catch {
                  // the provider already showed the error
                } finally {
                  setBusy(false);
                  setConfirm(false);
                }
              }}
            >
              Yes, delete everything
            </Button>
          </div>
        ) : (
          <div>
            <Button variant="dangerOutline" disabled={items.length === 0} onClick={() => setConfirm(true)}>
              Delete all chats
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("memory");
  const tabsId = useId();

  return (
    <Dialog open={open} onClose={onClose} title="Settings" className="w-[min(40rem,calc(100vw-2rem))]">
      <div role="tablist" aria-label="Settings sections" className="-mt-1 mb-4 flex gap-1 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${tabsId}-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${tabsId}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => {
              const i = TABS.findIndex((x) => x.id === tab);
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
                setTab(next.id);
                document.getElementById(`${tabsId}-${next.id}`)?.focus();
              }
            }}
            className={cx(
              "-mb-px min-h-11 border-b-2 px-4",
              tab === t.id ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="max-h-[65dvh] overflow-y-auto pe-1">
        {tab === "memory" && <MemoryTab />}
        {tab === "voice" && <VoiceTab />}
        {tab === "data" && <DataTab onDone={onClose} />}
      </div>
      <div className="mt-5 flex justify-end">
        <Button onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
