/*
 * What review-prepare says about an earlier review of the same description that was prepared and never recorded: the
 * pure decision over the records, and the store read beside it. Synthetic values under a throwaway home.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changeDigestOf } from "../../../../outbound/github/descriptionChangeDigest.js";
import { buildDescriptionManifest, manifestSha256Of } from "../../../../outbound/github/descriptionReview.js";
import { evidenceBoundManifest } from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import { preparationsDirectory, writePreparationRecord } from "../../../../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewPreparation,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  readUnrecordedReviewNotice,
  UNREADABLE_PREPARATIONS_NAMED,
  unreadablePreparationsNotice,
  unrecordedReviewNotice,
} from "../../../../outbound/github/descriptionReviewUnrecorded.js";

/** A manifest over `body` and one cited evidence file, every other field fixed. */
function manifestOf({ body, evidence }: { body: string; evidence: string }): DescriptionReviewManifest {
  return evidenceBoundManifest({
    evidence: [{ contents: evidence, name: "record.md" }],
    writeManifest: buildDescriptionManifest({
      baseBranch: "main",
      body,
      changeDigest: changeDigestOf({ entries: [] }),
      comments: [],
      existingComments: [],
      images: [],
      repository: "acme/widgets",
      rulesSha256: "r".repeat(64),
      title: "fix: a title",
    }),
  });
}

/** A schema-11 preparation over `manifest` on branch `feature`, prepared at `createdAtIso`. */
function preparationOf({
  manifest,
  preparationId,
  createdAtIso,
}: {
  manifest: DescriptionReviewManifest;
  preparationId: string;
  createdAtIso: string;
}): DescriptionReviewPreparation {
  return {
    baseSha: "1".repeat(40),
    createdAtIso,
    headBranch: "feature",
    headSha: "2".repeat(40),
    historicalReviewThreadIds: [],
    manifest,
    manifestSha256: manifestSha256Of({ manifest }),
    preparationId,
    preparedBy: null,
    schemaVersion: 11,
  };
}

const WANT = manifestOf({ body: "A body.", evidence: "the record, amended" });
const EARLIER = preparationOf({
  createdAtIso: "2026-12-01T01:00:00.000Z",
  manifest: manifestOf({ body: "A body.", evidence: "the record" }),
  preparationId: "a0000001-0000-4000-8000-000000000001",
});
const LATER = preparationOf({
  createdAtIso: "2026-12-01T02:00:00.000Z",
  manifest: manifestOf({ body: "A body.", evidence: "the record, again" }),
  preparationId: "a0000002-0000-4000-8000-000000000002",
});

describe("unrecordedReviewNotice", () => {
  it("names the count and the newest unrecorded preparation of the same description, whatever its evidence", () => {
    expect(
      unrecordedReviewNotice({ preparations: [LATER, EARLIER], recordedManifests: new Set(), want: WANT }),
    ).toStrictEqual([
      "description review: 2 earlier review(s) of this same description were prepared and never recorded, the newest " +
        "a0000002-0000-4000-8000-000000000002 at 2026-12-01T02:00:00.000Z, so no unit's verdict can carry from them; a " +
        "unit carry reads only a review `github pr review-record` recorded",
    ]);
  });

  it("says nothing of a recorded preparation, or one of another description", () => {
    const other = preparationOf({
      createdAtIso: "2026-12-01T03:00:00.000Z",
      manifest: manifestOf({ body: "Another body.", evidence: "the record" }),
      preparationId: "a0000003-0000-4000-8000-000000000003",
    });
    expect(
      unrecordedReviewNotice({
        preparations: [EARLIER, other],
        recordedManifests: new Set([EARLIER.manifestSha256]),
        want: WANT,
      }),
    ).toStrictEqual([]);
  });
});

describe("readUnrecordedReviewNotice", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "unrecorded-review-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  /** Write `preparation` into its own directory under the store. */
  function store({ preparation }: { preparation: DescriptionReviewPreparation }): void {
    const directory = join(preparationsDirectory({ home }), preparation.preparationId);
    mkdirSync(directory, { recursive: true });
    writePreparationRecord({ directory, preparation });
  }

  it("says nothing over a home with no store", () => {
    expect(readUnrecordedReviewNotice({ home, want: WANT })).toStrictEqual([]);
  });

  it("reads the stored preparations, passing over a reaped one and naming one that does not read", () => {
    store({ preparation: EARLIER });
    mkdirSync(join(preparationsDirectory({ home }), ".trash-reaped"));
    const broken = join(preparationsDirectory({ home }), "a0000009-0000-4000-8000-000000000009");
    mkdirSync(broken);
    writeFileSync(join(broken, "preparation.json"), "{");
    expect(readUnrecordedReviewNotice({ home, want: WANT })).toStrictEqual([
      "description review: 1 earlier review(s) of this same description were prepared and never recorded, the newest " +
        "a0000001-0000-4000-8000-000000000001 at 2026-12-01T01:00:00.000Z, so no unit's verdict can carry from them; a " +
        "unit carry reads only a review `github pr review-record` recorded",
      `description review: 1 preparation record(s) under ${preparationsDirectory({ home })} do not read ` +
        "(a0000009-0000-4000-8000-000000000009), so an unrecorded earlier review of this description may go unnamed",
    ]);
  });
});

describe("unreadablePreparationsNotice", () => {
  it("says nothing when every preparation read", () => {
    expect(unreadablePreparationsNotice({ directory: "/store", unreadable: [] })).toStrictEqual([]);
  });

  it("names every id when there are no more than it names", () => {
    expect(UNREADABLE_PREPARATIONS_NAMED).toBe(3);
    expect(unreadablePreparationsNotice({ directory: "/store", unreadable: ["p1", "p2", "p3"] })).toStrictEqual([
      "description review: 3 preparation record(s) under /store do not read (p1, p2, p3), so an unrecorded earlier " +
        "review of this description may go unnamed",
    ]);
  });

  it("names the first ids and counts the rest past the bound", () => {
    expect(
      unreadablePreparationsNotice({ directory: "/store", unreadable: ["p1", "p2", "p3", "p4", "p5"] }),
    ).toStrictEqual([
      "description review: 5 preparation record(s) under /store do not read (p1, p2, p3 and 2 more), so an " +
        "unrecorded earlier review of this description may go unnamed",
    ]);
  });
});
