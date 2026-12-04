/*
 * The per-unit carry: a check a fresh description review broke on a unit carries forward as ok when the newest
 * earlier review under the same rules held it on byte-identical text, and the check's own dependency on that source
 * holds. A source over other evidence is `descriptionReviewUnitCarrySameRules.test.ts`; reading the fresh ledger is
 * `descriptionReviewFreshUnits.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { changeDigestOf } from "../../../../outbound/github/descriptionChangeDigest.js";
import { descriptionReceiptOf, manifestSha256Of } from "../../../../outbound/github/descriptionReview.js";
import { isDescriptionReviewReceipt } from "../../../../outbound/github/descriptionReviewShapes.js";
import type {
  DescriptionReviewManifest,
  DigestBoundUnitLedgerReceipt,
  SelfContainedReceipt,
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
  unitLedgerReceiptOf,
  unitLedgerSourcesOf,
} from "../../../../outbound/github/descriptionReviewUnitCarryReceipts.js";
import {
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

  it("takes a schema-7 source whose edit differs, and a schema-6 one over the moved digest, as same rules only", () => {
    const edited = source({
      receiptId: "R_edit",
      reviewedChange: { entries: [REVIEWED_EDIT], patch: MOVED_PATCH },
      units,
    });
    const legacy = source({ receiptId: "R_legacy", units });
    expect([
      newestUnitCarrySource({ context: rebased, sources: [edited] })!.evidence,
      newestUnitCarrySource({ context: rebased, sources: [legacy] })!.evidence,
    ]).toStrictEqual(["same-rules", "same-rules"]);
  });
});

describe("newestUnitCarrySource", () => {
  const units = [stored({ id: "body:1", text: "Line." })];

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
        units,
      }),
    ];
    const match = newestUnitCarrySource({ context: CONTEXT, sources })!;
    expect([match.source.receiptId, match.evidence]).toStrictEqual(["R_same_rules", "same-rules"]);
  });
});

describe("decideUnitCarry", () => {
  it("leaves the fresh ledger alone when no source is eligible", () => {
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Line." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources: [], dependencies: DEPENDENCIES });
    expect(decision).toEqual({
      carried: [],
      sourceReceiptId: null,
      units: [{ checks: ["ok", "ok", "ok", "ok", "broken", "ok"], id: "body:1", text: "Line." }],
      verdict: "BROKEN",
    });
  });

  it("carries a unit-local check on unchanged text past a changed line, and the verdict turns CLEAN", () => {
    const sources = [
      source({
        units: [stored({ broken: [5], id: "body:1", text: "Old sentence." }), stored({ id: "body:3", text: "Kept." })],
      }),
    ];
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [5], id: "body:3", text: "Kept." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.verdict).toBe("CLEAN");
    expect(decision.carried).toEqual([
      {
        carriedChecks: [5],
        freshChecks: ["ok", "ok", "ok", "ok", "broken", "ok"],
        freshReason: "reason for body:3",
        fromReceiptId: "R_1",
        unitId: "body:3",
      },
    ]);
  });

  it("never carries checks 1, 3, 4 or 6 when another unit changed, and carries 2 and 5 beside them", () => {
    const sources = [
      source({ units: [stored({ id: "body:1", text: "Old sentence." }), stored({ id: "body:3", text: "Kept." })] }),
    ];
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [1, 2, 3, 4, 5, 6], id: "body:3", text: "Kept." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.units[1]!.checks).toEqual(["broken", "ok", "broken", "broken", "ok", "broken"]);
    expect(decision.carried[0]!.carriedChecks).toEqual([2, 5]);
    expect(decision.verdict).toBe("BROKEN");
  });

  it("never carries check 3, even over the same evidence with no unit changed", () => {
    const units = [stored({ id: "title:1", text: "fix: a title" }), stored({ id: "body:1", text: "Kept." })];
    const freshUnits = [
      fresh({ id: "title:1", text: "fix: a title" }),
      fresh({ broken: [3], id: "body:1", text: "Kept." }),
    ];
    const decision = decideUnitCarry({
      context: CONTEXT,
      freshUnits,
      sources: [source({ units })],
      dependencies: DEPENDENCIES,
    });
    expect([decision.sourceReceiptId, decision.carried, decision.verdict]).toStrictEqual(["R_1", [], "BROKEN"]);
  });

  it("carries checks 1, 4 and 6 when no unit changed over the same evidence", () => {
    const units = [stored({ id: "title:1", text: "fix: a title" }), stored({ id: "body:1", text: "Kept." })];
    const freshUnits = [
      fresh({ id: "title:1", text: "fix: a title" }),
      fresh({ broken: [1, 4, 6], id: "body:1", text: "Kept." }),
    ];
    const decision = decideUnitCarry({
      context: CONTEXT,
      freshUnits,
      sources: [source({ units })],
      dependencies: DEPENDENCIES,
    });
    expect(decision.carried[0]!.carriedChecks).toEqual([1, 4, 6]);
    expect(decision.verdict).toBe("CLEAN");
  });

  it("matches a body line by its text when an edit above moved its line number", () => {
    const sources = [source({ units: [stored({ id: "body:3", text: "Kept." })] })];
    const freshUnits = [fresh({ id: "body:1", text: "Added." }), fresh({ broken: [5], id: "body:5", text: "Kept." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried.map((one) => one.unitId)).toEqual(["body:5"]);
  });

  it("never carries changed text under the same id, or the same text under another kind", () => {
    const sources = [
      source({ units: [stored({ id: "body:1", text: "Was." }), stored({ id: "title:1", text: "Same." })] }),
    ];
    const freshUnits = [
      fresh({ broken: [5], id: "body:1", text: "Is." }),
      fresh({ broken: [5], id: "body:2", text: "Same." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried).toEqual([]);
    expect(decision.verdict).toBe("BROKEN");
  });

  it("never carries a unit the source itself held broken on any check", () => {
    const sources = [source({ units: [stored({ broken: [3], id: "body:1", text: "Kept." })] })];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried).toEqual([]);
  });

  it("never lets a passing duplicate stand in for a failing one", () => {
    const mixed = [stored({ id: "body:1", text: "Same." }), stored({ broken: [5], id: "body:2", text: "Same." })];
    const passing = [stored({ id: "body:1", text: "Same." }), stored({ id: "body:2", text: "Same." })];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Same." }), fresh({ id: "body:3", text: "New." })];
    const context = CONTEXT;
    expect(
      decideUnitCarry({ context, freshUnits, sources: [source({ units: mixed })], dependencies: DEPENDENCIES }).carried,
    ).toEqual([]);
    expect(
      decideUnitCarry({ context, freshUnits, sources: [source({ units: passing })], dependencies: DEPENDENCIES })
        .carried.length,
    ).toBe(1);
  });

  it("never reaches behind the newest eligible source to an older one that held the unit", () => {
    const sources = [
      source({
        receiptId: "R_old",
        recordedAtIso: "2026-11-30T01:00:00Z",
        units: [stored({ id: "body:1", text: "Kept." })],
      }),
      source({
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:00:00Z",
        units: [stored({ broken: [5], id: "body:1", text: "Kept." })],
      }),
    ];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.sourceReceiptId).toBe("R_new");
    expect(decision.carried).toEqual([]);
  });

  it("never carries a text a later review over other evidence in the same repository failed", () => {
    const older = source({ receiptId: "R_old", units: [stored({ id: "body:1", text: "Kept." })] });
    const later = ({ broken, repository }: { broken: number[]; repository: string }): UnitLedgerSource =>
      source({
        manifest: manifestOf({ changeDigest: "d".repeat(64), repository }),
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
      carriedFrom(later({ broken: [3], repository: "acme/widgets" })),
      carriedFrom(later({ broken: [], repository: "acme/widgets" })),
      carriedFrom(later({ broken: [3], repository: "acme/gadgets" })),
    ]).toStrictEqual([[], ["R_new"], ["R_old"]]);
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

describe("unitLedgerReceiptOf and the schema-7 receipt it writes", () => {
  const manifest = manifestOf({ changeDigest: changeDigestOf({ entries: [] }) });
  const readme = "b".repeat(64);
  const sources = [
    source({
      manifest: manifestOf({ body: "older body", changeDigest: changeDigestOf({ entries: [] }) }),
      units: [stored({ id: "body:1", text: "Kept." }), stored({ id: "body:2", text: "Old." })],
    }),
  ];
  const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
  const decision = decideUnitCarry({
    context: {
      change: { entries: [], patch: PATCH },
      existingComments: [],
      manifest,
      packetReadmeSha256: "a".repeat(64),
      preparationSchemaVersion: 8,
    },
    freshUnits,
    sources,
    dependencies: DEPENDENCIES,
  });
  const written = unitLedgerReceiptOf({
    decision,
    packetReadmeSha256: readme,
    preparationSchemaVersion: 8,
    receipt: selfContained({ manifest, verdict: "BROKEN" }),
    reviewedPatch: PATCH,
  });

  it("records the packet schema it is given, so a schema-9 review reads as one and only a schema-7 receipt may claim it", () => {
    const exactAddress = unitLedgerReceiptOf({
      decision,
      packetReadmeSha256: readme,
      preparationSchemaVersion: 9,
      receipt: selfContained({ manifest, verdict: "BROKEN" }),
      reviewedPatch: PATCH,
    });
    const { reviewedPatch: _patch, ...withoutPatch } = exactAddress;
    expect([
      exactAddress.schemaVersion,
      exactAddress.preparationSchemaVersion,
      isDescriptionReviewReceipt(exactAddress),
      isDescriptionReviewReceipt({ ...withoutPatch, schemaVersion: 6 }),
      isDescriptionReviewReceipt({ ...exactAddress, preparationSchemaVersion: 11 }),
    ]).toStrictEqual([7, 9, true, false, false]);
  });

  it("reads a schema-7 receipt over a schema-10 sentence-audit packet, and refuses a schema-6 one claiming it", () => {
    const sentenceAudit = unitLedgerReceiptOf({
      decision,
      packetReadmeSha256: readme,
      preparationSchemaVersion: 10,
      receipt: selfContained({ manifest, verdict: "BROKEN" }),
      reviewedPatch: PATCH,
    });
    const { reviewedPatch: _patch, ...withoutPatch } = sentenceAudit;
    expect([
      sentenceAudit.schemaVersion,
      sentenceAudit.preparationSchemaVersion,
      isDescriptionReviewReceipt(sentenceAudit),
      isDescriptionReviewReceipt({ ...withoutPatch, schemaVersion: 6 }),
    ]).toStrictEqual([7, 10, true, false]);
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
      7,
      8,
      "CLEAN",
      "BROKEN",
      readme,
      PATCH,
      [stored({ id: "body:1", text: "Kept." }), stored({ id: "body:2", text: "New." })],
      ["body:1 5 R_1"],
    ]);
    expect(isDescriptionReviewReceipt(written)).toBe(true);
  });

  it("refuses a schema-7 receipt whose patch evidence is missing or malformed, and a schema-6 one carrying it", () => {
    const { reviewedPatch: _patch, ...withoutPatch } = written;
    expect([
      isDescriptionReviewReceipt(withoutPatch),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, patchIdentitySha256: "not a digest" } }),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, binaryPaths: ["img/not-in-delta.png"] } }),
      isDescriptionReviewReceipt({ ...written, reviewedPatch: { ...PATCH, extra: true } }),
      isDescriptionReviewReceipt({ ...written, schemaVersion: 6 }),
      isDescriptionReviewReceipt({ ...withoutPatch, schemaVersion: 6 }),
    ]).toStrictEqual([false, false, false, false, false, true]);
  });

  it("refuses a schema-7 receipt whose verdicts, overrides or ledger do not agree", () => {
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

  it("takes a carry source from a schema-7 receipt bound to its edit, and from a schema-6 one bound to its digest", () => {
    const earlier = selfContained({ manifest, receiptId: "R_old", verdict: "CLEAN" });
    const { reviewedPatch: _patch, ...withoutPatch } = written;
    const legacyFields = { preparationSchemaVersion: 8 as const, receiptId: "R_legacy", schemaVersion: 6 as const };
    const legacy: DigestBoundUnitLedgerReceipt = { ...withoutPatch, ...legacyFields };
    const fields = {
      manifest,
      packetReadmeSha256: readme,
      preparationSchemaVersion: 8,
      recordedAtIso: "2026-11-30T02:01:00Z",
      reviewedExistingComments: [],
      reviewedUnitLedger: written.reviewedUnitLedger,
    };
    expect(unitLedgerSourcesOf({ receipts: [earlier, written, legacy] })).toStrictEqual([
      { ...fields, kind: "patch-bound", receiptId: "R_new", reviewedChange: { entries: [], patch: PATCH } },
      { ...fields, kind: "digest-bound", receiptId: "R_legacy" },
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
