# Edge-case report, 29 Nov 2026

Three testing sessions were run against the running app (API on :8000, UI on :3001, guest sessions only):

- **Exploratory testing** (`exploratory-testing` skill, session-based test management) of the API. Five charters: question inputs, chats and memories, streaming, documents and audio, auth. 35 questions sent and 4 guest accounts created; full log in [api-session-log-2026-11-29.md](api-session-log-2026-11-29.md).
- **Worst-case data** (`break-ui` skill) through the UI. Real worst-case values went in through the app's own API: 61 chats, 200-character and Urdu titles, URL titles, emoji, HTML in titles, long and invalid memories, 2,000 and 2,001-character questions, an answer containing a table. The UI was checked at 1024px and 360px, at 200% text size, and in dark mode.
- **Phone risks** (from the `mobile-testing` skill). That skill targets native apps, so its risk list was applied to the web app instead: network loss mid-answer, the page reloading mid-answer (what a phone does when you switch apps), a refused microphone, small screens.

The app was built against kind data, and most of it holds up well (see the end of this report). The worst problems are the Urdu-script retrieval gap and memories that keep stale facts.

## Bugs, worst first

| # | Severity | Where | What happens | How to reproduce | Likely cause and fix |
|---|---|---|---|---|---|
| 1 | High, **fixed 29 Nov** (official-term glossary in `query_understanding.py` plus helper prompt; the Urdu question now answers Rs 400 / 1,150 / 2,150 with a citation, best rerank 0.84) | Retrieval, Urdu script | The app's own Urdu starter question "شناختی کارڈ کی تجدید کی فیس کتنی ہے؟" is refused as "not covered by the sources". The same question in English finds NADRA's fee table (rerank 0.92) and answers PKR 400. | Click the CNIC starter on the home page; then ask "CNIC renewal fee" in English. | `/ask` keeps only 1 chunk for the Urdu question although the English rewrite is a variant. `/search` does not add the English rewrite at all (one variant, 4 candidates), so the two routes disagree. Check the rerank-max-over-variants path for Urdu script, and add this question to the golden set. |
| 2 | High, **fixed 29 Nov** (a near-identical fact with a different number or month replaces the old memory) | Memories (`app/chat/memory.py:41,83`) | A changed fact is silently dropped. Saving "I am 25 years old" then "I am 35 years old" returns 201 both times, but only "25" is kept. The same happens with "passport expires in March" then "in May". Later answers then use the stale fact. | `POST /api/v1/memories` twice with those texts. Reproduced in the browser too. | Near-duplicate check `fuzz.ratio >= 85` treats facts that differ only in a number as duplicates. Replace the old memory with the new one when they differ in a number or date, or return 409 so the UI can ask. |
| 3 | Medium, **fixed 29 Nov** (the reloaded chat shows the question as "Still answering…" and polls until the saved answer appears; checked live, about 6 s) | Chat page, `useChat.ts` `open()` | If the page reloads while an answer is being written (a phone does this when you switch apps), the reloaded chat shows neither that question nor its answer, and never updates. The server finishes and saves both; only a second manual reload shows them. | Send a question, reload within 3 s, wait 60 s. | `open()` loads the chat once. When the last stored message is a question without an answer (or the question is not stored yet), poll `getConversation` until the answer arrives, and show "Still answering…" meanwhile. |
| 4 | Medium, **fixed 29 Nov** (server-side `GET /conversations?q=`; the sidebar searches all chats) | Sidebar search, `Sidebar.tsx:200` | Search only filters the chats already loaded (first 50). A chat further down shows "No chats match your search" although it exists. | Create more than 50 chats, reload, search for an old one. | Search on the server (`GET /conversations?q=`), or load all pages before filtering. |
| 5 | Medium, **fixed 29 Nov** (422 naming the field) | `POST /documents` (`app/api/documents.py:114`) | Upload with a 301-character title (or agency over 80 or topic over 60 characters) returns **500** instead of 422. `PATCH` with the same title correctly returns 422. | Multipart upload with form field `title` of 301 characters. | `DocumentMetadata(**…)` raises a pydantic `ValidationError` inside the handler. Catch it and return the standard 422. |
| 6 | Medium, **fixed 29 Nov** (offsets over 1,000,000 get 422 "Invalid cursor") | Pagination cursors (`app/chat/conversations.py` `decode_cursor`, same in the documents service) | A cursor with a 20-digit offset returns **500**. | `GET /api/v1/conversations?cursor=<base64url("o:99999999999999999999")>` | No upper bound on the decoded offset. Reject it with 422 "Invalid cursor". |
| 7 | Medium, **fixed 29 Nov** (language is checked on every attempt and the retry carries the language; if it still fails, the answer is labelled with its real language and a `language_fallback` notice is shown) | Answer language | `answer_language="ur"` with an English question returns an **English** answer labelled `language.answer="ur"`. Flags `language_mismatch`, `citation_dropped` and `uncited_marker` are set, but the user gets no notice. | `/ask` with `{"question":"How do I renew my CNIC?","answer_language":"ur"}` | Language repair fails silently. Retry in Urdu, or tell the user and label the language honestly. |
| 8 | Medium, **fixed 29 Nov** (the reranker warms up in the background at startup; `reranker` readiness shows "warming"; first question 17 s instead of 74 s) | First question after a restart | Takes 74 s, of which 70 s is loading the reranker model. | Restart the API, ask anything. | Load the reranker at startup (warm-up in the app lifespan), and make `/health/ready` wait for it. |
| 9 | Low, **fixed 29 Nov** | Screen-reader announcement, `useChat.ts:216,288` | Says "Answer ready with 1 citations." | Any answer with one citation. | Use `Intl.PluralRules` or a singular string. |
| 10 | Low, **fixed 29 Nov** (tooltip, and titles use up to two lines; titles that differ only after two lines still need the tooltip) | Sidebar rows, `Sidebar.tsx:139` | Long titles are cut off with no way to read them (no `title` tooltip). Similar titles become identical: several rows read "Driving licence renewal …", and two long Roman Urdu chats look the same. | Chats with long or similar titles. | Add `title={c.title}` to the row. Consider a two-line clamp instead of a one-line cut. |
| 11 | Low, **fixed 29 Nov** (amount cells never wrap) | Answer tables, `globals.css` `.prose-chat table` | Money amounts wrap onto two lines at phone width ("PKR" / "1,150"). The table itself scrolls correctly. | Ask for the CNIC fee table at 360px. | `white-space: nowrap` on table cells that contain numbers, so amounts never break. |
| 12 | Low, **fixed 29 Nov** (now "Checked and corrected" with an explaining tooltip; wraps at 200% text) | Answer badge, `AssistantMessage.tsx:215` | "fixed by a safety check" is jargon to a citizen. At 200% text size the badge runs past the screen edge (it is `whitespace-nowrap`). | Any answer the output guard repaired. | Plainer wording (or show it only under Technical details), and allow it to wrap. |
| 13 | Low, **fixed 29 Nov** | Footer, `ChatView.tsx:276` | Guests are told "Chats are saved to your account", while the sidebar says "Chats stay on this browser". | Use the app as a guest. | Use the guest wording when `isGuest`. |
| 14 | Low, **fixed 29 Nov** (users see "working" / "having problems" from required components only; per-component detail in the tooltip) | Sidebar status | Every citizen sees "Service status: degraded" because the *optional* Ollama is not running. | Run without Ollama. | Report only required components to users, or hide the status from non-admins. |
| 15 | Low, **fixed 29 Nov** (no-response failures show the error at once; offline sends are blocked with a message and the question kept) | Network loss | When the request fails, the chat keeps showing "Understanding your question…" for up to ~25 s before "The connection was lost". "Try again" then works and doesn't duplicate the question. | Fail the `/ask` request mid-send. | Show the error as soon as the request fails; check `navigator.onLine` before sending. |
| 16 | Low, **fixed 29 Nov** (422 `invalid_audio`) | `POST /audio/transcribe` (`app/chat/audio.py:112`) | Garbage audio with a valid extension returns 503 "voice service is unavailable" instead of 4xx. | Upload random bytes as `.wav`. | Map an upstream 400 to 422, not 503. |
| 17 | Low, **fixed 29 Nov** (405 body says 405; 500 carries `request_id`) | Error mapping (`app/core/errors.py`) | A 405 response says `status: 400, code: bad_request` in its body. A 500 response has `request_id: null`, which every other error carries. | `GET /api/v1/ask/stream`; any 500 above. | Map 405 to its own code; set `request_id` in the unhandled-exception handler. |
| 18 | Low, **fixed 29 Nov** (whitespace clears like `null`) | `PATCH /documents/{id}` | A title of `"   "` is stored as an empty string, while `null` clears it and `{}` changes nothing. | PATCH a whitespace title. | Treat whitespace-only as `null`, or reject it with 422. |
| 19 | Low, **fixed 29 Nov** (Arabic and Hindi get an English answer and an `unsupported_language` notice) | Language detection | Arabic is labelled `ur` and Hindi (Devanagari) `en`. The answers themselves were fine. | Ask in Arabic, then in Hindi. | Add an "other" language with a polite note. |

