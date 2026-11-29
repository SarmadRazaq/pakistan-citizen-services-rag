import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { groupByDate, groupFor } from "./groups.ts";

// Local-time constructors: the grouping is by the viewer's calendar day, so the tests are too.
const NOW = new Date(2026, 10, 28, 15, 30); // Sat 28 Nov 2026, 15:30
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

describe("groupFor", () => {
  it("today covers early morning and the current minute", () => {
    assert.equal(groupFor(at(2026, 11, 28, 0), NOW), "Today");
    assert.equal(groupFor(NOW.toISOString(), NOW), "Today");
  });
  it("yesterday starts at local midnight", () => {
    assert.equal(groupFor(at(2026, 11, 27, 23), NOW), "Yesterday");
    assert.equal(groupFor(at(2026, 11, 27, 0), NOW), "Yesterday");
  });
  it("2 to 7 days ago is Previous 7 days, 8+ is Older", () => {
    assert.equal(groupFor(at(2026, 11, 26), NOW), "Previous 7 days");
    assert.equal(groupFor(at(2026, 11, 21), NOW), "Previous 7 days");
    assert.equal(groupFor(at(2026, 11, 20), NOW), "Older");
    assert.equal(groupFor(at(2025, 1, 1), NOW), "Older");
  });
  it("future and invalid dates fall back to Today", () => {
    assert.equal(groupFor(at(2026, 12, 5), NOW), "Today");
    assert.equal(groupFor("not a date", NOW), "Today");
  });
  it("is stable across a month boundary", () => {
    const first = new Date(2026, 11, 1, 9);
    assert.equal(groupFor(at(2026, 11, 30), first), "Yesterday");
  });
});

describe("groupByDate", () => {
  it("orders groups, keeps item order and drops empty groups", () => {
    const items = [
      { id: "a", updated_at: at(2026, 11, 28, 14) },
      { id: "b", updated_at: at(2026, 11, 28, 9) },
      { id: "c", updated_at: at(2026, 11, 22) },
      { id: "d", updated_at: at(2026, 9, 1) },
    ];
    const groups = groupByDate(items, NOW);
    assert.deepEqual(
      groups.map((g) => [g.label, g.items.map((i) => i.id)]),
      [
        ["Today", ["a", "b"]],
        ["Previous 7 days", ["c"]],
        ["Older", ["d"]],
      ],
    );
  });
  it("returns nothing for an empty list", () => {
    assert.deepEqual(groupByDate([], NOW), []);
  });
});
