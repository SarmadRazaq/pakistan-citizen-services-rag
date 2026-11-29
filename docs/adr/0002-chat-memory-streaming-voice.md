# ADR 0002: Chat memory, streamed drafts and voice

Status: accepted (2026-11-28)

## Context

The product answered one question at a time: no follow-ups, no saved chats, no streaming, no voice,
and by design no question text stored anywhere. Users expect a ChatGPT-style assistant. This ADR
records the four behaviour changes and the API contract the backend and the frontend are built to.

## Decisions

1. **Follow-up questions.** `AskRequest` takes an optional `conversation_id`. The service loads the
   last 6 messages of that conversation (owner-checked; another user's id is 404). The helper model
   rewrites the new question into a standalone question (`condense`), which is what retrieval and
   query understanding see. The answer prompt also gets a short, neutralised `<history>` block
   (untrusted data, like the question). Guardrails still run on the user's new text.
2. **Saved chat history.** New tables `conversations` and `chat_messages` (owned rows, so the
   existing tenant filter applies). Question and answer text **is now stored**, which reverses the
   earlier "no question text at rest" stance. It is limited: per user, never shared, deletable per
   chat or all at once, and deleted with the user. `RequestLog` still never holds question text.
   Guest accounts get history too; it dies with the guest account.
3. **Long-term memory.** Table `user_memories`: short facts the user stated about themself
   ("lives in Lahore, Punjab", "applying for an overseas CNIC"). After an answered turn, the helper
   model extracts at most 3 new facts from the **user's message only** (never from sources or the
   answer) in the background. Memories are injected into query understanding and the answer prompt
   as untrusted `<user_memory>` data, neutralised, and pass the injection guard when saved. The user
   lists, adds and deletes them, and can switch memory off (`use_memory: false` on the request).
4. **Streaming.** `POST /ask/stream` (SSE) follows the blueprint's stretch design (§ streaming
   decision): it streams a **draft**, then a `final` event carries the verified `AskResponse` that
   replaces it. If the output guard regenerates, a `draft_reset` event clears the draft. If the
   guard refuses, `final` carries the refusal, so a withdrawn draft is visible as withdrawn. Plain
   `POST /ask` is unchanged. A client that disconnects (dropped connection or Stop) does **not**
   cancel the turn: it finishes in the background and is saved, like ChatGPT. The server sends an
   SSE comment (`: ping`) after 10 s of silence (a cold reranker load takes about a minute), and the
   client treats 45 s without any bytes, or a dropped connection, as lost and recovers the answer
   by polling `GET /conversations/{id}`.
5. **Voice.** `POST /audio/transcribe` (OpenAI `gpt-4o-mini-transcribe`) and `POST /audio/speech`
   (OpenAI `gpt-4o-mini-tts`), through the backend so the key never reaches the browser.

## API contract (prefix `/api/v1`, bearer auth, Problem JSON errors as elsewhere)

### Ask

- `AskRequest` gains `conversation_id: str | null = null` and `use_memory: bool = true`.
- `AskResponse` gains `conversation_id: str | null`, `message_id: str | null` (the stored assistant
  message) and `standalone_question: str | null` (the condensed question, when it differs).
- When `conversation_id` is null, `/ask` and `/ask/stream` **create** a conversation and return its
  id. Its title is the first question truncated to 60 chars; the helper model may improve it in
  the background.

### `POST /ask/stream` → `text/event-stream`

Same body as `/ask`. Events (each `event: <name>\ndata: <json>\n\n`):

| event | data | when |
|---|---|---|
| `meta` | `{"request_id","conversation_id"}` | first |
| `status` | `{"stage": "understanding" \| "searching" \| "writing" \| "checking"}` | at each pipeline stage |
| `draft` | `{"delta": "text"}` | answer text as the model writes it (the JSON `answer` field only) |
| `draft_reset` | `{}` | the guard asked for a regeneration; clear the draft |
| `final` | full `AskResponse` | last event on success (answer or refusal) |
| `error` | `Problem` | last event on failure after the stream opened |

Errors before the stream opens (401, 404, 422, 429) are normal Problem responses.

### Conversations

- `GET /conversations?limit=50&cursor=` → `{"items": [ConversationOut], "next_cursor": str|null}`,
  newest `updated_at` first. `ConversationOut = {id, title, created_at, updated_at, message_count}`.
- `POST /conversations` `{title?}` → 201 `ConversationOut`.
- `GET /conversations/{id}` → `ConversationDetail = ConversationOut + {"messages": [ChatMessageOut]}`.
  `ChatMessageOut = {id, role: "user"|"assistant", content, created_at, response: AskResponse|null}`
  (`response` is set on assistant messages).
- `PATCH /conversations/{id}` `{title}` → `ConversationOut`.
- `DELETE /conversations/{id}` → 204. `DELETE /conversations` → 204 (all of mine).

### Memories

- `GET /memories` → `{"items": [MemoryOut]}`, `MemoryOut = {id, content, created_at, source: "auto"|"manual"}`.
- `POST /memories` `{content}` (1–200 chars) → 201 `MemoryOut`.
- `DELETE /memories/{id}` → 204. `DELETE /memories` → 204 (all).
- At most 50 memories per user; adding past the cap drops the oldest `auto` one.

### Audio

- `POST /audio/transcribe` multipart `file` (webm/ogg/mp4/mpeg/wav, ≤ 10 MB), optional form field
  `language` (`en`|`ur`) → `{"text": str}`. 413 over the cap, 415 for other types, 503 if OpenAI is
  not configured or down.
- `POST /audio/speech` `{"text" (1–4000 chars), "voice": "alloy"|"nova"|"shimmer"|"echo"|"onyx"|"fable" = "nova"}`
  → `audio/mpeg` body.
- Both are rate-limited (`RATE_LIMIT_AUDIO`, default `30/minute` per user).

## Consequences

- Stored chat text is personal data: the delete endpoints are the user's control, and the
  privacy note on the UI says chats are saved.
- Follow-ups cost one extra helper call per turn (condense), and memory extraction one more in
  the background.
- A streamed draft can be withdrawn by the guard. The UI marks drafts as unchecked until `final`.
