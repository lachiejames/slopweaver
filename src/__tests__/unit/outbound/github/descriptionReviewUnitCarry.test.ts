/*
 * The per-unit carry: a check a fresh description review broke on a unit carries forward as ok when the newest
 * earlier review under the same rules on the same head branch held it on byte-identical text, and the check's own
 * dependency on that source holds. A source over other evidence is `descriptionReviewUnitCarrySameRules.test.ts`;
 * reading the fresh ledger is `descriptionReviewFreshUnits.test.ts`; which checks carry from one branch's source is
 * `descriptionReviewUnitCarryDecide.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { changeDigestOf } from "../../../../outbound/github/descriptionChangeDigest.js";
import { descriptionReceiptOf, manifestSha256Of } from "../../../../outbound/github/descriptionReview.js";
import { isDescriptionReviewReceipt } from "../../../../outbound/github/descriptionReviewShapes.js";
import type {
  DescriptionReviewManifest,
  DigestBoundUnitLedgerReceipt,
  SelfContainedReceipt,
  UnitLedgerReceipt,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  decideUnitCarry,
  type FreshReviewedUnit,
  unitCarryNoticeLines,
} from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import {
  newestUnitCarrySource,
  type UnitCarryContext,
  type UnitLedgerSource,
} from "../../../../outbound/github/descriptionReviewUnitCarryEvidence.js";
import {
  branchlessUnitLedgerReceiptOf,
  unitLedgerReceiptOf,
  unitLedgerSourcesOf,
} from "../../../../outbound/github/descriptionReviewUnitCarryReceipts.js";
import {
  BRANCH,
  CONTEXT,
  DEPENDENCIES,
  fresh,
  MOVED_PATCH,
  manifestOf,
  PATCH,
  REBASED_EDIT,
  REVIEWED_EDIT,
  source,
  stored,
} from "../../../descriptionReviewUnitCarryFixture.js";

describe("newestUnitCarrySource over a rebase", () => {
  const units = [stored({ id: "body:1", text: "Line." })];
  const rebased: UnitCarryContext = {
    ...CONTEXT,
    change: { entries: [REBASED_EDIT], patch: PATCH },
    manifest: manifestOf({ body: "fresh body", changeDigest: "d".repeat(64) }),
  };

  it("takes a schema-7 source whose edit is the same though the base moved both blobs, as same evidence", () => {
    const patchBound = source({ reviewedChange: { entries: [REVIEWED_EDIT], patch: PATCH }, units });
    const match = newestUnitCarrySource({ context: rebased, sources: [patchBound] })!;
    expect([match.source.receiptId, match.evidence]).toStrictEqual(["R_1", "same-evidence"]);
  });

  it("takes a source whose edit differs as same rules only", () => {
    const edited = source({
      receiptId: "R_edit",
      reviewedChange: { entries: [REVIEWED_EDIT], patch: MOVED_PATCH },
      units,
    });
    expect(newestUnitCarrySource({ context: rebased, sources: [edited] })!.evidence).toBe("same-rules");
  });
});

describe("newestUnitCarrySource", () => {
  const units = [stored({ id: "body:1", text: "Line." })];

  it("never takes a source on another head branch, however new, nor one whose branch differs only in case", () => {
    const sources = [
      source({ receiptId: "R_own", recordedAtIso: "2026-11-30T01:00:00Z", units }),
      source({ headBranch: "another-fix", receiptId: "R_other", recordedAtIso: "2026-11-30T02:00:00Z", units }),
      source({ headBranch: BRANCH.toUpperCase(), receiptId: "R_case", recordedAtIso: "2026-11-30T03:00:00Z", units }),
    ];
    expect([
      newestUnitCarrySource({ context: CONTEXT, sources })!.source.receiptId,
      newestUnitCarrySource({ context: CONTEXT, sources: sources.slice(1) }),
    ]).toStrictEqual(["R_own", undefined]);
  });

  it("never takes a source on another packet schema, README, repository or rules digest", () => {
    const sources = [
      source({ preparationSchemaVersion: 7, receiptId: "R_schema", units }),
      source({ packetReadmeSha256: "b".repeat(64), receiptId: "R_readme", units }),
      source({ manifest: manifestOf({ repository: "acme/gadgets" }), receiptId: "R_repository", units }),
      source({ manifest: manifestOf({ rulesSha256: "s".repeat(64) }), receiptId: "R_rules", units }),
    ];
    expect(newestUnitCarrySource({ context: CONTEXT, sources })).toBe(undefined);
  });

  it("takes the newest source under the same rules, then the higher receipt id on a tie", () => {
    const sources = [
      source({ receiptId: "R_old", recordedAtIso: "2026-11-30T01:00:00Z", units }),
      source({ receiptId: "R_a", recordedAtIso: "2026-11-30T02:00:00Z", units }),
      source({ receiptId: "R_b", recordedAtIso: "2026-11-30T02:00:00Z", units }),
    ];
    expect(newestUnitCarrySource({ context: CONTEXT, sources })!.source.receiptId).toBe("R_b");
  });

  it("never reaches behind a newer source under the same rules to an older one over the same evidence", () => {
    const sources = [
      source({ receiptId: "R_same_evidence", recordedAtIso: "2026-11-30T01:00:00Z", units }),
      source({
        manifest: manifestOf({ changeDigest: "d".repeat(64) }),
        receiptId: "R_same_rules",
        recordedAtIso: "2026-11-30T02:00:00Z",
        reviewedChange: { entries: [REVIEWED_EDIT], patch: MOVED_PATCH },
        units,
      }),
    ];
    const match = newestUnitCarrySource({ context: CONTEXT, sources })!;
    expect([match.source.receiptId, match.evidence]).toStrictEqual(["R_same_rules", "same-rules"]);
  });
});

describe("decideUnitCarry", () => {
  it("a later failure blocks only its own head branch", () => {
    const older = source({ receiptId: "R_old", units: [stored({ id: "body:1", text: "Kept." })] });
    // Under another rules digest, so the later receipt is never the source and only its failure is in play.
    const later = ({ headBranch, broken }: { headBranch: string; broken: number[] }): UnitLedgerSource =>
      source({
        headBranch,
        manifest: manifestOf({ rulesSha256: "s".repeat(64) }),
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:00:00Z",
        units: [stored({ broken, id: "body:1", text: "Kept." })],
      });
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const carriedFrom = (newer: UnitLedgerSource): readonly string[] =>
      decideUnitCarry({
        context: CONTEXT,
        freshUnits,
        sources: [older, newer],
        dependencies: DEPENDENCIES,
      }).carried.map((one) => one.fromReceiptId);
    expect([
      carriedFrom(later({ broken: [5], headBranch: BRANCH })),
      carriedFrom(later({ broken: [5], headBranch: "another-fix" })),
    ]).toStrictEqual([[], ["R_old"]]);
  });

  it("a later failure blocks only the check it failed, so a later privacy break leaves check 5 carrying", () => {
    const older = source({ receiptId: "R_old", units: [stored({ id: "body:1", text: "Kept." })] });
    // Under another rules digest, so the later receipt is never the source and only its failure is in play.
    const later = ({ broken }: { broken: number[] }): UnitLedgerSource =>
      source({
        manifest: manifestOf({ rulesSha256: "s".repeat(64) }),
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:00:00Z",
        units: [stored({ broken, id: "body:1", text: "Kept." })],
      });
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const carriedChecks = ({ newer }: { newer: UnitLedgerSource }): readonly (readonly number[])[] =>
      decideUnitCarry({
        context: CONTEXT,
        freshUnits,
        sources: [older, newer],
        dependencies: DEPENDENCIES,
      }).carried.map((one) => one.carriedChecks);
    expect([
      carriedChecks({ newer: later({ broken: [3] }) }),
      carriedChecks({ newer: later({ broken: [5] }) }),
    ]).toStrictEqual([[[5]], []]);
  });

  it("carries each interleaved branch from its own newest receipt, as two branches under review at once recorded them", () => {
    // The measured order: branch A held comment:2 all ok, branch B recorded twice, then A's next pass broke comment:2
    // on check 5 over byte-identical text. Every receipt shares one repository, rules digest, README and packet schema.
    const branchA = "a-tripwire-fix";
    const branchB = "a-ci-fix";
    const comment = "The tripwire now reads the stored head.";
    const sentence = "Root installs no longer recheck the lockfile.";
    const heldA = source({
      headBranch: branchA,
      receiptId: "d4a70ae0",
      recordedAtIso: "2026-12-04T11:34:36.487Z",
      units: [stored({ id: "body:1", text: "A body." }), stored({ id: "comment:2", text: comment })],
    });
    const firstB = source({
      headBranch: branchB,
      receiptId: "cd8eeb14",
      recordedAtIso: "2026-12-04T11:35:54.773Z",
      units: [
        stored({ broken: [5], id: "body:1", text: "Two facts. In one." }),
        stored({ id: "body:2", text: sentence }),
      ],
    });
    const secondB = source({
      headBranch: branchB,
      receiptId: "9cf529f0",
      recordedAtIso: "2026-12-04T11:43:04.759Z",
      units: [stored({ id: "body:1", text: "One fact." }), stored({ id: "body:2", text: sentence })],
    });
    const freshA = decideUnitCarry({
      context: { ...CONTEXT, headBranch: branchA },
      dependencies: DEPENDENCIES,
      freshUnits: [
        fresh({ id: "body:1", text: "A body, reworded." }),
        fresh({ broken: [5], id: "comment:2", text: comment }),
      ],
      sources: [heldA, firstB, secondB],
    });
    const secondA = source({
      headBranch: branchA,
      receiptId: "258e42e6",
      recordedAtIso: "2026-12-04T11:43:14.957Z",
      units: [stored({ id: "body:1", text: "A body, reworded." }), stored({ id: "comment:2", text: comment })],
    });
    const freshB = decideUnitCarry({
      context: { ...CONTEXT, headBranch: branchB },
      dependencies: DEPENDENCIES,
      freshUnits: [
        fresh({ id: "body:1", text: "One fact, kept." }),
        fresh({ broken: [5], id: "body:2", text: sentence }),
      ],
      sources: [heldA, firstB, secondB, secondA],
    });
    expect([
      freshA.sourceReceiptId,
      freshA.carried.map((one) => `${one.unitId} ${one.carriedChecks.join(",")}`),
      freshA.verdict,
    ]).toStrictEqual(["d4a70ae0", ["comment:2 5"], "CLEAN"]);
    expect([
      freshB.sourceReceiptId,
      freshB.carried.map((one) => `${one.unitId} ${one.carriedChecks.join(",")}`),
      freshB.verdict,
    ]).toStrictEqual(["9cf529f0", ["body:2 5"], "CLEAN"]);
  });

  it("never carries between ledgers of different lengths", () => {
    const sources = [source({ units: [{ checks: ["ok", "ok", "ok", "ok", "ok"], id: "body:1", text: "Kept." }] })];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." })];
    expect(decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES }).carried).toEqual([]);
  });

  it("fails closed on a broken check with no reason", () => {
    const sources = [source({ units: [stored({ id: "body:1", text: "Kept." })] })];
    const freshUnits: FreshReviewedUnit[] = [
      { checks: ["ok", "ok", "ok", "ok", "broken", "ok"], id: "body:1", text: "Kept.", why: null },
    ];
    expect(decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES }).carried).toEqual([]);
  });
});

/** The schema-5 receipt a fresh review of a packet over `manifest` alone would have written. */
function selfContained({
  manifest,
  verdict,
  receiptId = "R_new",
}: {
  manifest: DescriptionReviewManifest;
  verdict: "CLEAN" | "BROKEN";
  receiptId?: string;
}): SelfContainedReceipt {
  const session = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };
  return descriptionReceiptOf({
    candidate: {
      baseSha: "1".repeat(40),
      completedAtIso: "2026-11-30T02:00:00Z",
      diffSha256: "d".repeat(64),
      evidence: "",
      headSha: "2".repeat(40),
      id: "pass-new",
      pass: "r1",
      property: { id: "p", statement: "s" },
      repoRoot: "/unused",
      reviewer: "codex",
      summary: "a summary",
      verdict,
    },
    preparation: {
      baseSha: "1".repeat(40),
      createdAtIso: "2026-11-30T01:59:00Z",
      headSha: "2".repeat(40),
      historicalReviewThreadIds: [],
      manifest,
      manifestSha256: manifestSha256Of({ manifest }),
      preparationId: "prep-new",
      preparedBy: session,
      schemaVersion: 8,
    },
    receiptId,
    recordedAtIso: "2026-11-30T02:01:00Z",
    recordedBy: session,
    reviewedExistingComments: [],
    reviewedTreeDelta: [],
  });
}

