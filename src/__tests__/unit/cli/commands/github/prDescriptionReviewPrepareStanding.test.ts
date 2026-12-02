/*
 * What `github pr review-prepare` refuses before it writes a packet: the walkthrough is decided before the receipt is
 * read, so a review is never spent on a packet it would only refuse. A fixture home per test; synthetic values only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { refusalBeforePacket } from "../../../../../cli/commands/github/prDescriptionReviewPrepareStanding.js";
import type { TreeDeltaEntry } from "../../../../../outbound/github/descriptionChangeDigest.js";
import type { DescriptionManifestReading } from "../../../../../outbound/github/descriptionReviewGate.js";
import { receiptsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";

/** The digest of the evidence-bound manifest a packet would bind. */
const MANIFEST_SHA = "m".repeat(64);
/** The digest of what a write would send, its evidence aside: never the digest a packet's receipt is stored under. */
const WRITE_MANIFEST_SHA = "w".repeat(64);
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh fixture home; with `badReceiptAt`, one receipt file under that digest that is not JSON. */
function fixtureHome({ badReceiptAt }: { badReceiptAt: string | undefined }): string {
  const home = mkdtempSync(join(tmpdir(), "prep-standing-"));
  homes.push(home);
  if (badReceiptAt !== undefined) {
    mkdirSync(receiptsDirectory({ home }), { recursive: true });
    writeFileSync(join(receiptsDirectory({ home }), `${badReceiptAt}.json`), "not json");
  }
  return home;
}

/** A manifest reading whose change set is `paths`, each modified. */
function reading({ paths }: { paths: readonly string[] }): DescriptionManifestReading {
  const entries: TreeDeltaEntry[] = paths.map((path) => ({
    newBlob: "b".repeat(40),
    newMode: "100644",
    oldBlob: "a".repeat(40),
    oldMode: "100644",
    path,
    status: "M",
  }));
  return {
    change: { changeDigest: "c".repeat(64), entries, headSha: "2".repeat(40), mergeBaseSha: "1".repeat(40) },
    manifest: {
      baseBranch: "main",
      bodySha256: "b".repeat(64),
      changeDigest: "c".repeat(64),
      commentsSha256: "d".repeat(64),
      existingCommentsSha256: "e".repeat(64),
      images: [],
      repository: "acme/widgets",
      rulesSha256: "r".repeat(64),
      schemaVersion: 2,
      titleSha256: "t".repeat(64),
    },
    patch: { evidence: { binaryPaths: [], patchIdentitySha256: "p".repeat(64) }, text: "" },
    rules: [],
    rulesOrigin: { kind: "installed" },
    writeManifestSha256: WRITE_MANIFEST_SHA,
  };
}

describe("refusalBeforePacket", () => {
  it("refuses a new pull request's code change with no walkthrough before it reads the receipt", () => {
    const home = fixtureHome({ badReceiptAt: MANIFEST_SHA });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      manifestSha256: MANIFEST_SHA,
      reading: reading({ paths: ["src/count.ts"] }),
      standing: { kind: "new" },
    })!;
    expect(refusal).toMatchObject({ code: "SELF_REVIEW_REQUIRED", paths: ["src/count.ts"] });
  });

  it("reads the receipt once the walkthrough passes, so an unreadable one refuses", () => {
    const home = fixtureHome({ badReceiptAt: MANIFEST_SHA });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      manifestSha256: MANIFEST_SHA,
      reading: reading({ paths: ["docs/guide.md"] }),
      standing: { kind: "new" },
    })!;
    expect(refusal.code).toBe("RECEIPT_UNREADABLE");
  });

  it("reads the receipt under the evidence-bound digest, never the write's, so changed evidence is a new packet", () => {
    const home = fixtureHome({ badReceiptAt: WRITE_MANIFEST_SHA });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      manifestSha256: MANIFEST_SHA,
      reading: reading({ paths: ["docs/guide.md"] }),
      standing: { kind: "new" },
    });
    expect(refusal).toBe(undefined);
  });

  it("lets a documentation-only change with no receipt build its packet", () => {
    const home = fixtureHome({ badReceiptAt: undefined });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      manifestSha256: MANIFEST_SHA,
      reading: reading({ paths: ["docs/guide.md"] }),
      standing: { kind: "new" },
    });
    expect(refusal).toBe(undefined);
  });
});
