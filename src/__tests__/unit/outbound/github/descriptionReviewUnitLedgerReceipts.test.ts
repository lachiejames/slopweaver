/*
 * The two strict store reads. A unit carry's skips a file holding a receipt from before the unit ledger, since it can
 * be neither a source nor a later failure; the whole-description and history carries' passes over a retired schema-1
 * file and a newer checkout's receipt, and names each. Every other file that does not read still refuses the listing.
 * Real files under a throwaway home; synthetic values only.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { changeDigestOf } from "../../../../outbound/github/descriptionChangeDigest.js";
import {
  buildDescriptionManifest,
  descriptionReceiptOf,
  manifestSha256Of,
} from "../../../../outbound/github/descriptionReview.js";
import { evidenceBoundManifest } from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import {
  readEveryReceipt,
  readUnitLedgerReceipts,
  retiredReceiptsSummary,
  skippedDescriptionReviewReceiptLine,
} from "../../../../outbound/github/descriptionReviewReceiptListing.js";
import { NEWEST_PREPARATION_SCHEMA } from "../../../../outbound/github/descriptionReviewShapes.js";
import { receiptsDirectory, writeReceiptOnce } from "../../../../outbound/github/descriptionReviewStore.js";
import {
  type DescriptionReviewManifest,
  type DescriptionWriteManifest,
  type DigestBoundUnitLedgerReceipt,
  type SelfContainedReceipt,
  SIX_CHECK_CARRY_DEPENDENCIES,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import { decideUnitCarry } from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import { unitLedgerReceiptOf } from "../../../../outbound/github/descriptionReviewUnitCarryReceipts.js";

/** A manifest over `body`, its change digest the empty tree delta's, every other field fixed. */
function manifestOf({ body }: { body: string }): DescriptionWriteManifest {
  return buildDescriptionManifest({
    baseBranch: "main",
    body,
    changeDigest: changeDigestOf({ entries: [] }),
    comments: [],
    existingComments: [],
    images: [],
    repository: "acme/widgets",
    rulesSha256: "r".repeat(64),
    title: "fix: a title",
  });
}