describe("unitLedgerReceiptOf and the schema-8 receipt it writes", () => {
  const manifest = manifestOf({ changeDigest: changeDigestOf({ entries: [] }) });
  const readme = "b".repeat(64);
  const sources = [
    source({
      manifest: manifestOf({ body: "older body", changeDigest: changeDigestOf({ entries: [] }) }),
      reviewedChange: { entries: [], patch: PATCH },
      units: [stored({ id: "body:1", text: "Kept." }), stored({ id: "body:2", text: "Old." })],
    }),
  ];
  const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
  const decision = decideUnitCarry({
    context: {
      change: { entries: [], patch: PATCH },
      existingComments: [],
      headBranch: BRANCH,
      manifest,
      packetReadmeSha256: "a".repeat(64),
      preparationSchemaVersion: 11,
    },
    freshUnits,
    sources,
    dependencies: DEPENDENCIES,
  });
  const written = unitLedgerReceiptOf({
    decision,
    headBranch: BRANCH,
    packetReadmeSha256: readme,
    receipt: selfContained({ manifest, verdict: "BROKEN" }),
    reviewedPatch: PATCH,
  });
  const branchless = ({ preparationSchemaVersion }: { preparationSchemaVersion: 8 | 9 | 10 }): UnitLedgerReceipt =>
    branchlessUnitLedgerReceiptOf({
      decision: {
        ...decision,
        carried: [],
        verdict: "BROKEN",
        units: freshUnits.map(({ why: _why, ...unit }) => unit),
      },
      packetReadmeSha256: readme,
      preparationSchemaVersion,
      receipt: selfContained({ manifest, receiptId: "R_legacy", verdict: "BROKEN" }),
      reviewedPatch: PATCH,
    });

  it("writes schema 8 over a schema-11 packet with its head branch, and refuses one missing, empty or misplaced", () => {
    const { headBranch: _branch, ...withoutBranch } = written;
    expect([
      written.schemaVersion,
      written.preparationSchemaVersion,
      written.headBranch,
      isDescriptionReviewReceipt(written),
      isDescriptionReviewReceipt(withoutBranch),
      isDescriptionReviewReceipt({ ...written, headBranch: "" }),
      isDescriptionReviewReceipt({ ...written, preparationSchemaVersion: 10 }),
      isDescriptionReviewReceipt({ ...withoutBranch, schemaVersion: 7 }),
      isDescriptionReviewReceipt({ ...branchless({ preparationSchemaVersion: 10 }), headBranch: BRANCH }),
    ]).toStrictEqual([8, 11, BRANCH, true, false, false, false, false, false]);
  });

  it("still reads a branchless schema-7 receipt over a schema-8, schema-9 or schema-10 packet, and refuses it over schema 11", () => {
    const sentenceAudit = branchless({ preparationSchemaVersion: 10 });
    const { reviewedPatch: _patch, ...withoutPatch } = sentenceAudit;
    expect([
      sentenceAudit.schemaVersion,
      sentenceAudit.preparationSchemaVersion,
      isDescriptionReviewReceipt(branchless({ preparationSchemaVersion: 8 })),
      isDescriptionReviewReceipt(branchless({ preparationSchemaVersion: 9 })),
      isDescriptionReviewReceipt(sentenceAudit),
      isDescriptionReviewReceipt({ ...sentenceAudit, preparationSchemaVersion: 11 }),
      isDescriptionReviewReceipt({ ...withoutPatch, schemaVersion: 6 }),
    ]).toStrictEqual([7, 10, true, true, true, false, false]);
  });

  it("refuses a stored ledger naming a sentence id, which review-record never writes", () => {
    const extra = ({ id }: { id: string }): typeof written => ({
      ...written,
      reviewedUnitLedger: [
        ...written.reviewedUnitLedger,
        { checks: ["ok", "ok", "ok", "ok", "ok", "ok"], id, text: "Sentence." },
      ],
    });
    expect([
      isDescriptionReviewReceipt(extra({ id: "body:99" })),
      isDescriptionReviewReceipt(extra({ id: "body:99#1" })),
    ]).toStrictEqual([true, false]);
  });

  it("stores the effective ledger and verdict, with the fresh verdict and each override beside them", () => {
    expect([
      written.schemaVersion,
      written.preparationSchemaVersion,
      written.verdict,
      written.freshVerdict,
      written.packetReadmeSha256,
      written.reviewedPatch,
      written.reviewedUnitLedger,
      written.carriedUnits.map((one) => `${one.unitId} ${one.carriedChecks.join(",")} ${one.fromReceiptId}`),
    ]).toStrictEqual([
      8,
      11,
      "CLEAN",
      "BROKEN",
      readme,
      PATCH,
      [stored({ id: "body:1", text: "Kept." }), stored({ id: "body:2", text: "New." })],
      ["body:1 5 R_1"],
    ]);
    expect(isDescriptionReviewReceipt(written)).toBe(true);
  });

  it("refuses a schema-8 receipt whose patch evidence is missing or malformed, and a schema-6 one carrying it", () => {
    const { reviewedPatch: _patch, ...withoutPatch } = written;
    const legacy = branchless({ preparationSchemaVersion: 8 });
    const { reviewedPatch: _legacyPatch, ...legacyWithoutPatch } = legacy;
    expect([
      isDescriptionReviewReceipt(withoutPatch),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, patchIdentitySha256: "not a digest" } }),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, binaryPaths: ["img/not-in-delta.png"] } }),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, extra: true } }),
      isDescriptionReviewReceipt({ ...legacy, schemaVersion: 6 }),
      isDescriptionReviewReceipt({ ...legacyWithoutPatch, schemaVersion: 6 }),
    ]).toStrictEqual([false, false, false, false, false, true]);
  });

  it("refuses a schema-8 receipt whose verdicts, overrides or ledger do not agree", () => {
    const override = written.carriedUnits[0]!;
    expect([
      isDescriptionReviewReceipt({ ...written, verdict: "BROKEN" }),
      isDescriptionReviewReceipt({ ...written, freshVerdict: "CLEAN" }),
      isDescriptionReviewReceipt({ ...written, preparationSchemaVersion: 7 }),
      isDescriptionReviewReceipt({ ...written, packetReadmeSha256: "not a digest" }),
      isDescriptionReviewReceipt({ ...written, reviewedUnitLedger: [] }),
      isDescriptionReviewReceipt({ ...written, carriedUnits: [{ ...override, unitId: "body:9" }] }),
      isDescriptionReviewReceipt({ ...written, carriedUnits: [{ ...override, carriedChecks: [4] }] }),
      isDescriptionReviewReceipt({ ...written, carriedUnits: [override, override] }),
      isDescriptionReviewReceipt({ ...written, carriedUnits: [{ ...override, freshReason: "" }] }),
      isDescriptionReviewReceipt({
        ...written,
        reviewedUnitLedger: [...written.reviewedUnitLedger, written.reviewedUnitLedger[0]!],
      }),
      // A fresh break on check 2 that no override names, hidden under an ok effective check.
      isDescriptionReviewReceipt({
        ...written,
        carriedUnits: [{ ...override, freshChecks: ["ok", "broken", "ok", "ok", "broken", "ok"] }],
      }),
    ]).toStrictEqual([false, false, false, false, false, false, false, false, false, false, false]);
  });

  it("reads a schema-5 receipt exactly as before, ignoring a stray unit ledger", () => {
    const earlier = selfContained({ manifest, verdict: "CLEAN" });
    expect([
      isDescriptionReviewReceipt(earlier),
      isDescriptionReviewReceipt({ ...earlier, reviewedUnitLedger: "not a ledger" }),
    ]).toStrictEqual([true, true]);
  });

  it("takes a carry source from a schema-8 receipt alone, never from a branchless schema-7 or schema-6 one", () => {
    const earlier = selfContained({ manifest, receiptId: "R_old", verdict: "CLEAN" });
    const legacy7 = branchless({ preparationSchemaVersion: 8 });
    const { reviewedPatch: _patch, ...legacyWithoutPatch } = legacy7;
    const legacy6: DigestBoundUnitLedgerReceipt = {
      ...legacyWithoutPatch,
      preparationSchemaVersion: 8,
      receiptId: "R_digest",
      schemaVersion: 6,
    };
    expect(unitLedgerSourcesOf({ receipts: [earlier, written, legacy7, legacy6] })).toStrictEqual([
      {
        headBranch: BRANCH,
        manifest,
        packetReadmeSha256: readme,
        preparationSchemaVersion: 11,
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:01:00Z",
        reviewedChange: { entries: [], patch: PATCH },
        reviewedExistingComments: [],
        reviewedUnitLedger: written.reviewedUnitLedger,
      },
    ]);
  });
});

describe("unitCarryNoticeLines", () => {
  it("names each carried unit, its checks and its source receipt", () => {
    expect(
      unitCarryNoticeLines({
        carried: [
          {
            carriedChecks: [2, 5],
            freshChecks: ["ok", "broken", "ok", "ok", "broken", "ok"],
            freshReason: "two facts",
            fromReceiptId: "R_1",
            unitId: "body:3",
          },
        ],
      }),
    ).toEqual([
      "  carried body:3 check(s) 2, 5 from receipt R_1, which held the same text under the same review rules; the fresh review said: two facts",
    ]);
  });
});