## Risks to decide on (not bugs yet)

- **Normal Urdu typing may be blocked.** An Urdu question with a few zero-width joiners or direction marks (ZWJ, ZWNJ, RLM, LRM) gets 400 `obfuscated_input`. These characters are common in Urdu keyboards and copy-pasted text. Worth testing with real phone keyboards.
- **Answers keep generating after the user leaves.** On disconnect the server finishes, stores and pays for the answer. That is good for bug 3 (the answer is not lost), but it is a cost risk under abuse.
- **Feedback can be counted twice.** `POST /feedback` accepts several ratings for one answer, which could inflate metrics.
- **Answer cost is never recorded.** `usage.cost_usd` is 0.0 on every answer, so the cost metrics are wrong.
- **Rate limits are too coarse.** The upload limit (10 a minute) counts failed uploads. Limits are per client IP with no `X-Forwarded-For` handling, so behind a proxy all guests would share one 20-an-hour guest limit (not tested).
- **A stuck document is searched anyway.** The 338-page Urdu Income Tax Rules show PROCESSING while already being searched (no reconciler).
- **Guest accounts pile up** with no cleanup.

## What held up

- **Tenancy:** two guests cannot see or change each other's chats, memories, documents or feedback, all 404. One guest's private chunks never appear in another's search.
- **Auth:** garbage, `alg:none` and unsigned tokens, and tokens of deleted guests, all get 401. Signup with the guest email domain gets 409.
- **Input guards:** prompt injection gets 400. A question asking for a person's CNIC or phone is refused without personal data. Off-topic, one-character and emoji-only questions get a polite refusal. A memory containing a CNIC number is rejected.
- **Limits:** 2,000 characters is accepted and 2,001 gets 422 `question_too_long` on every route, before a stream opens. The composer shows "2,001 of 2,000. Too long, shorten it." and disables Send; blank and whitespace-only questions can't be sent. The 51st memory gets 413. Chat titles over 200 characters get 422, and whitespace titles become "New chat".
- **Uploads:** zero-byte, fake-PDF and renamed `.exe` files are rejected. A duplicate gets 409. A guest uploading publicly gets 403. Path-traversal filenames are cleaned, and Urdu filenames are kept.
- **Escaping:** `<b>bold</b> &amp; **markdown**` as a chat title shows as plain text.
- **Urdu in the UI:** Urdu titles get `dir="auto"` and truncate on the correct side. Search works for Urdu, mixed case, emoji and regex characters. "Show more" paging works.
- **Phone layout:** no horizontal page scroll at 360px, even with an answer table (the table scrolls inside its own box). Dark mode is legible.
- **Failure handling:** a refused microphone gets "Microphone access is blocked. Allow it in your browser's site settings, then try again." A bad chat link shows "This chat is no longer available". "Try again" after a network failure works without duplicating the question.
- **Streaming:** events arrive in order (`meta`, `status`, `draft`, `final`), and the final citations match the stored message.

