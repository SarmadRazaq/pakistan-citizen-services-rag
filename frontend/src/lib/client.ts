// Browser-side API client. Every call goes to the same-origin BFF proxy (/api/...), which adds the
// JWT from the httpOnly cookie. With NEXT_PUBLIC_USE_MOCKS=1 the typed mocks answer instead.
import { USE_MOCKS } from "./config";
import { mockApi } from "./mocks";
import { ApiError, toProblem } from "./problem";
import { createSseParser, toStreamEvent } from "./sse";
import type {
  AskRequest,
  AskResponse,
  ConversationDetail,
  ConversationOut,
  ConversationPage,
  DocumentMetadata,
  DocumentOut,
  DocumentPage,
  EvalQuestionList,
  EvalRunDetail,
  EvalRunList,
  HealthResponse,
  Jurisdiction,
  MemoryOut,
  MetricsSummary,
  Scope,
  SignupRequest,
  StreamEvent,
  UserOut,
  Visibility,
  VoiceName,
} from "./types";

export type UploadOptions = {
  visibility: Visibility;
  title?: string;
  agency?: string;
  jurisdiction?: Jurisdiction;
  topic?: string;
  effective_date?: string;
};

export type MetricsWindow = MetricsSummary["window"];

export type ListOptions = { scope: Scope; cursor?: string | null; limit?: number };

export interface Api {
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  signup(body: SignupRequest): Promise<UserOut>;
  me(): Promise<UserOut>;
  health(): Promise<HealthResponse | { status: "unreachable"; version: string; components: [] }>;
  listDocuments(opts: ListOptions): Promise<DocumentPage>;
  getDocument(id: string): Promise<DocumentOut>;
  uploadDocument(file: File, opts: UploadOptions): Promise<DocumentOut>;
  patchDocument(id: string, body: DocumentMetadata): Promise<DocumentOut>;
  deleteDocument(id: string): Promise<void>;
  ask(body: AskRequest): Promise<AskResponse>;
  /**
   * POST /ask/stream. Yields parsed events until `final` or `error`. Failures before the stream
   * opens (401, 404, 422, 429) throw an ApiError; aborting through `signal` throws an AbortError.
   */
  askStream(body: AskRequest, signal?: AbortSignal, onActivity?: () => void): AsyncGenerator<StreamEvent, void, void>;
  feedback(requestId: string, rating: "up" | "down", comment?: string): Promise<void>;
  metrics(window: MetricsWindow): Promise<MetricsSummary>;

  /** Saved evaluation results (read-only). */
  evalRuns(): Promise<EvalRunList>;
  evalRun(name: string): Promise<EvalRunDetail>;
  evalQuestions(name: string, config: string): Promise<EvalQuestionList>;

  listConversations(opts?: { limit?: number; cursor?: string | null; q?: string }): Promise<ConversationPage>;
  getConversation(id: string): Promise<ConversationDetail>;
  renameConversation(id: string, title: string): Promise<ConversationOut>;
  deleteConversation(id: string): Promise<void>;
  deleteAllConversations(): Promise<void>;

  listMemories(): Promise<{ items: MemoryOut[] }>;
  addMemory(content: string): Promise<MemoryOut>;
  deleteMemory(id: string): Promise<void>;
  clearMemories(): Promise<void>;

  transcribe(audio: Blob, language?: "en" | "ur"): Promise<{ text: string }>;
  speech(text: string, voice: VoiceName): Promise<Blob>;
}

/** Same format the backend accepts (`^[A-Za-z0-9._-]{1,64}$`); works outside secure contexts too. */
export function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // not a secure context: fall through
    }
  }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function networkError(requestId: string): ApiError {
  return new ApiError(
    toProblem(0, { code: "network_error", title: "Network error", detail: "Could not reach the app server." }),
    requestId,
  );
}

/** fetch through the proxy; a non-2xx answer becomes an ApiError. `accept` defaults to JSON. */
async function send(path: string, init: RequestInit = {}, accept = "application/json"): Promise<Response> {
  const requestId = newRequestId();
  const headers = new Headers(init.headers);
  headers.set("x-request-id", requestId);
  if (!headers.has("accept")) headers.set("accept", accept);
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw networkError(requestId);
  }
  if (!res.ok) {
    const rid = res.headers.get("x-request-id") ?? requestId;
    throw new ApiError(toProblem(res.status, await parseBody(res), rid), rid);
  }
  return res;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await send(path, init);
  return (res.status === 204 ? null : await parseBody(res)) as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function* realAskStream(
  body: AskRequest,
  signal?: AbortSignal,
  onActivity?: () => void,
): AsyncGenerator<StreamEvent, void, void> {
  const res = await send("ask/stream", { ...json("POST", body), signal }, "text/event-stream");
  if (!res.body) throw networkError(res.headers.get("x-request-id") ?? "");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      onActivity?.(); // any bytes count, including the server's `: ping` keep-alives
      const frames = done ? parser.flush() : parser.feed(decoder.decode(value, { stream: true }));
      for (const frame of frames) {
        const ev = toStreamEvent(frame);
        if (!ev) continue;
        yield ev;
        if (ev.type === "final" || ev.type === "error") return;
      }
      if (done) return;
    }
  } finally {
    // Leaving early (stop button, an error) must close the connection so the server stops work.
    void reader.cancel().catch(() => {});
  }
}

