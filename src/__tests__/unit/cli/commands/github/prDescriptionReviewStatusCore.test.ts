/*
 * The pure half of `github pr review-status`: its arguments, the per-field table, the report each coverage reads as,
 * and the exit code each verdict answers.
 */
import { describe, expect, it } from "vitest";

import {
  descriptionReviewFieldComparisons,
  descriptionReviewStatusReport,
  exitCodeForDescriptionReviewStatus,
  GITHUB_PR_REVIEW_STATUS_FLAG_NAMES,
  parseGithubPrReviewStatusArgs,
  renderDescriptionReviewStatusText,
} from "../../../../../cli/commands/github/prDescriptionReviewStatusCore.js";
import { GITHUB_PR_REVIEW_STATUS_USAGE } from "../../../../../cli/commands/github/prDescriptionReviewUsage.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { DescriptionReviewErrors } from "../../../../../outbound/github/descriptionReviewErrors.js";
import type { DescriptionManifestReading } from "../../../../../outbound/github/descriptionReviewGate.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
} from "../../../../../outbound/github/descriptionReviewTypes.js";

const HEAD = "1111111111111111111111111111111111111111";
const MERGE_BASE = "2222222222222222222222222222222222222222";

const MANIFEST: DescriptionReviewManifest = {
  baseBranch: "main",
  bodySha256: "b".repeat(64),
  changeDigest: "description-change-digest/v1:abc",
  commentsSha256: "c".repeat(64),
  existingCommentsSha256: "e".repeat(64),
  images: [],
  repository: "acme/widgets",
  rulesSha256: "r".repeat(64),
  schemaVersion: 2,
  titleSha256: "t".repeat(64),
};

const READING: DescriptionManifestReading = {
  change: { changeDigest: MANIFEST.changeDigest, entries: [], headSha: HEAD, mergeBaseSha: MERGE_BASE },
  manifest: MANIFEST,
  patch: { evidence: { binaryPaths: [], patchIdentitySha256: "p".repeat(64) }, text: "" },
  rules: [],
  rulesOrigin: { kind: "installed" },
  writeManifestSha256: "m".repeat(64),
};

/** A receipt over a manifest, CLEAN unless named. */
function receiptOver({
  manifest,
  verdict = "CLEAN",
}: {
  manifest: DescriptionReviewManifest;
  verdict?: "CLEAN" | "BROKEN";
}): DescriptionReviewReceipt {
  return {
    manifest,
    manifestSha256: "n".repeat(64),
    preparationId: "prep-1",
    preparedBy: null,
    receiptId: "receipt-1",
    recordedAtIso: "2026-11-17T01:00:00.000Z",
    recordedBy: null,
    reviewId: "pass-1",
    reviewer: "codex",
    schemaVersion: 2,
    summary: "Every claim holds.",
    verdict,
  };
}

/** A report over one coverage, every other input fixed. */
function reportOf({ coverage }: { coverage: Parameters<typeof descriptionReviewStatusReport>[0]["coverage"] }) {
  return descriptionReviewStatusReport({
    coverage,
    githubHeadSha: HEAD,
    number: 7,
    reading: READING,
    repository: "acme/widgets",
    requestedHead: HEAD,
  });
}

describe("parseGithubPrReviewStatusArgs", () => {
  it("reads every flag", () => {
    const rest = ["--repo", "acme/widgets", "--number", "7", "--head", "feature", "--cwd", "/repo", "--json"];
    expect(unwrap(parseGithubPrReviewStatusArgs({ rest: [...rest, "--home", "/h"] }))).toStrictEqual({
      cwd: "/repo",
      headRef: "feature",
      home: "/h",
      json: true,
      number: 7,
      owner: "acme",
      repo: "widgets",
    });
  });

  it("leaves the head, checkout and home to their defaults when unnamed", () => {
    const args = unwrap(parseGithubPrReviewStatusArgs({ rest: ["--repo", "acme/widgets", "--number", "7"] }));
    expect([args.headRef, args.cwd, args.home, args.json]).toStrictEqual([undefined, undefined, undefined, false]);
  });

  it("names every missing or malformed required flag at once", () => {
    const error = unwrapErr(parseGithubPrReviewStatusArgs({ rest: ["--repo", "widgets", "--number", "0"] }));
    expect(error).toStrictEqual(
      DescriptionReviewErrors.usage({
        problems: [
          '--repo is required as owner/name; got "widgets"',
          '--number is required as a positive integer; got "0"',
        ],
      }),
    );
  });

  it("refuses a flag it does not declare", () => {
    expect(
      unwrapErr(parseGithubPrReviewStatusArgs({ rest: ["--repo", "acme/widgets", "--number", "7", "--apply"] })).code,
    ).toBe("USAGE");
  });

  it("advertises every flag it accepts in its usage", () => {
    expect(GITHUB_PR_REVIEW_STATUS_FLAG_NAMES.length).toBeGreaterThan(0);
    expect(
      GITHUB_PR_REVIEW_STATUS_FLAG_NAMES.filter((flag) => !GITHUB_PR_REVIEW_STATUS_USAGE.includes(flag)),
    ).toStrictEqual([]);
  });
});

