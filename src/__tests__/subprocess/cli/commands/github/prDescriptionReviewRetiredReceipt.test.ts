/*
 * The write verbs' check over a receipt store holding a retired schema-1 file, end to end over a real pull request
 * checkout, a real packet repository and a real receipt store (`./prDescriptionReviewWorld.ts`). A retired file is
 * passed over and named: it never voids the CLEAN review beside it and is never read as a pass, while a file that
 * could be the newest receipt still refuses every carry.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import {
  descriptionManifestFor,
  requireCleanDescriptionReview,
} from "../../../../../outbound/github/descriptionReviewGate.js";
import { receiptsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import { BODY, commitAll, type DescriptionReviewWorld, descriptionReviewWorld } from "./prDescriptionReviewWorld.js";

const RETIRED = JSON.stringify({ schemaVersion: 1, verdict: "CLEAN" });

describe("the write check over a store holding a retired receipt", () => {
  let world: DescriptionReviewWorld;

  beforeEach(() => {
    world = descriptionReviewWorld();
  });

  afterEach(() => {
    world.cleanUp();
  });

  /** Write `text` as a stored receipt file under `digest`, and return its path. */
  function storedFile({ digest, text }: { digest: string; text: string }): string {
    mkdirSync(receiptsDirectory({ home: world.home }), { recursive: true });
    const path = join(receiptsDirectory({ home: world.home }), `${digest}.json`);
    writeFileSync(path, text);
    return path;
  }

  /** The line naming a retired file the carries passed over. */
  function skippedLine({ path }: { path: string }): string {
    return (
      `skipped ${path}: top-level schemaVersion 1 predates the oldest carriable description-review receipt schema 2, ` +
      "so it is never a carry's source"
    );
  }

  /** Review the description over a branch adding a guide, then trim one sentence from the guide it never names. */
  async function reviewThenTrimGuide(): Promise<void> {
    mkdirSync(join(world.repo, "docs"));
    writeFileSync(join(world.repo, "docs", "guide.md"), "# Guide\n\nCounts once. Retries three times.\n");
    commitAll({ message: "guide", repo: world.repo });
    writeFileSync(world.bodyFile, BODY);
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);
    writeFileSync(join(world.repo, "docs", "guide.md"), "# Guide\n\nCounts once.\n");
    commitAll({ message: "trim the guide", repo: world.repo });
  }

  it("still carries the CLEAN review beside a retired receipt, and names the file it passed over", async () => {
    await reviewThenTrimGuide();
    const path = storedFile({ digest: "7".repeat(64), text: RETIRED });
    const carried = unwrap(requireCleanDescriptionReview({ description: world.described(), home: world.home }));
    expect([carried.kind, carried.receipt.reviewId]).toStrictEqual(["carried", "pass-1"]);
    expect(carried).toMatchObject({ skippedReceipts: [skippedLine({ path })] });
  });

  it("still carries when the retired file sits under the digest of the packet the write sends", async () => {
    await reviewThenTrimGuide();
    const described = world.described();
    const { writeManifestSha256 } = unwrap(descriptionManifestFor({ description: described }));
    const path = storedFile({ digest: writeManifestSha256, text: RETIRED });
    const carried = unwrap(requireCleanDescriptionReview({ description: described, home: world.home }));
    expect([carried.kind, carried.receipt.reviewId]).toStrictEqual(["carried", "pass-1"]);
    expect(carried).toMatchObject({ skippedReceipts: [skippedLine({ path })] });
  });

  it("reads a store holding only a retired receipt as no review, naming the file once", () => {
    const described = world.described();
    const { writeManifestSha256 } = unwrap(descriptionManifestFor({ description: described }));
    const path = storedFile({ digest: writeManifestSha256, text: RETIRED });
    const failure = unwrapErr(requireCleanDescriptionReview({ description: described, home: world.home }));
    expect(failure).toMatchObject({ code: "REVIEW_MISSING", skippedReceipts: [skippedLine({ path })] });
  });

  it("refuses the write beside a receipt file that does not parse, and names it in the refusal", async () => {
    await reviewThenTrimGuide();
    const path = storedFile({ digest: "7".repeat(64), text: "{" });
    const failure = unwrapErr(requireCleanDescriptionReview({ description: world.described(), home: world.home }));
    expect(failure.code).toBe("RECEIPT_UNREADABLE");
    expect(failure.message).toContain(`description review receipt ${path}: `);
    expect(failure.message).toContain("until it reads or is moved out of the receipts directory");
  });
});
