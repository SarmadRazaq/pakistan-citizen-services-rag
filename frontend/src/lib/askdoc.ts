// "Ask about this document": the pure rules for the one Document a chat can be pinned to.
import type { AskRequest, Scope } from "./types";

/** The Document the chat is pinned to. The name is for display only; the id is what is sent. */
export type SelectedDoc = { id: string; name: string };

/** Search scope and Document filter for an ask. A pinned Document is searched across all
 *  Documents the user can read, so the chosen one (mine or official) is never excluded by scope. */
export function docFilter(doc: SelectedDoc | null, scope: Scope): Pick<AskRequest, "scope" | "doc_ids"> {
  return doc ? { scope: "all", doc_ids: [doc.id] } : { scope, doc_ids: null };
}

/** The ?doc=<id> link from the Documents page; anything else is ignored. The id is only ever
 *  looked up on the server, never trusted for display. */
export function docParam(value: string | null): string | null {
  const v = value?.trim() ?? "";
  return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}