describe("descriptionReviewFieldComparisons", () => {
  it("marks only the field that moved as differing, and keeps both values", () => {
    const rows = descriptionReviewFieldComparisons({
      live: MANIFEST,
      receipt: { ...MANIFEST, rulesSha256: "s".repeat(64) },
    });
    expect(rows.map((row) => [row.field, row.comparison])).toStrictEqual([
      ["repository", "match"],
      ["title", "match"],
      ["body", "match"],
      ["comments", "match"],
      ["existingComments", "match"],
      ["images", "match"],
      ["rules", "differs"],
      ["changeSet", "match"],
    ]);
    const rules = rows.find((row) => row.field === "rules")!;
    expect([rules.receiptValue, rules.liveValue]).toStrictEqual([
      `sha256:${"s".repeat(64)}`,
      `sha256:${"r".repeat(64)}`,
    ]);
  });

  it("reads a moved base branch as a differing repository row", () => {
    const rows = descriptionReviewFieldComparisons({ live: MANIFEST, receipt: { ...MANIFEST, baseBranch: "release" } });
    expect(rows[0]).toStrictEqual({
      comparison: "differs",
      field: "repository",
      liveValue: "acme/widgets onto main",
      receiptValue: "acme/widgets onto release",
    });
  });

  it("compares nothing when no receipt is there", () => {
    const rows = descriptionReviewFieldComparisons({ live: MANIFEST, receipt: undefined });
    expect(rows.map((row) => [row.comparison, row.receiptValue])).toStrictEqual(
      Array.from({ length: 8 }, () => ["no-receipt", null]),
    );
  });
});

describe("descriptionReviewStatusReport", () => {
  it("reads a carried review as carrying, naming the receipt it carried and the notice", () => {
    const report = reportOf({
      coverage: {
        kind: "carried",
        notice: "carried over a test-only change",
        receipt: receiptOver({ manifest: MANIFEST }),
        skippedReceipts: ["skipped /home/receipts/old.json: retired"],
      },
    });
    expect([report.verdict, report.carries, report.receipt!.role, report.reasons]).toStrictEqual([
      "carried",
      true,
      "matched",
      ["carried over a test-only change", "skipped /home/receipts/old.json: retired"],
    ]);
  });

  it("reads a reactivated history thread as missing over a matching receipt, naming the threads", () => {
    const report = reportOf({
      coverage: {
        kind: "history-reactivated",
        receipt: receiptOver({ manifest: MANIFEST }),
        skippedReceipts: [],
        threadIds: ["T_1", "T_2"],
      },
    });
    expect([report.verdict, report.carries, report.receipt!.receiptId]).toStrictEqual(["missing", false, "receipt-1"]);
    expect(report.fields.every((row) => row.comparison === "match")).toBe(true);
    expect(report.reasons).toStrictEqual([
      "receipt receipt-1 read these threads as history and they are live again: T_1, T_2",
    ]);
  });

  it("carries the base, head and rules origin the decision read", () => {
    const report = reportOf({ coverage: { kind: "exact", receipt: receiptOver({ manifest: MANIFEST }) } });
    expect([report.base, report.head, report.rulesOrigin, report.outgoingComments]).toStrictEqual([
      { branch: "main", mergeBaseSha: MERGE_BASE, ref: "origin/main" },
      { githubSha: HEAD, requested: HEAD, resolvedSha: HEAD },
      { kind: "installed" },
      0,
    ]);
  });
});

describe("renderDescriptionReviewStatusText", () => {
  it("says the receipt does not carry when none covers it, and lists why", () => {
    const report = reportOf({
      coverage: {
        differences: ["the body changed"],
        kind: "missing",
        manifestSha256: READING.writeManifestSha256,
        nearest: undefined,
        skippedReceipts: ["skipped /home/receipts/old.json: retired"],
      },
    });
    const lines = renderDescriptionReviewStatusText({ report });
    expect(lines[0]).toBe(
      "acme/widgets#7 description review does NOT carry: no CLEAN review covers the description as it stands",
    );
    expect(lines[1]).toBe("  receipt: none recorded for this repository and base");
    expect(lines.slice(-2)).toStrictEqual(["  - skipped /home/receipts/old.json: retired", "  - the body changed"]);
  });
});

describe("exitCodeForDescriptionReviewStatus", () => {
  it("exits 0 only when the receipt carries, 1 on BROKEN, 3 when none covers it", () => {
    const verdicts = ["exact", "carried", "broken", "missing"] as const;
    expect(verdicts.map((verdict) => exitCodeForDescriptionReviewStatus({ verdict }))).toStrictEqual([0, 0, 1, 3]);
  });
});
