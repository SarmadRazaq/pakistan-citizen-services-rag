"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { api } from "@/lib/client";
import { JURISDICTION_LABEL, LANGUAGE_LABEL, SCOPE_OPTIONS, formatDate } from "@/lib/labels";
import { ApiError } from "@/lib/problem";
import { formatBytes } from "@/lib/text";
import type { DocumentOut, Scope } from "@/lib/types";

import { Dialog } from "../Dialog";
import { ChatIcon } from "../Icons";
import { useSession } from "../Session";
import { useToast } from "../Toast";
import { Button, ProblemAlert, ScopeBadge, Spinner, StatusBadge, cx } from "../ui";
import { EditDialog } from "./EditDialog";
import { UploadPanel } from "./UploadPanel";

function inScope(d: DocumentOut, scope: Scope): boolean {
  return scope === "all" || (scope === "public" ? d.visibility === "public" : d.visibility === "private");
}

export function DocumentsView() {
  const { isAdmin, isGuest } = useSession();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const linkedId = params.get("doc");

  const [scope, setScope] = useState<Scope>("all");
  const [items, setItems] = useState<DocumentOut[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [editing, setEditing] = useState<DocumentOut | null>(null);
  const [deleting, setDeleting] = useState<DocumentOut | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const rows = useRef(new Map<string, HTMLTableRowElement>());

  const load = useCallback(async (s: Scope) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.listDocuments({ scope: s });
      setItems(page.items);
      setCursor(page.next_cursor ?? null);
    } catch (err) {
      setItems([]);
      setError(err instanceof ApiError ? err : null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(scope);
  }, [scope, load]);

  // A duplicate toast links here with ?doc=<id>: show All, then highlight and scroll to the row.
  const scrolledFor = useRef<string | null>(null);
  const fetchedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!linkedId) return;
    scrolledFor.current = null;
    fetchedFor.current = null;
    setScope("all");
    setHighlight(linkedId);
  }, [linkedId]);

  useEffect(() => {
    if (!highlight || loading || scrolledFor.current === highlight) return;
    const row = rows.current.get(highlight);
    if (row) {
      scrolledFor.current = highlight;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.focus({ preventScroll: true });
      return;
    }
    if (fetchedFor.current === highlight) return;
    fetchedFor.current = highlight;
    // Not on the first page: fetch it directly and pin it on top.
    api
      .getDocument(highlight)
      .then((d) => setItems((xs) => (xs.some((x) => x.id === d.id) ? xs : [d, ...xs])))
      .catch(() => toast({ tone: "warn", title: "Document not found", detail: "It may have been deleted. Refresh the list." }));
  }, [highlight, loading, items, toast]);

  const upsert = useCallback(
    (doc: DocumentOut) => {
      setItems((xs) => {
        const i = xs.findIndex((x) => x.id === doc.id);
        if (i >= 0) return xs.map((x) => (x.id === doc.id ? doc : x));
        return inScope(doc, scope) ? [doc, ...xs] : xs;
      });
    },
    [scope],
  );

  const confirmDelete = async () => {
    const doc = deleting;
    if (!doc) return;
    setDeleting(null);
    const snapshot = items;
    setItems((xs) => xs.filter((x) => x.id !== doc.id)); // optimistic: the row goes immediately
    try {
      await api.deleteDocument(doc.id);
      toast({ tone: "ok", title: "Document deleted", detail: `${doc.file_name} was removed from search.` });
    } catch (err) {
      setItems(snapshot);
      const e = err instanceof ApiError ? err : null;
      toast({ tone: "bad", title: e?.title ?? "Could not delete the document", detail: e?.detail ?? "Try again." });
    }
  };

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api.listDocuments({ scope, cursor });
      setItems((xs) => [...xs, ...page.items.filter((d) => !xs.some((x) => x.id === d.id))]);
      setCursor(page.next_cursor ?? null);
    } catch (err) {
      if (err instanceof ApiError) toast({ tone: "bad", title: err.title, detail: err.detail });
    } finally {
      setLoadingMore(false);
    }
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = SCOPE_OPTIONS.length;
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % n;
    else if (e.key === "ArrowLeft") next = (i - 1 + n) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next < 0) return;
    e.preventDefault();
    tabs.current[next]?.focus();
    setScope(SCOPE_OPTIONS[next].value);
  };

  const canModify = (d: DocumentOut) => d.visibility === "private" || isAdmin;

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-10 px-4 py-6 xl:flex-row xl:items-start">
      <div className="xl:w-[380px] xl:shrink-0">
        <UploadPanel isAdmin={isAdmin} onDocument={upsert} />
      </div>

      <section aria-labelledby="docs-heading" className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="docs-heading" className="text-2xl font-bold">
            Documents
          </h1>
          <Button variant="secondary" size="sm" onClick={() => void load(scope)} disabled={loading}>
            Refresh the list
          </Button>
        </div>
        {isGuest && (
          <p className="mt-2 max-w-[68ch] text-muted">
            Documents you upload are tied to this browser until you{" "}
            <Link href="/signup" className="text-accent underline underline-offset-4">
              create an account
            </Link>
            .
          </p>
        )}

        <div role="tablist" aria-label="Document scope" className="mt-4 flex gap-5 border-b border-border">
          {SCOPE_OPTIONS.map((o, i) => {
            const selected = scope === o.value;
            return (
              <button
                key={o.value}
                ref={(el) => {
                  tabs.current[i] = el;
                }}
                role="tab"
                id={`tab-${o.value}`}
                type="button"
                aria-selected={selected}
                aria-controls="docs-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => {
                  setScope(o.value);
                  if (linkedId) router.replace("/documents");
                }}
                onKeyDown={(e) => onTabKey(e, i)}
                className={cx(
                  "-mb-px min-h-11 border-b-[3px] py-1",
                  selected ? "border-accent font-bold text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {o.label}
              </button>
            );
          })}
        </div>

        <div id="docs-panel" role="tabpanel" aria-labelledby={`tab-${scope}`} className="mt-3">
          <p className="sr-only" aria-live="polite">
            {loading ? "Loading documents" : `${items.length} documents`}
          </p>
          {error ? (
            <ProblemAlert error={error} />
          ) : loading ? (
            <p className="py-6 text-muted">
              <Spinner small label="Loading documents…" />
            </p>
          ) : items.length === 0 ? (
            <p className="py-6 text-muted">
              {scope === "mine" ? "You have not uploaded any documents yet." : "There are no documents here yet."}
            </p>
          ) : (
            <table className="w-full border-collapse">
              <caption className="sr-only">Documents you can read, {SCOPE_OPTIONS.find((o) => o.value === scope)?.label}</caption>
              <thead>
                <tr className="border-b border-border text-start text-sm text-muted">
                  <th scope="col" className="py-2 pe-3 text-start font-normal">
                    Document
                  </th>
                  <th scope="col" className="py-2 text-start font-normal">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => {
                  const about = [
                    d.agency,
                    d.jurisdiction ? JURISDICTION_LABEL[d.jurisdiction] : null,
                    d.topic,
                    d.effective_date ? formatDate(d.effective_date) : null,
                  ].filter(Boolean);
                  const file = [
                    `version ${d.version}`,
                    d.chunk_count != null ? `${d.chunk_count} passages` : null,
                    d.language ? LANGUAGE_LABEL[d.language] : null,
                    d.is_ocr ? "scanned" : null,
                    formatBytes(d.size_bytes),
                  ].filter(Boolean);
                  return (
                    <tr
                      key={d.id}
                      ref={(el) => {
                        if (el) rows.current.set(d.id, el);
                        else rows.current.delete(d.id);
                      }}
                      tabIndex={highlight === d.id ? -1 : undefined}
                      className={cx(
                        "border-b border-border align-top",
                        highlight === d.id && "bg-accent-tint outline-2 outline-accent",
                      )}
                    >
                      <td className="py-3 pe-3">
                        <p className="flex flex-wrap items-center gap-2">
                          <ScopeBadge scope={d.visibility} />
                          <span className="font-bold [overflow-wrap:anywhere]" dir="auto">
                            {d.file_name}
                          </span>
                        </p>
                        {d.title && (
                          <p className="mt-0.5" dir="auto" lang={d.language === "ur" ? "ur" : undefined}>
                            {d.title}
                          </p>
                        )}
                        {d.error && <p className="mt-0.5 text-bad">{d.error}</p>}
                        {about.length > 0 && <p className="mt-0.5 text-sm text-muted">{about.join(", ")}</p>}
                        <p className="text-sm text-muted">{file.join(", ")}</p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                          {d.source_url && (
                            <a
                              href={d.source_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-accent underline underline-offset-4"
                            >
                              Open the original<span className="sr-only"> (opens in a new tab)</span>
                            </a>
                          )}
                          {d.status === "READY" && (
                            <Link
                              href={`/?doc=${encodeURIComponent(d.id)}`}
                              aria-label={`Ask about ${d.file_name}`}
                              className="inline-flex min-h-9 items-center gap-1 text-accent underline underline-offset-4"
                            >
                              <ChatIcon size={16} />
                              Ask about this document
                            </Link>
                          )}
                          {canModify(d) && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditing(d)}
                                aria-label={`Edit ${d.file_name}`}
                                className="min-h-9 text-accent underline underline-offset-4"
                              >
                                Edit details
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleting(d)}
                                aria-label={`Delete ${d.file_name}`}
                                disabled={d.status === "DELETING"}
                                className="min-h-9 text-bad underline underline-offset-4 disabled:opacity-60"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </p>
                      </td>
                      <td className="py-3">
                        <StatusBadge status={d.status} />
                        {d.progress && d.status !== "READY" && (
                          <p className="mt-0.5 text-sm text-muted">
                            {d.progress.pages_done} of {d.progress.pages_total} pages
                          </p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {cursor && !loading && (
            <div className="mt-3">
              <Button onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? <Spinner small label="Loading…" /> : "Show more documents"}
              </Button>
            </div>
          )}
        </div>
      </section>

      <EditDialog doc={editing} onClose={() => setEditing(null)} onSaved={upsert} />

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this document?"
        footer={
          <>
            <Button onClick={() => setDeleting(null)} autoFocus>
              Keep it
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              Delete document
            </Button>
          </>
        }
      >
        {deleting && (
          <div>
            <p className="break-all font-bold" dir="auto">
              {deleting.file_name}
            </p>
            <p className="mt-2 text-fg">
              The document and {deleting.chunk_count != null ? `all ${deleting.chunk_count} of its passages` : "all of its passages"}{" "}
              are removed from search. Answers will no longer cite it. This cannot be undone.
            </p>
            {deleting.visibility === "public" && (
              <p className="mt-2 font-bold text-bad">This is an official document: it disappears for every user.</p>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