/** The schema-5 receipt a fresh review of a schema-8 packet over `manifest` writes before its ledger is added. */
function selfContained({
  manifest,
  receiptId,
}: {
  manifest: DescriptionReviewManifest;
  receiptId: string;
}): SelfContainedReceipt {
  const session = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };
  return descriptionReceiptOf({
    candidate: {
      baseSha: "1".repeat(40),
      completedAtIso: "2026-11-30T02:00:00Z",
      diffSha256: "d".repeat(64),
      evidence: "",
      headSha: "2".repeat(40),
      id: `pass-${receiptId}`,
      pass: "r1",
      property: { id: "p", statement: "s" },
      repoRoot: "/unused",
      reviewer: "codex",
      summary: "a summary",
      verdict: "CLEAN",
    },
    preparation: {
      baseSha: "1".repeat(40),
      createdAtIso: "2026-11-30T01:59:00Z",
      headSha: "2".repeat(40),
      historicalReviewThreadIds: [],
      manifest,
      manifestSha256: manifestSha256Of({ manifest }),
      preparationId: `prep-${receiptId}`,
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

const MANIFEST = manifestOf({ body: "A body." });

const PATCH = { binaryPaths: [], patchIdentitySha256: "e".repeat(64) };

/** A schema-7 receipt over `manifest`, one unit, every check ok and nothing carried. */
function ledgerReceiptOver({ manifest, receiptId }: { manifest: DescriptionReviewManifest; receiptId: string }) {
  return unitLedgerReceiptOf({
    decision: decideUnitCarry({
      context: {
        change: { entries: [], patch: PATCH },
        existingComments: [],
        manifest,
        packetReadmeSha256: "a".repeat(64),
        preparationSchemaVersion: 8,
      },
      freshUnits: [{ checks: ["ok", "ok", "ok", "ok", "ok", "ok"], id: "title:1", text: "fix: a title", why: null }],
      sources: [],
      dependencies: SIX_CHECK_CARRY_DEPENDENCIES,
    }),
    packetReadmeSha256: "a".repeat(64),
    preparationSchemaVersion: 8,
    receipt: selfContained({ manifest, receiptId }),
    reviewedPatch: PATCH,
  });
}

/** A schema-7 receipt over {@link MANIFEST}. */
const LEDGER_RECEIPT = ledgerReceiptOver({ manifest: MANIFEST, receiptId: "R_six" });

/** The schema-6 receipt an earlier `review-record` wrote over another body: the same fields bar the patch. */
function digestBoundLedgerReceipt(): DigestBoundUnitLedgerReceipt {
  const { reviewedPatch: _patch, ...fields } = ledgerReceiptOver({
    manifest: manifestOf({ body: "Legacy." }),
    receiptId: "R_legacy",
  });
  return { ...fields, preparationSchemaVersion: 8, schemaVersion: 6 };
}

describe("readUnitLedgerReceipts", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "unit-ledger-receipts-"));
    unwrap(writeReceiptOnce({ home, receipt: LEDGER_RECEIPT }));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  /** Write `text` as a stored receipt file under a digest no real receipt holds, and return its path. */
  function stray({ text }: { text: string }): string {
    const path = join(receiptsDirectory({ home }), `${"7".repeat(64)}.json`);
    writeFileSync(path, text);
    return path;
  }

  it("returns nothing from a home with no store", () => {
    const empty = mkdtempSync(join(tmpdir(), "unit-ledger-empty-"));
    expect(unwrap(readUnitLedgerReceipts({ home: empty }))).toStrictEqual([]);
    rmSync(empty, { force: true, recursive: true });
  });

  it("skips a schema-1 receipt and a valid schema-5 one, and returns the schema-6 and schema-7 receipts", () => {
    stray({ text: JSON.stringify({ schemaVersion: 1, verdict: "BROKEN" }) });
    unwrap(
      writeReceiptOnce({
        home,
        receipt: selfContained({ manifest: manifestOf({ body: "Older." }), receiptId: "R_five" }),
      }),
    );
    unwrap(writeReceiptOnce({ home, receipt: digestBoundLedgerReceipt() }));
    expect(
      unwrap(readUnitLedgerReceipts({ home }))
        .map((one) => `${one.receiptId} ${String(one.schemaVersion)}`)
        .toSorted((left, right) => left.localeCompare(right)),
    ).toStrictEqual(["R_legacy 6", "R_six 7"]);
  });

  it("skips a receipt answering a packet schema newer than this checkout reads", () => {
    stray({ text: JSON.stringify({ ...LEDGER_RECEIPT, preparationSchemaVersion: NEWEST_PREPARATION_SCHEMA + 1 }) });
    expect(unwrap(readUnitLedgerReceipts({ home })).map((one) => one.receiptId)).toStrictEqual(["R_six"]);
  });

  it("refuses the whole listing over any other file that does not read", () => {
    const refusals = [
      "{",
      "[]",
      JSON.stringify({ verdict: "BROKEN" }),
      JSON.stringify({ schemaVersion: 1.5 }),
      JSON.stringify({ schemaVersion: "1" }),
      JSON.stringify({ ...LEDGER_RECEIPT, schemaVersion: 8 }),
      JSON.stringify({ ...LEDGER_RECEIPT, verdict: "BROKEN" }),
      // A valid schema-7 receipt under a file name its manifest does not hash to.
      JSON.stringify(LEDGER_RECEIPT),
    ].map((text) => {
      const path = stray({ text });
      const failure = unwrapErr(readUnitLedgerReceipts({ home }));
      return [failure.code, failure.message.startsWith(`description review receipt ${path}: `)];
    });
    expect(refusals).toStrictEqual(Array.from({ length: 8 }, () => ["RECEIPT_UNREADABLE", true]));
  });
});

