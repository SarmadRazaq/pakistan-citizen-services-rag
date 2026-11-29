import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isAmountCell } from "./amount.ts";

describe("isAmountCell", () => {
  it("accepts plain numbers and amounts", () => {
    for (const t of ["1,150", "PKR 1,150", "PKR1,150", "Rs. 500", "Rs 2,000.50", "1,150 PKR", "12%", " 3 ", "روپے 500", "500 روپے", "۱۲۰۰", "PKR 1,150 [S1]", "1,150[S1][S2]"]) {
      assert.equal(isAmountCell(t), true, t);
    }
  });
  it("rejects text cells", () => {
    for (const t of ["", "PKR", "Fee", "Within 7 days", "PKR 1,150 for a new licence", "See section 4", "1-2 weeks", "CNIC"]) {
      assert.equal(isAmountCell(t), false, t);
    }
  });
});
