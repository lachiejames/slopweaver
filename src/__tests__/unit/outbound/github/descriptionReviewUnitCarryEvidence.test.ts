/*
 * Which earlier description review is over the same evidence as a fresh one, so its per-unit verdicts may carry:
 * the change digest, the written rules, the repository and the cited evidence bind it, the title and body never do.
 * Split from `descriptionReviewUnitCarry.test.ts`, which holds the carry decision itself. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { evidenceBoundManifest } from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import type { DescriptionReviewManifest } from "../../../../outbound/github/descriptionReviewTypes.js";
import { sameUnitCarryEvidence } from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import { manifestOf } from "../../../descriptionReviewUnitCarryFixture.js";

describe("sameUnitCarryEvidence", () => {
  it("ignores the title and body digests", () => {
    expect(
      sameUnitCarryEvidence({
        changeComparedElsewhere: false,
        reviewed: manifestOf({ body: "one", title: "fix: one" }),
        want: manifestOf({ body: "two", title: "fix: two" }),
      }),
    ).toBe(true);
  });

  it("binds the change digest, the rules and the repository", () => {
    const want = manifestOf();
    const same = ({ reviewed }: { reviewed: DescriptionReviewManifest }): boolean =>
      sameUnitCarryEvidence({ changeComparedElsewhere: false, reviewed, want });
    expect([
      same({ reviewed: manifestOf({ changeDigest: "d".repeat(64) }) }),
      same({ reviewed: manifestOf({ rulesSha256: "s".repeat(64) }) }),
      same({ reviewed: manifestOf({ repository: "acme/gadgets" }) }),
    ]).toEqual([false, false, false]);
  });

  it("ignores the change digest only when the edits were compared elsewhere, and still binds the rules", () => {
    const want = manifestOf();
    expect([
      sameUnitCarryEvidence({
        changeComparedElsewhere: true,
        reviewed: manifestOf({ changeDigest: "d".repeat(64) }),
        want,
      }),
      sameUnitCarryEvidence({
        changeComparedElsewhere: true,
        reviewed: manifestOf({ changeDigest: "d".repeat(64), rulesSha256: "s".repeat(64) }),
        want,
      }),
    ]).toEqual([true, false]);
  });

  it("binds the cited evidence, so a packet that added or changed an evidence file is other evidence", () => {
    const bound = ({ contents }: { contents: string }): DescriptionReviewManifest =>
      evidenceBoundManifest({ evidence: [{ contents, name: "record.md" }], writeManifest: manifestOf() });
    const want = bound({ contents: "the record" });
    expect([
      sameUnitCarryEvidence({ changeComparedElsewhere: false, reviewed: bound({ contents: "the record" }), want }),
      sameUnitCarryEvidence({ changeComparedElsewhere: false, reviewed: bound({ contents: "amended" }), want }),
      sameUnitCarryEvidence({ changeComparedElsewhere: false, reviewed: manifestOf(), want }),
      sameUnitCarryEvidence({ changeComparedElsewhere: true, reviewed: bound({ contents: "amended" }), want }),
    ]).toEqual([true, false, false, false]);
  });
});