## Test environment problems found on the way (not product bugs)

- The Next dev server reloaded the page every few seconds ("Fast Refresh rebuilding", navigation type `reload`). The cause was a stale `frontend/.next` cache from an earlier crashed dev server; deleting `.next` and restarting fixed it.
- The API, Qdrant and the dev server stopped several times because of outside events: a partial Anaconda removal and restarts of the desktop app. They now run in visible terminal tabs.

## Suggested regression tests

| Bug | Test |
|---|---|
| 1 | Golden-set item: the Urdu CNIC renewal-fee question must answer PKR 400 with a citation. Also a `/search` test that Urdu-script queries get an English variant. |
| 2 | `tests/unit/test_memory_service.py`: "I am 25" then "I am 35" stores the new fact, or returns an explicit conflict. |
| 3 | Frontend test for `open()`: last message is an unanswered question, so it polls until the answer appears. |
| 4 | Sidebar search finds a chat that is not on the first page. |
| 5 | `tests/api/test_documents_api.py`: upload with title 301, agency 81 or topic 61 returns 422. |
| 6 | `tests/api/test_conversations_api.py` (and documents): a 20-digit cursor returns 422. |
| 7 | Ask-pipeline unit test: a fake LLM answers in English for `answer_language=ur`, so expect Urdu or a language notice. |
| 16, 17 | `tests/api/test_audio_api.py` (upstream 400 gives 4xx); `tests/api/test_errors.py` (405 body says 405; 500 carries `request_id`). |

## Found later the same day from user testing (all fixed 29 Nov)

| # | Severity | What happened | Cause | Fix | Checked live |
|---|---|---|---|---|---|
| 20 | High | An Urdu-script follow-up ("شناختی کارڈ کی تجدید کی فیس کتنی ہے؟") was answered in Roman Urdu. | The question language was detected from the condensed rewrite of the follow-up, which came out in Roman Urdu because of earlier Roman Urdu turns and a memory asking for Roman Urdu. | Language is always detected from the user's own text. The answer prompt says history and memories never change the answer language. | Same chat, same question: answered in Urdu, labelled `ur/ur`. |
| 21 | High | The follow-up rewrite changed a complete question: the CNIC question became "Sindh mein NICOP renewal ki fee kitni hai?" (NICOP from history, Sindh from a memory), so the answer was about NICOP. | The condense step rewrote self-contained questions and pulled details from history and memories. | The prompt returns self-contained questions verbatim. A code guard rejects a rewrite that drops a named official term or agency, or adds a province found in neither the question nor the history. The user's own words are always a retrieval variant. | Rewrite rejected; answer covers CNIC Rs 400 / 1,150 / 2,150 and Smart NIC Rs 750 / 1,500 / 2,500 from NADRA's current fee page. |
| 22 | Medium | Switching to another chat while an answer was generating made the question vanish, and the answer never appeared on return. | Switching aborted the stream and cleared the pending marker; the server saved the question only together with the answer. | The server saves the question at the start and removes it if the turn fails. A switch keeps the pending marker, so on return the chat shows "Still answering…" and polls until the answer arrives. The user Stop button is unchanged. | Switched away at 2.5 s, back at 6.5 s: "Still answering…", then the answer. |
