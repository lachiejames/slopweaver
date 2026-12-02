/*
 * The cited evidence a description review binds: the digest over each file's packet path and bytes, the schema-3
 * manifest it makes, and which stored preparations may hold one. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { changeDigestOf } from "../../../../outbound/github/descriptionChangeDigest.js";
import { buildDescriptionManifest, manifestSha256Of } from "../../../../outbound/github/descriptionReview.js";
import {
  evidenceBoundManifest,
  evidenceSha256Of,
  packetEvidencePaths,
} from "../../../../outbound/github/descriptionReviewEvidenceDigest.js";
import { isPreparation } from "../../../../outbound/github/descriptionReviewShapes.js";

const WRITE = buildDescriptionManifest({
  baseBranch: "main",
  body: "A body.",
  changeDigest: changeDigestOf({ entries: [] }),
  comments: [],
  existingComments: [],
  images: [],
  repository: "acme/widgets",
  rulesSha256: "r".repeat(64),
  title: "fix: a title",
});

const RECORD = { contents: "the record", name: "notes/record.md" };
const LOG = { contents: "a log line", name: "run.log" };

describe("packetEvidencePaths", () => {
  it("numbers each file in commit order under evidence/, by its base name", () => {
    expect(packetEvidencePaths({ evidence: [RECORD, LOG] }).map((one) => one.path)).toStrictEqual([
      "evidence/01-record.md",
      "evidence/02-run.log",
    ]);
  });
});

describe("evidenceSha256Of", () => {
  it("moves with a file's bytes, its order and its presence, and holds for the same set", () => {
    const digest = evidenceSha256Of({ evidence: [RECORD, LOG] });
    expect([
      evidenceSha256Of({ evidence: [RECORD, LOG] }) === digest,
      evidenceSha256Of({ evidence: [{ ...RECORD, contents: "the record!" }, LOG] }) === digest,
      evidenceSha256Of({ evidence: [LOG, RECORD] }) === digest,
      evidenceSha256Of({ evidence: [RECORD] }) === digest,
      evidenceSha256Of({ evidence: [] }) === digest,
    ]).toStrictEqual([true, false, false, false, false]);
  });
});

describe("evidenceBoundManifest", () => {
  it("is the write manifest at schema 3 with the evidence digest, so its own digest differs", () => {
    const bound = evidenceBoundManifest({ evidence: [RECORD], writeManifest: WRITE });
    expect(bound).toStrictEqual({
      ...WRITE,
      evidenceSha256: evidenceSha256Of({ evidence: [RECORD] }),
      schemaVersion: 3,
    });
    expect(manifestSha256Of({ manifest: bound })).not.toBe(manifestSha256Of({ manifest: WRITE }));
  });
});

describe("isPreparation over the manifest schema", () => {
  const bound = evidenceBoundManifest({ evidence: [RECORD], writeManifest: WRITE });

  /** A schema-`schemaVersion` preparation record holding `manifest`. */
  function record({ manifest, schemaVersion }: { manifest: unknown; schemaVersion: number }): unknown {
    return {
      baseSha: "1".repeat(40),
      createdAtIso: "2026-12-01T01:00:00.000Z",
      headSha: "2".repeat(40),
      historicalReviewThreadIds: [],
      manifest,
      manifestSha256: "m".repeat(64),
      preparationId: "a0000001-0000-4000-8000-000000000001",
      preparedBy: null,
      schemaVersion,
    };
  }

  it("takes an evidence-bound manifest only in a schema-8 preparation, and an evidence-free one in either", () => {
    expect([
      isPreparation(record({ manifest: bound, schemaVersion: 8 })),
      isPreparation(record({ manifest: WRITE, schemaVersion: 8 })),
      isPreparation(record({ manifest: WRITE, schemaVersion: 7 })),
      isPreparation(record({ manifest: bound, schemaVersion: 7 })),
    ]).toStrictEqual([true, true, true, false]);
  });

  it("refuses a schema-3 manifest with no evidence digest, and a schema-2 one carrying one", () => {
    const { evidenceSha256: _digest, ...unbound } = bound;
    expect([
      isPreparation(record({ manifest: unbound, schemaVersion: 8 })),
      isPreparation(record({ manifest: { ...bound, evidenceSha256: "short" }, schemaVersion: 8 })),
      isPreparation(record({ manifest: { ...WRITE, evidenceSha256: "e".repeat(64) }, schemaVersion: 8 })),
    ]).toStrictEqual([false, false, false]);
  });
});
