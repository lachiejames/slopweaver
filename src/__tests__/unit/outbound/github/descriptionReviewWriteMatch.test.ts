/*
 * How a write verb, which never sees the evidence a review read, finds the receipt that covers what it sends: every
 * stored manifest's projection onto the write, and the newest match.
 */
import { describe, expect, it } from "vitest";

import { evidenceBoundManifest } from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import type { DescriptionReviewManifest } from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  newestReceiptForWrite,
  sameWrite,
  writeManifestOf,
} from "../../../../outbound/github/descriptionReviewWriteMatch.js";
import { manifest, receipt } from "../../../descriptionReviewReceiptFixture.js";

/** The same write as {@link manifest}, bound to one cited evidence file. */
function boundTo({ contents }: { contents: string }): DescriptionReviewManifest {
  return evidenceBoundManifest({ evidence: [{ contents, name: "record.md" }], writeManifest: manifest() });
}

describe("writeManifestOf and sameWrite", () => {
  it("projects an evidence-bound manifest onto the write it covers, and a write manifest onto itself", () => {
    expect([
      writeManifestOf({ manifest: boundTo({ contents: "a" }) }),
      writeManifestOf({ manifest: manifest() }),
    ]).toStrictEqual([manifest(), manifest()]);
  });

  it("matches a write whatever evidence the review read, and nothing else", () => {
    const want = manifest();
    expect([
      sameWrite({ reviewed: boundTo({ contents: "a" }), want }),
      sameWrite({ reviewed: manifest(), want }),
      sameWrite({ reviewed: manifest({ body: "other" }), want }),
    ]).toStrictEqual([true, true, false]);
  });
});

describe("newestReceiptForWrite", () => {
  const want = manifest();

  it("is the newest review of these bytes, whatever evidence each read", () => {
    const older = receipt({
      of: boundTo({ contents: "a" }),
      receiptId: "older",
      recordedAtIso: "2026-11-17T01:00:00.000Z",
    });
    const newer = receipt({
      of: boundTo({ contents: "b" }),
      receiptId: "newer",
      recordedAtIso: "2026-11-17T02:00:00.000Z",
    });
    expect(newestReceiptForWrite({ receipts: [older, newer], want })!.receiptId).toBe("newer");
  });

  it("never reaches behind a newer BROKEN for an older CLEAN", () => {
    const clean = receipt({
      of: boundTo({ contents: "a" }),
      receiptId: "clean",
      recordedAtIso: "2026-11-17T01:00:00.000Z",
    });
    const broken = receipt({
      of: boundTo({ contents: "b" }),
      receiptId: "broken",
      recordedAtIso: "2026-11-17T02:00:00.000Z",
      verdict: "BROKEN",
    });
    expect(newestReceiptForWrite({ receipts: [clean, broken], want })!.verdict).toBe("BROKEN");
  });

  it("lets a newer CLEAN over repaired evidence supersede an older BROKEN", () => {
    const broken = receipt({
      of: boundTo({ contents: "a" }),
      receiptId: "broken",
      recordedAtIso: "2026-11-17T01:00:00.000Z",
      verdict: "BROKEN",
    });
    const clean = receipt({
      of: boundTo({ contents: "b" }),
      receiptId: "clean",
      recordedAtIso: "2026-11-17T02:00:00.000Z",
    });
    expect(newestReceiptForWrite({ receipts: [broken, clean], want })!.receiptId).toBe("clean");
  });

  it("orders two reviews recorded in one instant by receipt id, and still opens on an evidence-free receipt", () => {
    const at = "2026-11-17T01:00:00.000Z";
    const first = receipt({ of: manifest(), receiptId: "a-receipt", recordedAtIso: at });
    const second = receipt({ of: boundTo({ contents: "a" }), receiptId: "b-receipt", recordedAtIso: at });
    expect([
      newestReceiptForWrite({ receipts: [first, second], want })!.receiptId,
      newestReceiptForWrite({ receipts: [first], want })!.receiptId,
    ]).toStrictEqual(["b-receipt", "a-receipt"]);
  });

  it("is undefined when no review binds these bytes", () => {
    const other = receipt({ of: manifest({ body: "other" }) });
    expect(newestReceiptForWrite({ receipts: [other], want })).toBe(undefined);
  });
});
