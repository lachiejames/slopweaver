/*
 * `github pr review-record` carrying a unit's verdict past an edit to another unit, end to end over a real pull
 * request checkout, a real packet repository and a real receipt store (`./prDescriptionReviewWorld.ts`). A CLEAN
 * review is recorded, the body gains a line, and a second review comes back BROKEN on the unchanged title.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { requireCleanDescriptionReview } from "../../../../../outbound/github/descriptionReviewGate.js";
import { receiptsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import { BODY, type DescriptionReviewWorld, descriptionReviewWorld } from "./prDescriptionReviewWorld.js";

const TITLE_TEXT = "fix(widgets): count every widget once";
const EDITED = BODY.replace("Counts each widget once.\n", "Counts each widget once.\n\nReads each board once.\n");

describe("a unit's verdict carried past an edit to another unit", () => {
  let world: DescriptionReviewWorld;

  beforeEach(() => {
    world = descriptionReviewWorld();
  });

  afterEach(() => {
    world.cleanUp();
  });

  /** Review the packet CLEAN, edit the body, and prepare it again for a second review. */
  async function cleanThenEdited(): Promise<Awaited<ReturnType<DescriptionReviewWorld["prepare"]>>> {
    const first = await world.prepare();
    world.codexPass({ ...first, artifactId: "pass-1", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);
    writeFileSync(world.bodyFile, EDITED);
    return world.prepare();
  }

  /** Review the edited packet BROKEN on `check` of the unchanged title, and record it. */
  async function brokenOnTitle({ check }: { check: number }): Promise<number> {
    const second = await cleanThenEdited();
    const brokenAt = { check, text: TITLE_TEXT };
    world.codexPass({ ...second, artifactId: "pass-2", brokenAt, verdict: "BROKEN" });
    return world.record({ reviewId: "pass-2", session: "writer" });
  }

  it("carries a check judged on the unit's own words, and opens the write over the edited body", async () => {
    expect(await brokenOnTitle({ check: 2 })).toBe(0);
    expect(world.printed.filter((line) => line.includes("carried"))).toStrictEqual([
      "  carried title:1 check(s) 2 from receipt id-2, which held the same text under the same review rules; the fresh review said: the claim is not in change/",
    ]);
    const { receipt } = unwrap(
      requireCleanDescriptionReview({ description: world.described({ body: EDITED }), home: world.home }),
    );
    expect([receipt.reviewId, receipt.verdict, receipt.schemaVersion]).toStrictEqual(["pass-2", "CLEAN", 7]);
  });

  // Check 1 reads a claim against the change set and the other units, which the edit can reframe.
  it("carries no check that reads the unit's place or the change set once another unit moved", async () => {
    expect(await brokenOnTitle({ check: 1 })).toBe(1);
    expect(world.printed.filter((line) => line.includes("carried"))).toStrictEqual([]);
    const failure = unwrapErr(
      requireCleanDescriptionReview({ description: world.described({ body: EDITED }), home: world.home }),
    );
    expect(failure.code).toBe("REVIEW_BROKEN");
  });

  // A receipt from before the unit ledger can be neither a source nor a later failure, so it never blocks the carry.
  it("still carries beside a stored schema-1 receipt", async () => {
    const second = await cleanThenEdited();
    const retired = JSON.stringify({ schemaVersion: 1, verdict: "BROKEN" });
    writeFileSync(join(receiptsDirectory({ home: world.home }), `${"7".repeat(64)}.json`), retired);
    world.codexPass({ ...second, artifactId: "pass-2", brokenAt: { check: 2, text: TITLE_TEXT }, verdict: "BROKEN" });
    expect(await world.record({ reviewId: "pass-2", session: "writer" })).toBe(0);
    expect(world.printed.filter((line) => line.includes("carried")).length).toBe(1);
    expect(world.diagnostics.filter((line) => line.startsWith("review-record: no unit verdict"))).toStrictEqual([]);
  });

  it("carries nothing, and says why, when a stored receipt does not read", async () => {
    const second = await cleanThenEdited();
    writeFileSync(join(receiptsDirectory({ home: world.home }), `${"7".repeat(64)}.json`), "{");
    world.codexPass({ ...second, artifactId: "pass-2", brokenAt: { check: 2, text: TITLE_TEXT }, verdict: "BROKEN" });
    expect(await world.record({ reviewId: "pass-2", session: "writer" })).toBe(1);
    expect(world.diagnostics.some((line) => line.startsWith("review-record: no unit verdict was carried"))).toBe(true);
  });
});
