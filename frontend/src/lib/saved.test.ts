import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MARKER_MAX_AGE_MS, answerReadyMessage, keepMarkerAfterSend, parseMarker, pendingQuestion, savedAnswer } from "./saved.ts";
import type { AskResponse, ChatMessageOut } from "./types.ts";

const response = (answer: string) => ({ answer }) as unknown as AskResponse;
const user = (content: string): ChatMessageOut =>
  ({ id: `m_${content}`, role: "user", content, created_at: "", response: null }) as ChatMessageOut;
const assistant = (content: string, withResponse = true): ChatMessageOut =>
  ({ id: `m_a_${content}`, role: "assistant", content, created_at: "", response: withResponse ? response(content) : null }) as ChatMessageOut;

describe("savedAnswer", () => {
  it("returns the answer that follows the question", () => {
    const got = savedAnswer([user("fee?"), assistant("Rs 15000")], "fee?");
    assert.equal(got?.answer, "Rs 15000");
  });

  it("is null while the server has saved only the question", () => {
    assert.equal(savedAnswer([user("fee?")], "fee?"), null);
  });

  it("uses the latest copy of a repeated question", () => {
    const msgs = [user("fee?"), assistant("old"), user("other"), assistant("x"), user("fee?"), assistant("new")];
    assert.equal(savedAnswer(msgs, "fee?")?.answer, "new");
  });

  it("does not take an older answer when the latest copy is still unanswered", () => {
    assert.equal(savedAnswer([user("fee?"), assistant("old"), user("fee?")], "fee?"), null);
  });

  it("ignores surrounding whitespace and answers saved without a response", () => {
    assert.equal(savedAnswer([user("  fee? "), assistant("x", false)], "fee?"), null);
    assert.equal(savedAnswer([user("  fee? "), assistant("y")], "fee?")?.answer, "y");
  });
});

describe("pendingQuestion", () => {
  const marker = (q: string, at = 1000) => ({ q, at });

  it("is the last user message when it has no reply", () => {
    assert.equal(pendingQuestion([user("a"), assistant("x"), user("b")], null)?.question, "b");
  });

  it("is null when the chat ends with an answer and there is no marker", () => {
    assert.equal(pendingQuestion([user("a"), assistant("x")], null), null);
    assert.equal(pendingQuestion([], null), null);
  });

  it("uses the marker when the question is not stored yet", () => {
    assert.equal(pendingQuestion([user("a"), assistant("x")], marker("b"), 2000)?.question, "b");
  });

  it("uses the marker for a chat with no messages yet", () => {
    assert.equal(pendingQuestion([], marker("b"), 2000)?.question, "b");
  });

  it("is null once the marked question is answered", () => {
    assert.equal(pendingQuestion([user("b"), assistant("y")], marker("b"), 2000), null);
  });

  it("ignores an old marker", () => {
    assert.equal(pendingQuestion([user("a"), assistant("x")], marker("b", 0), MARKER_MAX_AGE_MS + 1), null);
  });

  it("prefers the stored unanswered message over the marker", () => {
    assert.equal(pendingQuestion([user("b")], marker("b"), 2000)?.id, "m_b");
  });
});

describe("parseMarker", () => {
  it("reads a valid marker and rejects junk", () => {
    assert.deepEqual(parseMarker('{"q":"hi","at":5}'), { q: "hi", at: 5 });
    assert.equal(parseMarker("nope"), null);
    assert.equal(parseMarker(null), null);
    assert.equal(parseMarker('{"q":1}'), null);
  });
});

describe("answerReadyMessage", () => {
  it("uses singular and plural", () => {
    assert.equal(answerReadyMessage(0), "Answer ready with 0 citations.");
    assert.equal(answerReadyMessage(1), "Answer ready with 1 citation.");
    assert.equal(answerReadyMessage(3), "Answer ready with 3 citations.");
  });
});

describe("keepMarkerAfterSend", () => {
  const base = { finished: false, aborted: true, stalled: false, why: "switch" as const };

  it("keeps the marker when the view switched chats mid-answer", () => {
    assert.equal(keepMarkerAfterSend(base), true);
  });

  it("clears it when the user pressed Stop", () => {
    assert.equal(keepMarkerAfterSend({ ...base, why: "stop" }), false);
  });

  it("clears it for an abort with no recorded reason", () => {
    assert.equal(keepMarkerAfterSend({ ...base, why: null }), false);
  });

  it("clears it when the turn finished, even if a switch followed", () => {
    assert.equal(keepMarkerAfterSend({ ...base, finished: true }), false);
  });

  it("clears it when the stream stalled (a real failure, not a switch)", () => {
    assert.equal(keepMarkerAfterSend({ ...base, stalled: true }), false);
  });

  it("clears it when nothing was aborted (error, network failure, recovered)", () => {
    assert.equal(keepMarkerAfterSend({ ...base, aborted: false }), false);
  });
});
