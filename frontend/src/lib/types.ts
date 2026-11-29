// Short names for the generated API schema (src/lib/api-types.ts, from `npm run gen:api:offline`).
// Never hand-write a backend shape here: alias the generated one so the contract cannot drift.
import type { components } from "./api-types";

type S = components["schemas"];

export type Problem = S["Problem"];
export type FieldError = S["FieldError"];

export type SignupRequest = S["SignupRequest"];
export type TokenResponse = S["TokenResponse"];
export type UserOut = S["UserOut"];
export type Role = S["Role"];

export type DocumentOut = S["DocumentOut"];
export type DocumentMetadata = S["DocumentMetadata"];
export type DocumentStatus = S["DocumentStatus"];
export type DocumentPage = S["Page_DocumentOut_"];
export type FileType = S["FileType"];
export type Visibility = S["Visibility"];
export type Scope = S["Scope"];
export type Jurisdiction = S["Jurisdiction"];
export type LanguageCode = S["LanguageCode"];

// ADR 0002 adds these fields; the generated schema picks them up once the backend ships them
// (`npm run gen:api`), and the intersections below then become no-ops.
export type AskRequest = S["AskRequest"] & {
  /** Continue this conversation; null/absent creates a new one. */
  conversation_id?: string | null;
  /** false = do not inject or extract long-term memories for this turn. */
  use_memory?: boolean;
};
export type AskResponse = S["AskResponse"] & {
  conversation_id?: string | null;
  /** Id of the stored assistant message. */
  message_id?: string | null;
  /** The condensed question retrieval used, when it differs from the typed one. */
  standalone_question?: string | null;
};
export type AnswerLanguage = S["AnswerLanguage"];
export type Citation = S["Citation"];
export type RetrievedChunk = S["RetrievedChunk"];
export type RetrievalInfo = S["RetrievalInfo"];
export type Notice = S["Notice"];
export type NoticeCode = S["NoticeCode"];
export type RefusalReason = S["RefusalReason"];

export type HealthResponse = S["HealthResponse"];
export type MetricsSummary = S["MetricsSummary"];

// ---- ADR 0002 (docs/adr/0002-chat-memory-streaming-voice.md): hand-written until `gen:api` has them.

export type ConversationOut = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
};
export type ConversationPage = { items: ConversationOut[]; next_cursor: string | null };
export type ChatMessageOut = {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  /** Set on assistant messages. */
  response: AskResponse | null;
};
export type ConversationDetail = ConversationOut & { messages: ChatMessageOut[] };

export type MemoryOut = { id: string; content: string; created_at: string; source: "auto" | "manual" };

export type StreamStage = "understanding" | "searching" | "writing" | "checking";
export type VoiceName = "nova" | "alloy" | "shimmer" | "echo" | "onyx" | "fable";

/** One parsed `/ask/stream` event. */
export type StreamEvent =
  | { type: "meta"; request_id: string; conversation_id: string }
  | { type: "status"; stage: StreamStage }
  | { type: "draft"; delta: string }
  | { type: "draft_reset" }
  | { type: "final"; response: AskResponse }
  | { type: "error"; problem: Problem };

// ---- Saved evaluation results (GET /evals/*, app/observability/evals.py). Hand-written like the chat types above.

/** Metric name -> value; null where the metric does not apply (closed-book has no retrieval metrics). */
export type EvalMetrics = Record<string, number | null>;

export type EvalRunSummary = {
  name: string;
  started_at: string | null;
  split: string | null;
  judge: boolean;
  judge_model: string | null;
  evaluated: number;
  total: number;
  configs: string[];
  /** The run EVAL.md cites: the newest judged run on the test split. */
  headline: boolean;
};
export type EvalRunList = { items: EvalRunSummary[] };

export type EvalGoldenInfo = {
  total: number;
  evaluated: number;
  by_type: Record<string, number>;
  by_language: Record<string, number>;
  by_split: Record<string, number>;
  by_status: Record<string, number>;
  sha256: string | null;
};
export type EvalRunInfo = {
  name: string;
  started_at: string | null;
  split: string | null;
  judge: boolean;
  judge_model: string | null;
  judge_prompt_version: string | null;
  generation_models: string[];
  configs: string[];
  command: string | null;
  include_drafts: boolean;
  golden: EvalGoldenInfo;
};
export type EvalConfigMeta = {
  /** "service" or "closed_book". */
  kind: string | null;
  description: string | null;
  baseline: boolean;
  model: string | null;
  /** Did the service apply the X-Eval-Config override: "yes", "no" or "n/a". */
  override_honoured: string | null;
  overrides: Record<string, unknown>;
};
export type EvalFailedItem = {
  id: string;
  type: string | null;
  language: string | null;
  category: string;
  detail: string | null;
};
export type EvalConfigResult = {
  meta: EvalConfigMeta;
  overall: EvalMetrics;
  by_type: Record<string, EvalMetrics>;
  by_language: Record<string, EvalMetrics>;
  failures: Record<string, number>;
  failed_items: EvalFailedItem[];
};
export type EvalRunDetail = { run: EvalRunInfo; configs: Record<string, EvalConfigResult> };

export type EvalQuestionRow = {
  id: string;
  type: string | null;
  language: string | null;
  question: string | null;
  /** Cut to 600 characters. */
  answer: string | null;
  refused: boolean | null;
  failure_category: string | null;
  /** 0 to 2. */
  judge_correctness: number | null;
  citation_valid: boolean | null;
  latency_ms: number | null;
  judge_rationale: string | null;
};
export type EvalQuestionList = { items: EvalQuestionRow[] };