describe("readEveryReceipt", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "every-receipt-"));
    unwrap(writeReceiptOnce({ home, receipt: LEDGER_RECEIPT }));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  /** Write `text` as a stored receipt file under a digest no real receipt holds, and return its path. */
  function stray({ text }: { text: string }): string {
    const path = join(receiptsDirectory({ home }), `${"7".repeat(64)}.json`);
    writeFileSync(path, text);
    return path;
  }

  it("passes over a schema-1 receipt and names it, keeping every receipt that reads", () => {
    const path = stray({ text: JSON.stringify({ schemaVersion: 1, verdict: "BROKEN" }) });
    const listing = unwrap(readEveryReceipt({ home }));
    expect(listing.receipts.map((one) => one.receiptId)).toStrictEqual(["R_six"]);
    expect(listing.skipped.map((skipped) => skippedDescriptionReviewReceiptLine({ skipped }))).toStrictEqual([
      `skipped ${path}: top-level schemaVersion 1 predates the oldest carriable description-review receipt schema 2, ` +
        "so it is never a carry's source",
    ]);
  });

  it("passes over a receipt a newer checkout wrote and names it, keeping every receipt that reads", () => {
    const newer = NEWEST_PREPARATION_SCHEMA + 1;
    const path = stray({ text: JSON.stringify({ ...LEDGER_RECEIPT, preparationSchemaVersion: newer }) });
    const listing = unwrap(readEveryReceipt({ home }));
    expect([
      listing.receipts.map((one) => one.receiptId),
      listing.skipped.map((skipped) => skippedDescriptionReviewReceiptLine({ skipped })),
    ]).toStrictEqual([
      ["R_six"],
      [
        `skipped ${path}: it answered a schema-${String(newer)} packet, newer than the schema ` +
          `${String(NEWEST_PREPARATION_SCHEMA)} this checkout reads, so it is never a carry's source here; pull or ` +
          "rebase to read it",
      ],
    ]);
  });

  it("still refuses a receipt over the newest packet schema it knows when that receipt fails its shape", () => {
    const path = stray({
      text: JSON.stringify({
        ...LEDGER_RECEIPT,
        preparationSchemaVersion: NEWEST_PREPARATION_SCHEMA,
        verdict: "BROKEN",
      }),
    });
    const failure = unwrapErr(readEveryReceipt({ home }));
    expect([failure.code, failure.message.startsWith(`description review receipt ${path}: `)]).toStrictEqual([
      "RECEIPT_UNREADABLE",
      true,
    ]);
  });

  it("passes over nothing from a store whose every receipt reads", () => {
    expect(unwrap(readEveryReceipt({ home })).skipped).toStrictEqual([]);
  });

  it("still refuses the whole listing over a file that could be a current or future receipt", () => {
    const refusals = [
      "{",
      JSON.stringify({ schemaVersion: "1" }),
      JSON.stringify({ schemaVersion: 1.5 }),
      JSON.stringify({ ...LEDGER_RECEIPT, schemaVersion: 8 }),
      JSON.stringify({ ...LEDGER_RECEIPT, verdict: "BROKEN" }),
      JSON.stringify({ ...LEDGER_RECEIPT, manifest: { ...LEDGER_RECEIPT.manifest, schemaVersion: 1 } }),
    ].map((text) => {
      const path = stray({ text });
      const failure = unwrapErr(readEveryReceipt({ home }));
      return [failure.code, failure.message.startsWith(`description review receipt ${path}: `)];
    });
    expect(refusals).toStrictEqual(Array.from({ length: 6 }, () => ["RECEIPT_UNREADABLE", true]));
  });

  it("reads a schema-7 receipt bound to its cited evidence, and refuses a schema-6 one claiming that manifest", () => {
    const bound = evidenceBoundManifest({
      evidence: [{ contents: "the record", name: "record.md" }],
      writeManifest: MANIFEST,
    });
    unwrap(writeReceiptOnce({ home, receipt: ledgerReceiptOver({ manifest: bound, receiptId: "R_bound" }) }));
    const read = unwrap(readEveryReceipt({ home })).receipts.map((one) => one.receiptId);
    const { reviewedPatch: _patch, ...fields } = ledgerReceiptOver({ manifest: bound, receiptId: "R_early" });
    const path = join(receiptsDirectory({ home }), `${manifestSha256Of({ manifest: bound })}.json`);
    writeFileSync(path, JSON.stringify({ ...fields, schemaVersion: 6 }));
    expect([read.toSorted(), unwrapErr(readEveryReceipt({ home })).code]).toStrictEqual([
      ["R_bound", "R_six"],
      "RECEIPT_UNREADABLE",
    ]);
  });
});

describe("retiredReceiptsSummary", () => {
  it("prints nothing when no file was passed over", () => {
    expect(retiredReceiptsSummary({ home: "/h", skippedReceipts: [] })).toStrictEqual([]);
  });

  it("prints one line with the count and directory however many files were passed over", () => {
    expect(retiredReceiptsSummary({ home: "/h", skippedReceipts: ["skipped /a: x", "skipped /b: x"] })).toStrictEqual([
      `skipped 2 description-review receipt(s) under ${receiptsDirectory({ home: "/h" })}: each claims a ` +
        `top-level schemaVersion below 2 or answered a packet schema above ${String(NEWEST_PREPARATION_SCHEMA)}, so ` +
        "none is a carry's source here; `slopweaver github pr review-status` names each",
    ]);
  });
});
