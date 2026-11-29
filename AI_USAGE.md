# AI usage

This project was built with heavy use of AI coding assistants. This file records which tools and models were used, how they were configured, what they were asked to do, and how their output was checked. It covers the development tools. The models the *service itself* calls at runtime are in [DESIGN.md](DESIGN.md) §4.7.

## Tools and models used to build the project

| Tool | Model | Used for |
|---|---|---|
| Claude Code (desktop app, Code tab) | Claude Opus (`claude-opus-5-5`) | Planning, design, reviews, debugging, running the evaluation, live testing in the built-in browser, writing the documentation |
| Claude Code subagents | Claude Sonnet (`model: sonnet`) | Implementation: each fix or feature was handed to a Sonnet agent with a written brief, then checked by the main session |
| context7 (MCP server) | none | Current library docs (FastAPI, LangGraph, Qdrant, pydantic, Next.js 16) before writing code against a library |
| Built-in browser (Claude Code) | none | Running the UI, reproducing bugs, measuring layouts at phone width, checking fixes live |
| Playwright (headless Chromium) | none | The Swagger screenshots in `docs/screenshots/` |

## Configuration

Project instructions for the assistant are in [CLAUDE.md](CLAUDE.md). The rules that shaped the work:

- **Model split:** planning, design and review of plans run in the main session on Opus. Implementation is delegated to Sonnet agents (`sweetclaude:implementer`, `sweetclaude:test-writer`, or an Agent call with `model: "sonnet"`).
- **Workflow:** SweetClaude (state in `.sweetclaude/state/sweetclaude.yaml`) for phase work.
- **Vocabulary:** domain terms come from [GLOSSARY.md](GLOSSARY.md); hard-to-reverse decisions are recorded in `docs/adr/`.
- **Library docs:** looked up with context7 before writing code against a library.
- **Secrets:** API keys live only in `.env` and were never pasted into a chat. The eval account's password was generated straight into `.env` and never printed.
- **Commits:** commit messages and PR descriptions carry no AI attribution.

Skills used during the work:

| Skill | Used for |
|---|---|
| `find-skills` | Finding a UI-design skill. Matt Pocock's skills have none for visual design, so `frontend-design` (Anthropic) was chosen |
| `frontend-design` | The UI redesign: palette, type, layout, and copy rules that avoid generic AI-looking design |
| `exploratory-testing` | Session-based exploratory testing of the API (five charters, session log) |
| `break-ui` | Worst-case data through the UI (long, Urdu, emoji and URL titles; 60+ chats; 2,000/2,001-character questions; tables) |
| `mobile-testing` | Its phone-risk list (offline, reload mid-answer, mic permission, small screens), applied to the web app |
| `claude-api` | Reference only; the service uses OpenAI models, not the Anthropic API |

## Example prompts

Prompts as typed by the student (spelling kept), with what the assistant did:

| Prompt | What happened |
|---|---|
| "Check whats left and how can the architecture be improved more. The project document and grading criteria is in there. Compare it according to that." | Gap analysis of the repo against the brief and rubric |
| "remove the Nvidia one and what else is left" | Removed the NVIDIA provider; OpenAI became the only hosted provider |
| "Yes, start the eval" | First full evaluation run, and the threshold tuning on the dev split |
| "Approve the golden set … Label 30 answers … Make the repo public and merge into main" | Golden set reviewed against the sources (marked `claude-assisted-review`), eval rerun, PR merged, repo made public. The assistant declined to fill in the 30 human labels: that would have been the AI judging itself |
| "don't add signup as the first page, the user should be able to send messages and chat and do everything without sign up too … make the UI design better and no ai slop" | Guest sessions (backend `POST /auth/guest` plus a Next.js proxy) and the redesign |
| "use these on my rag project too and identify edge cases" (with the three testing skills) | Exploratory, worst-case and phone-risk sessions; 19 bugs found, recorded in [docs/qa/edge-case-report-2026-11-29.md](docs/qa/edge-case-report-2026-11-29.md) |
| "Fix 1 and 2", "Fix medium bugs", "Fix low bugs" | All 19 fixed, with tests, each checked in the running app |
| "answer should be in the language asked. If i switch the chat and the llm is generating response it stops" | Three more bugs found and fixed (#20–22 in the edge-case report) |
| "what else is left due to which my marks could be deducted" | Rubric check, then this file, the Swagger screenshots, the eval rerun with RAGAS, and the merge |

## How AI output was checked

- **Tests:** every change ran the full suites: backend pytest (over 1,000 tests), ruff and mypy; frontend typecheck and `node --test`.
- **Live checks:** fixes were checked in the running app, not only by tests. This caught real problems the tests missed:
  - a React Strict Mode bug that stopped the "still answering" polling;
  - a stale dev-server cache that served a broken build;
  - a follow-up rewrite that changed the user's question.
- **Evaluation:** a golden set of 48 items, a calibrated LLM judge, RAGAS, and a configuration comparison. See [EVAL.md](EVAL.md).
- **Honesty markers:** AI-reviewed golden items are marked `reviewed_by: claude-assisted-review-…` until the student reviews them. Judge calibration uses human labels only.

## Chat history

The project was built over four Claude Code sessions. Each is exported to Markdown in [docs/ai-usage/](docs/ai-usage/).

**What each export contains:**
- every message the student typed, and the assistant's text replies;
- not the tool calls and their output, the assistant's internal reasoning, system reminders, skill instructions, or messages between subagents;
- not long pasted documents (such as the assignment brief, which is not redistributed), which are replaced by a one-line note.

Emails, tokens, keys, passwords and local paths are redacted. Sessions 1 and 2 were exported on 29 Nov 2026; sessions 3 and 4 were exported again on 30 Nov 2026, so session 3 stops at that point.

| Session | Dates | Covers | File |
|---|---|---|---|
| 1 | 22 Nov 2026 | Reading the brief, choosing the corpus (Pakistani citizen services rather than university websites), checking the official sources and their terms, decisions D1–D5, the scaffold, creating the GitHub repository | [session-1-2026-11-22.md](docs/ai-usage/session-1-2026-11-22.md) |
| 2 | 24–25 Nov 2026 | Glossary and ADRs, rewriting the git history without AI attribution, SweetClaude setup (Opus plans, Sonnet implements), ISSUE-001 to ISSUE-003 and merging the work branches into `feature/mvp-integration`, a hardening pass, DESIGN.md and the notebooks, the switch from NVIDIA to OpenAI | [session-2-2026-11-24-to-25.md](docs/ai-usage/session-2-2026-11-24-to-25.md) |
| 3 | 22–30 Nov 2026 (continued from session 1) | Building the project, the rubric gap analysis, DESIGN.md, the golden set and evaluation runs, the merge to `main`, guest access and the UI redesign, edge-case testing and the 22 fixes, the RAGAS rerun, AI usage docs, referral verification and deployment notes; then the seven retrieval and answer fixes and their eval rerun, five more answer fixes built while the OpenAI account had no credit, the submission document, "Ask about this document" and the rubric gap review | [session-3-2026-11-22-to-29.md](docs/ai-usage/session-3-2026-11-22-to-29.md) |
| 4 | 29 Nov 2026 (handed off from session 3) | Verifying the eight referral contacts, exporting the chat history, Docker fixes and the AWS deployment setup (PR #16), merging PR #17, and the labelling page for the judge calibration | [session-4-2026-11-29-deploy-prep.md](docs/ai-usage/session-4-2026-11-29-deploy-prep.md) |
