import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSseParser, toStreamEvent } from "./sse.ts";

describe("createSseParser", () => {
  it("parses whole frames", () => {
    const p = createSseParser();
    const out = p.feed('event: meta\ndata: {"conversation_id":"c1"}\n\nevent: draft\ndata: {"delta":"Hi"}\n\n');
    assert.deepEqual(out, [
      { event: "meta", data: '{"conversation_id":"c1"}' },
      { event: "draft", data: '{"delta":"Hi"}' },
    ]);
  });

  it("keeps partial frames across chunks, even split mid-line", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed("event: dra"), []);
    assert.deepEqual(p.feed('ft\ndata: {"delta":"a'), []);
    assert.deepEqual(p.feed('b"}\n'), []);
    assert.deepEqual(p.feed("\n"), [{ event: "draft", data: '{"delta":"ab"}' }]);
  });

  it("handles CRLF, including a CR and LF split between chunks", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed("event: status\r\ndata: {}\r"), []);
    assert.deepEqual(p.feed("\n\r\n"), [{ event: "status", data: "{}" }]);
  });

  it("joins multi-line data, skips comments and strips one leading space", () => {
    const p = createSseParser();
    const out = p.feed(": keep-alive\nevent: x\ndata: a\ndata:  b\n\n");
    assert.deepEqual(out, [{ event: "x", data: "a\n b" }]);
  });

  it("defaults the event name to message and ignores empty frames", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed("\n\ndata: 1\n\n"), [{ event: "message", data: "1" }]);
  });

  it("flush emits a trailing frame that lacks its blank line", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed('event: final\ndata: {"answer":"x"}'), []);
    assert.deepEqual(p.flush(), [{ event: "final", data: '{"answer":"x"}' }]);
    assert.deepEqual(p.flush(), []);
  });
});

describe("toStreamEvent", () => {
  it("maps each documented event", () => {
    assert.deepEqual(toStreamEvent({ event: "meta", data: '{"request_id":"r","conversation_id":"c"}' }), {
      type: "meta",
      request_id: "r",
      conversation_id: "c",
    });
    assert.deepEqual(toStreamEvent({ event: "status", data: '{"stage":"writing"}' }), { type: "status", stage: "writing" });
    assert.deepEqual(toStreamEvent({ event: "draft", data: '{"delta":"x"}' }), { type: "draft", delta: "x" });
    assert.deepEqual(toStreamEvent({ event: "draft_reset", data: "{}" }), { type: "draft_reset" });
    const fin = toStreamEvent({ event: "final", data: '{"answer":"done","answerable":true}' });
    assert.equal(fin?.type, "final");
    const err = toStreamEvent({ event: "error", data: '{"title":"Boom","status":500}' });
    assert.equal(err?.type, "error");
  });

  it("drops unknown events, unknown stages and bad JSON", () => {
    assert.equal(toStreamEvent({ event: "wat", data: "{}" }), null);
    assert.equal(toStreamEvent({ event: "status", data: '{"stage":"dancing"}' }), null);
    assert.equal(toStreamEvent({ event: "draft", data: "{nope" }), null);
    assert.equal(toStreamEvent({ event: "draft", data: "[1]" }), null);
  });
});
