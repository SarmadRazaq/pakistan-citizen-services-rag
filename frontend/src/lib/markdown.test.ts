import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseInline, parseMarkdown, plainText, safeHref } from "./markdown.ts";

describe("parseInline", () => {
  it("handles bold, italic, code and links", () => {
    const n = parseInline("a **b** *c* `d` [e](https://x.pk/p)");
    assert.deepEqual(
      n.map((x) => x.t),
      ["text", "b", "text", "i", "text", "code", "text", "a"],
    );
  });
  it("drops unsafe link targets to plain text", () => {
    const n = parseInline("[x](javascript:alert(1))");
    assert.ok(n.every((x) => x.t !== "a"));
    assert.equal(safeHref("javascript:alert(1)"), null);
    assert.equal(safeHref("https://nadra.gov.pk"), "https://nadra.gov.pk");
  });
  it("leaves citation markers and stray stars alone", () => {
    assert.deepEqual(parseInline("fee [S1] 5 * 3"), [{ t: "text", text: "fee [S1] 5 * 3" }]);
  });
  it("never produces html: angle brackets stay text", () => {
    assert.deepEqual(parseInline("<img src=x onerror=1>"), [{ t: "text", text: "<img src=x onerror=1>" }]);
  });
});

describe("parseMarkdown", () => {
  it("parses paragraphs, headings and lists", () => {
    const b = parseMarkdown("## Fees\n\nPay now.\n\n- one\n- two\n  - nested\n\n1. a\n2. b");
    assert.deepEqual(
      b.map((x) => x.t),
      ["h", "p", "list", "list"],
    );
    const ul = b[2];
    assert.ok(ul.t === "list" && !ul.ordered && ul.items.length === 2 && ul.items[1].sub !== null);
  });
  it("parses a GFM table", () => {
    const b = parseMarkdown("| Type | Fee |\n|---|--:|\n| Normal | 4,500 |\n| Urgent | 9,000 |");
    assert.equal(b.length, 1);
    const t = b[0];
    assert.ok(t.t === "table" && t.rows.length === 2 && t.align[1] === "right");
  });
  it("keeps an unterminated code fence (mid-stream) as code", () => {
    const b = parseMarkdown("```\nline 1\nline 2");
    assert.deepEqual(b, [{ t: "code", lang: "", text: "line 1\nline 2" }]);
  });
  it("keeps Urdu text and soft line breaks in one paragraph", () => {
    const b = parseMarkdown("فیس کتنی ہے\nدوسری لائن");
    assert.equal(b.length, 1);
    assert.equal(b[0].t, "p");
  });
});

describe("plainText", () => {
  it("drops markers and markup but keeps the sentences", () => {
    const t = plainText("Fee is **Rs 9,000** [S1].\n\n- one [S2]\n- two");
    assert.equal(t, "Fee is Rs 9,000.\n\none. two");
  });
});
