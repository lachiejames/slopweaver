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

const MANIFEST_SHA = "m".repeat(64);
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh fixture home; with `badReceipt`, one receipt file for {@link MANIFEST_SHA} that is not JSON. */
function fixtureHome({ badReceipt }: { badReceipt: boolean }): string {
  const home = mkdtempSync(join(tmpdir(), "prep-standing-"));
  homes.push(home);
  if (badReceipt) {
    mkdirSync(receiptsDirectory({ home }), { recursive: true });
    writeFileSync(join(receiptsDirectory({ home }), `${MANIFEST_SHA}.json`), "not json");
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
    manifestSha256: MANIFEST_SHA,
    patch: { evidence: { binaryPaths: [], patchIdentitySha256: "p".repeat(64) }, text: "" },
    rules: [],
    rulesOrigin: { kind: "installed" },
  };
}

describe("refusalBeforePacket", () => {
  it("refuses a new pull request's code change with no walkthrough before it reads the receipt", () => {
    const home = fixtureHome({ badReceipt: true });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      reading: reading({ paths: ["src/count.ts"] }),
      standing: { kind: "new" },
    })!;
    expect(refusal).toMatchObject({ code: "SELF_REVIEW_REQUIRED", paths: ["src/count.ts"] });
  });

  it("reads the receipt once the walkthrough passes, so an unreadable one refuses", () => {
    const home = fixtureHome({ badReceipt: true });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      reading: reading({ paths: ["docs/guide.md"] }),
      standing: { kind: "new" },
    })!;
    expect(refusal.code).toBe("RECEIPT_UNREADABLE");
  });

  it("lets a documentation-only change with no receipt build its packet", () => {
    const home = fixtureHome({ badReceipt: false });
    const refusal = refusalBeforePacket({
      comments: [],
      home,
      reading: reading({ paths: ["docs/guide.md"] }),
      standing: { kind: "new" },
    });
    expect(refusal).toBe(undefined);
  });
});
