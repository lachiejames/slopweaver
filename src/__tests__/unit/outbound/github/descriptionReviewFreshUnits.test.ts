/*
 * Reading a fresh description review's per-check ledger into the units the per-unit carry decides over. The carry
 * itself is `descriptionReviewUnitCarry.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { parseReviewEvidenceLedger } from "../../../../codex/reviewEvidenceLedger.js";
import { freshUnitsOf } from "../../../../outbound/github/descriptionReviewUnitCarry.js";

describe("freshUnitsOf", () => {
  it("pairs each packet unit with its per-check line", () => {
    const units = [
      { id: "title:1", text: "fix: a title" },
      { id: "body:1", text: "Line." },
    ];
    const ledger = unwrap(
      parseReviewEvidenceLedger({
        evidence: "body:1 1:ok 2:ok 3:ok 4:ok 5:broken -- two facts\ntitle:1 1:ok 2:ok 3:ok 4:ok 5:ok",
        lineShape: "per-check-v2",
        units,
        verdict: "BROKEN",
      }),
    );
    expect(unwrap(freshUnitsOf({ ledger, units }))).toEqual([
      { checks: ["ok", "ok", "ok", "ok", "ok"], id: "title:1", text: "fix: a title", why: null },
      { checks: ["ok", "ok", "ok", "ok", "broken"], id: "body:1", text: "Line.", why: "two facts" },
    ]);
  });

  it("refuses a one-verdict-per-unit ledger", () => {
    const units = [{ id: "body:1", text: "Line." }];
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence: "body:1 ok", lineShape: "unit-verdict-v1", units, verdict: "CLEAN" }),
    );
    expect(unwrapErr(freshUnitsOf({ ledger, units }))).toEqual(["the ledger gives body:1 no per-check line"]);
  });
});
