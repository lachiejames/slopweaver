/*
 * The cited evidence a review read is bound into the packet's manifest, end to end through the real `review-prepare`
 * and `review-record` over a real checkout: the same description over other evidence is a new packet rather than one
 * already reviewed, the write still opens on the receipt it has, and a prepare names an earlier review of the same
 * description that was prepared and never recorded.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runGithubPrReviewPrepare } from "../../../../../cli/commands/github/prDescriptionReviewPrepareRun.js";
import { unwrap } from "../../../../../lib/result.js";
import { requireCleanDescriptionReview } from "../../../../../outbound/github/descriptionReviewGate.js";
import { type DescriptionReviewWorld, descriptionReviewWorld } from "./prDescriptionReviewWorld.js";

/** The opening of the line a prepare prints when an earlier review of this description was never recorded. */
const UNRECORDED = "description review: 1 earlier review(s) of this same description were prepared and never recorded";

describe("github pr review-prepare — the cited evidence a review read", () => {
  let world: DescriptionReviewWorld;
  let scratch = "";

  beforeEach(() => {
    world = descriptionReviewWorld();
    scratch = mkdtempSync(join(tmpdir(), "sw-evidence-"));
  });

  afterEach(() => {
    world.cleanUp();
    rmSync(scratch, { force: true, recursive: true });
  });

  /** Run `review-prepare` over the world, citing one evidence file holding `words`, and return its exit and output. */
  async function prepareCiting({ words }: { words: string }): Promise<{ exit: number; printed: string[] }> {
    const path = join(scratch, "owner-words.md");
    writeFileSync(path, words);
    const before = world.printed.length;
    const rest = [...world.prepareArgs(), "--evidence", path];
    const exit = await runGithubPrReviewPrepare({ deps: world.depsFor({ session: "writer" }), rest });
    return { exit, printed: world.printed.slice(before) };
  }

  it("prepares a new packet when only the cited evidence changed since the recorded review", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);
    const again = await prepareCiting({ words: "The owner asked for this.\n" });
    expect([again.exit, again.printed.some((line) => line.startsWith(UNRECORDED))]).toStrictEqual([0, false]);
    const admitted = unwrap(requireCleanDescriptionReview({ description: world.described(), home: world.home }));
    expect([admitted.kind, admitted.receipt.reviewId]).toStrictEqual(["exact", "pass-1"]);
  });

  it("names an earlier review of the same description that was prepared and never recorded", async () => {
    const first = await prepareCiting({ words: "The owner asked for this.\n" });
    expect([first.exit, first.printed.some((line) => line.startsWith(UNRECORDED))]).toStrictEqual([0, false]);
    const second = await prepareCiting({ words: "The owner asked for something more.\n" });
    expect(second.exit).toBe(0);
    expect(second.printed[0]).toBe(
      `${UNRECORDED}, the newest id-1 at 2026-11-17T01:00:00.000Z, so no unit's verdict can carry from them; a unit ` +
        "carry reads only a review `github pr review-record` recorded",
    );
  });
});
