/*
 * Which earlier description review a per-unit carry may read, and whether it read the same evidence as a fresh one.
 * The head branch, then the packet schema, packet README, repository and written rules bind a source at all; the edit and the
 * cited evidence then decide whether it is over the same evidence or the same rules only, which sets the checks it
 * may carry. The title and body bind neither. Split from `descriptionReviewUnitCarry.test.ts`, which holds the carry
 * decision itself. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import type { DescriptionPatchReading } from "../../../../outbound/github/descriptionPatchEvidence.js";
import { evidenceBoundManifest } from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import type { DescriptionReviewManifest } from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  newestUnitCarrySource,
  sameUnitCarryEvidence,
  type UnitCarryContext,
} from "../../../../outbound/github/descriptionReviewUnitCarryEvidence.js";
import {
  BRANCH,
  CONTEXT,
  MOVED_PATCH,
  manifestOf,
  source,
  stored,
} from "../../../descriptionReviewUnitCarryFixture.js";

describe("newestUnitCarrySource's rules binding", () => {
  const units = [stored({ id: "body:1", text: "Line." })];
  const bound = ({ contents }: { contents: string }): DescriptionReviewManifest =>
    evidenceBoundManifest({ evidence: [{ contents, name: "record.md" }], writeManifest: manifestOf() });
  const context: UnitCarryContext = { ...CONTEXT, manifest: bound({ contents: "the record" }) };

  it("takes a source whose cited evidence or edit moved, as same rules only", () => {
    const evidenceOf = ({
      manifest,
      reviewedChange = CONTEXT.change,
    }: {
      manifest: DescriptionReviewManifest;
      reviewedChange?: DescriptionPatchReading;
    }): string => {
      const match = newestUnitCarrySource({ context, sources: [source({ manifest, reviewedChange, units })] });
      if (match === undefined) {
        return "none";
      }
      return match.evidence;
    };
    expect([
      evidenceOf({ manifest: bound({ contents: "the record" }) }),
      evidenceOf({ manifest: manifestOf() }),
      evidenceOf({ manifest: bound({ contents: "amended" }) }),
      evidenceOf({
        manifest: evidenceBoundManifest({
          evidence: [{ contents: "the record", name: "record.md" }],
          writeManifest: manifestOf({ changeDigest: "d".repeat(64) }),
        }),
        reviewedChange: { entries: CONTEXT.change.entries, patch: MOVED_PATCH },
      }),
    ]).toStrictEqual(["same-evidence", "same-rules", "same-rules", "same-rules"]);
  });

  it("binds the head branch separately from the rules, so the same rules and evidence on another branch is no source", () => {
    const manifest = bound({ contents: "the record" });
    const own = newestUnitCarrySource({ context, sources: [source({ manifest, units })] })!;
    expect([
      [own.source.headBranch, own.evidence],
      newestUnitCarrySource({ context, sources: [source({ headBranch: "another-fix", manifest, units })] }),
    ]).toStrictEqual([[BRANCH, "same-evidence"], undefined]);
  });

  it("binds the repository, the rules digest, the packet schema and the packet README", () => {
    const sources = [
      source({ manifest: bound({ contents: "the record" }), preparationSchemaVersion: 9, units }),
      source({ manifest: bound({ contents: "the record" }), packetReadmeSha256: "b".repeat(64), units }),
      source({ manifest: manifestOf({ repository: "acme/gadgets" }), units }),
      source({ manifest: manifestOf({ rulesSha256: "s".repeat(64) }), units }),
    ];
    expect(sources.map((one) => newestUnitCarrySource({ context, sources: [one] }))).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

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
