/*
 * The store read a unit carry takes: a file holding a receipt from before the unit ledger is skipped, since it can be
 * neither a source nor a later failure, and every other file that does not read still refuses the whole listing.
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
import {
  readUnitLedgerReceipts,
  receiptsDirectory,
  writeReceiptOnce,
} from "../../../../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewManifest,
  SelfContainedReceipt,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import { decideUnitCarry, unitLedgerReceiptOf } from "../../../../outbound/github/descriptionReviewUnitCarry.js";

/** A manifest over `body`, its change digest the empty tree delta's, every other field fixed. */
function manifestOf({ body }: { body: string }): DescriptionReviewManifest {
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

/** A schema-6 receipt over {@link MANIFEST}, one unit, every check ok and nothing carried. */
const LEDGER_RECEIPT = unitLedgerReceiptOf({
  decision: decideUnitCarry({
    context: { manifest: MANIFEST, packetReadmeSha256: "a".repeat(64), preparationSchemaVersion: 8 },
    freshUnits: [{ checks: ["ok", "ok", "ok", "ok", "ok", "ok"], id: "title:1", text: "fix: a title", why: null }],
    sources: [],
    unitLocalChecks: [2, 3, 5],
  }),
  packetReadmeSha256: "a".repeat(64),
  receipt: selfContained({ manifest: MANIFEST, receiptId: "R_six" }),
});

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

  it("skips a schema-1 receipt and a valid schema-5 one, and returns the schema-6 receipt", () => {
    stray({ text: JSON.stringify({ schemaVersion: 1, verdict: "BROKEN" }) });
    unwrap(
      writeReceiptOnce({
        home,
        receipt: selfContained({ manifest: manifestOf({ body: "Older." }), receiptId: "R_five" }),
      }),
    );
    expect(unwrap(readUnitLedgerReceipts({ home })).map((one) => [one.receiptId, one.schemaVersion])).toStrictEqual([
      ["R_six", 6],
    ]);
  });

  it("refuses the whole listing over any other file that does not read", () => {
    const refusals = [
      "{",
      "[]",
      JSON.stringify({ verdict: "BROKEN" }),
      JSON.stringify({ schemaVersion: 1.5 }),
      JSON.stringify({ schemaVersion: "1" }),
      JSON.stringify({ ...LEDGER_RECEIPT, schemaVersion: 7 }),
      JSON.stringify({ ...LEDGER_RECEIPT, verdict: "BROKEN" }),
      // A valid schema-6 receipt under a file name its manifest does not hash to.
      JSON.stringify(LEDGER_RECEIPT),
    ].map((text) => {
      const path = stray({ text });
      const failure = unwrapErr(readUnitLedgerReceipts({ home }));
      return [failure.code, failure.message.startsWith(`description review receipt ${path}: `)];
    });
    expect(refusals).toStrictEqual(Array.from({ length: 8 }, () => ["RECEIPT_UNREADABLE", true]));
  });
});