const realApi: Api = {
  async login(email, password) {
    await request("auth/login", json("POST", { email, password }));
  },
  async logout() {
    await request("auth/logout", { method: "POST" });
  },
  signup: (body) => request<UserOut>("auth/signup", json("POST", body)),
  me: () => request<UserOut>("auth/me"),
  async health() {
    try {
      const res = await fetch("/api/health/ready", { cache: "no-store" });
      const body = (await parseBody(res)) as HealthResponse | null;
      if (body && typeof body === "object" && "status" in body && "components" in body) return body;
    } catch {
      // fall through
    }
    return { status: "unreachable", version: "?", components: [] };
  },
  listDocuments({ scope, cursor, limit = 50 }) {
    const q = new URLSearchParams({ scope, limit: String(limit) });
    if (cursor) q.set("cursor", cursor);
    return request<DocumentPage>(`documents?${q}`);
  },
  getDocument: (id) => request<DocumentOut>(`documents/${encodeURIComponent(id)}`),
  uploadDocument(file, opts) {
    const form = new FormData();
    form.set("file", file, file.name);
    form.set("visibility", opts.visibility);
    for (const key of ["title", "agency", "jurisdiction", "topic", "effective_date"] as const) {
      const value = opts[key];
      if (value) form.set(key, value);
    }
    // No content-type header: the browser sets the multipart boundary.
    return request<DocumentOut>("documents", { method: "POST", body: form });
  },
  patchDocument: (id, body) => request<DocumentOut>(`documents/${encodeURIComponent(id)}`, json("PATCH", body)),
  async deleteDocument(id) {
    await request(`documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  ask: (body) => request<AskResponse>("ask", json("POST", body)),
  askStream: realAskStream,
  async feedback(requestId, rating, comment) {
    await request("feedback", json("POST", { request_id: requestId, rating, comment: comment ?? null }));
  },
  metrics: (window) => request<MetricsSummary>(`metrics/summary?window=${window}`),

  evalRuns: () => request<EvalRunList>("evals/runs"),
  evalRun: (name) => request<EvalRunDetail>(`evals/runs/${encodeURIComponent(name)}`),
  evalQuestions: (name, config) =>
    request<EvalQuestionList>(`evals/runs/${encodeURIComponent(name)}/questions?config=${encodeURIComponent(config)}`),

  listConversations({ limit = 50, cursor, q } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (q?.trim()) params.set("q", q.trim());
    if (cursor) params.set("cursor", cursor);
    return request<ConversationPage>(`conversations?${params}`);
  },
  getConversation: (id) => request<ConversationDetail>(`conversations/${encodeURIComponent(id)}`),
  renameConversation: (id, title) => request<ConversationOut>(`conversations/${encodeURIComponent(id)}`, json("PATCH", { title })),
  async deleteConversation(id) {
    await request(`conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async deleteAllConversations() {
    await request("conversations", { method: "DELETE" });
  },

  listMemories: () => request<{ items: MemoryOut[] }>("memories"),
  addMemory: (content) => request<MemoryOut>("memories", json("POST", { content })),
  async deleteMemory(id) {
    await request(`memories/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async clearMemories() {
    await request("memories", { method: "DELETE" });
  },

  transcribe(audio, language) {
    const form = new FormData();
    const ext = audio.type.includes("ogg") ? "ogg" : audio.type.includes("mp4") ? "mp4" : audio.type.includes("wav") ? "wav" : "webm";
    form.set("file", audio, `voice.${ext}`);
    if (language) form.set("language", language);
    return request<{ text: string }>("audio/transcribe", { method: "POST", body: form });
  },
  async speech(text, voice) {
    const res = await send("audio/speech", json("POST", { text, voice }), "audio/mpeg");
    return res.blob();
  },
};

export const api: Api = USE_MOCKS ? mockApi : realApi;
