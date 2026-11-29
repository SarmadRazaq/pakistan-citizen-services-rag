import assert from "node:assert/strict";
import { test } from "node:test";

import { docFilter, docParam } from "./askdoc.ts";

test("without a pinned document the chosen scope is sent and doc_ids is null", () => {
  assert.deepEqual(docFilter(null, "mine"), { scope: "mine", doc_ids: null });
});

test("a pinned document sends its id and searches all scopes", () => {
  assert.deepEqual(docFilter({ id: "d1", name: "a.pdf" }, "mine"), { scope: "all", doc_ids: ["d1"] });
  assert.deepEqual(docFilter({ id: "d1", name: "a.pdf" }, "public"), { scope: "all", doc_ids: ["d1"] });
});

test("docParam accepts plain ids and rejects junk", () => {
  assert.equal(docParam("abc-123_X"), "abc-123_X");
  assert.equal(docParam(null), null);
  assert.equal(docParam(""), null);
  assert.equal(docParam("<script>"), null);
  assert.equal(docParam("a".repeat(65)), null);
});
