/*
 * `github pr review-record` carrying a unit's verdict past an edit to another unit, end to end over a real pull
 * request checkout, a real packet repository and a real receipt store (`./prDescriptionReviewWorld.ts`). A CLEAN
 * review is recorded, the body gains a line, and a second review comes back BROKEN on the unchanged title. One case
 * records a second branch's review between the two, the way two branches under review at once did.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runGithubPrReviewPrepare } from "../../../../../cli/commands/github/prDescriptionReviewPrepareRun.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { requireCleanDescriptionReview } from "../../../../../outbound/github/descriptionReviewGate.js";
import { preparationsDirectory, receiptsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import { gitInTemp } from "../../../../tempGitRepo.js";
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
    expect([receipt.reviewId, receipt.verdict, receipt.schemaVersion]).toStrictEqual(["pass-2", "CLEAN", 8]);
  });

  // Check 1 reads the unit's claim against the change set: another unit's edit leaves both alone, so it carries.
  it("carries check 1 on the unchanged title when only another unit changed over the same change set", async () => {
    expect(await brokenOnTitle({ check: 1 })).toBe(0);
    expect(world.printed.filter((line) => line.includes("carried"))).toStrictEqual([
      "  carried title:1 check(s) 1 from receipt id-2, which held the same text under the same review rules; the fresh review said: the claim is not in change/",
    ]);
  });

  // Check 4 reads the whole description against the evidence, which another unit's edit changes.
  it("carries no check that reads the whole description once another unit moved", async () => {
    expect(await brokenOnTitle({ check: 4 })).toBe(1);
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

  // Two branches under review at once: B's receipt, recorded between A's two passes, is the newest under the same
  // rules and holds none of A's units, so a carry ranked across branches finds nothing to carry.
  it("carries body:1 check 2 from its own branch's receipt id-2, though branch other recorded a newer one", async () => {
    const first = await world.prepare();
    world.codexPass({ ...first, artifactId: "pass-1", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);
    gitInTemp({ args: ["branch", "other", "feature"], cwd: world.repo });
    writeFileSync(world.bodyFile, BODY.replace("widget", "gadget"));
    const other = await world.prepare({ branch: "other" });
    world.codexPass({ ...other, artifactId: "pass-2", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-2", session: "writer" })).toBe(0);
    writeFileSync(world.bodyFile, EDITED);
    const second = await world.prepare();
    const brokenAt = { check: 2, text: "Counts each widget once." };
    world.codexPass({ ...second, artifactId: "pass-3", brokenAt, verdict: "BROKEN" });
    expect(await world.record({ reviewId: "pass-3", session: "writer" })).toBe(0);
    expect(world.printed.filter((line) => line.includes("carried"))).toStrictEqual([
      "  carried body:1 check(s) 2 from receipt id-2, which held the same text under the same review rules; the fresh review said: the claim is not in change/",
    ]);
  });

  // The branch a packet records picks the receipts its carry reads, so a label naming another branch's head would
  // carry from that branch: `--head feature --branch other`, with `other` at another commit, prepares nothing.
  it("prepares nothing when --branch names a branch at another commit than --head", async () => {
    gitInTemp({ args: ["branch", "other", "main"], cwd: world.repo });
    const rest = world
      .prepareArgs({ branch: "other" })
      .map((arg, at, all) => (all[at - 1] === "--head" ? "feature" : arg));
    const exit = await runGithubPrReviewPrepare({ deps: world.depsFor({ session: "writer" }), rest });
    expect(exit).toBe(1);
    expect(
      world.diagnostics.filter((line) => line.startsWith("--branch other is not the branch under review")),
    ).toHaveLength(1);
    expect(existsSync(preparationsDirectory({ home: world.home }))).toBe(false);
  });

  it("carries nothing, and says why, when a stored receipt does not read", async () => {
    const second = await cleanThenEdited();
    writeFileSync(join(receiptsDirectory({ home: world.home }), `${"7".repeat(64)}.json`), "{");
    world.codexPass({ ...second, artifactId: "pass-2", brokenAt: { check: 2, text: TITLE_TEXT }, verdict: "BROKEN" });
    expect(await world.record({ reviewId: "pass-2", session: "writer" })).toBe(1);
    expect(world.diagnostics.some((line) => line.startsWith("review-record: no unit verdict was carried"))).toBe(true);
  });
});
