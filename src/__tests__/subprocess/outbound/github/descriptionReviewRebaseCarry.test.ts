/*
 * A rebase that moves only the base under the same edit keeps both description-review carries, over real git: the
 * base edits another line of the very file the branch changed, so the change digest moves while the edit does not.
 * A schema-7 receipt carries on the identical patch, whole-description and per unit; a schema-6 receipt, and an edit
 * that itself moved, still ask for a fresh review. Synthetic values only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { descriptionReceiptOf } from "../../../../outbound/github/descriptionReview.js";
import { carriedCleanReview } from "../../../../outbound/github/descriptionReviewCarry.js";
import {
  type DescriptionManifestReading,
  type DescriptionUnderReview,
  descriptionManifestFor,
} from "../../../../outbound/github/descriptionReviewGate.js";
import {
  type DescriptionClaimText,
  identicalPatchCarryNotice,
} from "../../../../outbound/github/descriptionReviewMateriality.js";
import {
  DESCRIPTION_RULE_FILES,
  type DigestBoundUnitLedgerReceipt,
  SIX_CHECK_CARRY_DEPENDENCIES,
  type UnitLedgerReceipt,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import { decideUnitCarry } from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import { newestUnitCarrySource } from "../../../../outbound/github/descriptionReviewUnitCarryEvidence.js";
import {
  unitLedgerReceiptOf,
  unitLedgerSourcesOf,
} from "../../../../outbound/github/descriptionReviewUnitCarryReceipts.js";
import { gitInTemp } from "../../../tempGitRepo.js";

/** A fixed identity, no signing and no hooks, for every command that writes a commit. */
const IDENTITY: readonly string[] = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

const FILE = "src/count.ts";
const README = "a".repeat(64);
const CLAIMS: DescriptionClaimText = {
  body: "Counts each widget once.\n",
  commentBodies: [],
  imageProofs: [],
  title: "fix(widgets): count every widget once",
};

/** Twelve numbered lines, each one replaced where `edits` names its 1-based number. */
function lines({ edits }: { edits: Readonly<Record<number, string>> }): string {
  return Array.from({ length: 12 }, (_, index) => {
    const edited = edits[index + 1];
    if (edited === undefined) {
      return `export const line${String(index + 1)} = 0;\n`;
    }
    return `${edited}\n`;
  }).join("");
}

describe("a rebase that moves only the base under the same edit", () => {
  let root = "";
  let repo = "";
  let installed = "";

  /** Write `contents` to the file on the checked-out branch and commit it. */
  function commitFile({ contents, message }: { contents: string; message: string }): void {
    writeFileSync(join(repo, FILE), contents);
    gitInTemp({ args: ["add", "--all"], cwd: repo });
    gitInTemp({ args: [...IDENTITY, "commit", "--quiet", "--no-verify", "-m", message], cwd: repo });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sw-desc-rebase-"));
    repo = join(root, "repo");
    installed = join(root, "installed");
    for (const file of DESCRIPTION_RULE_FILES) {
      mkdirSync(dirname(join(installed, file)), { recursive: true });
      writeFileSync(join(installed, file), `# ${file}\n\nThe installed rule.\n`);
    }
    mkdirSync(join(repo, "src"), { recursive: true });
    gitInTemp({ args: ["init", "--quiet", "--initial-branch=main"], cwd: repo });
    commitFile({ contents: lines({ edits: {} }), message: "base" });
    gitInTemp({ args: ["checkout", "--quiet", "-b", "feature"], cwd: repo });
    commitFile({ contents: lines({ edits: { 10: "export const line10 = 1;" } }), message: "count once" });
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  /** The description on the feature branch against main, read afresh. */
  function reading(): DescriptionManifestReading {
    const description: DescriptionUnderReview = {
      baseBranch: "main",
      baseRef: "main",
      body: CLAIMS.body,
      comments: [],
      existingComments: [],
      headRef: "feature",
      images: [],
      installedRulesRoot: installed,
      repoDir: repo,
      repository: "acme/widgets",
      title: CLAIMS.title,
    };
    return unwrap(descriptionManifestFor({ description }));
  }

  /** Move main under the branch: the base edits line 2 of the same file, then the branch is rebased onto it. */
  function rebaseOntoMovedBase(): void {
    gitInTemp({ args: ["checkout", "--quiet", "main"], cwd: repo });
    commitFile({ contents: lines({ edits: { 2: "export const line2 = 2;" } }), message: "base moves" });
    gitInTemp({ args: ["checkout", "--quiet", "feature"], cwd: repo });
    gitInTemp({ args: [...IDENTITY, "rebase", "--quiet", "main"], cwd: repo });
  }

  /** The CLEAN schema-7 receipt `review-record` writes over a reading, every unit held ok. */
  function cleanReceiptOver({ reviewed }: { reviewed: DescriptionManifestReading }): UnitLedgerReceipt {
    const session = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };
    const receipt = descriptionReceiptOf({
      candidate: {
        baseSha: reviewed.change.mergeBaseSha,
        completedAtIso: "2026-12-01T02:00:00Z",
        diffSha256: "d".repeat(64),
        evidence: "",
        headSha: reviewed.change.headSha,
        id: "pass-reviewed",
        pass: "r1",
        property: { id: "p", statement: "s" },
        repoRoot: "/unused",
        reviewer: "codex",
        summary: "a summary",
        verdict: "CLEAN",
      },
      preparation: {
        baseSha: reviewed.change.mergeBaseSha,
        createdAtIso: "2026-12-01T01:59:00Z",
        headSha: reviewed.change.headSha,
        historicalReviewThreadIds: [],
        manifest: reviewed.manifest,
        manifestSha256: reviewed.writeManifestSha256,
        preparationId: "prep-reviewed",
        preparedBy: session,
        schemaVersion: 8,
      },
      receiptId: "R_reviewed",
      recordedAtIso: "2026-12-01T02:01:00Z",
      recordedBy: session,
      reviewedExistingComments: [],
      reviewedTreeDelta: reviewed.change.entries,
    });
    const change = { entries: reviewed.change.entries, patch: reviewed.patch.evidence };
    const decision = decideUnitCarry({
      context: {
        change,
        existingComments: [],
        manifest: reviewed.manifest,
        packetReadmeSha256: README,
        preparationSchemaVersion: 8,
      },
      freshUnits: [{ checks: ["ok", "ok", "ok", "ok", "ok", "ok"], id: "title:1", text: CLAIMS.title, why: null }],
      sources: [],
      dependencies: SIX_CHECK_CARRY_DEPENDENCIES,
    });
    return unitLedgerReceiptOf({
      decision,
      packetReadmeSha256: README,
      preparationSchemaVersion: 8,
      receipt,
      reviewedPatch: reviewed.patch.evidence,
    });
  }

  /** The whole-description carry of `receipt` over a reading. */
  function carryOver({
    current,
    receipt,
  }: {
    current: DescriptionManifestReading;
    receipt: UnitLedgerReceipt | DigestBoundUnitLedgerReceipt;
  }): ReturnType<typeof carriedCleanReview> {
    return carriedCleanReview({
      claims: CLAIMS,
      current: { entries: current.change.entries, patch: current.patch.evidence },
      home: root,
      receipts: [receipt],
      want: current.manifest,
    });
  }

  it("moves the change digest and keeps the patch evidence", () => {
    const before = reading();
    rebaseOntoMovedBase();
    const after = reading();
    expect([after.manifest.changeDigest === before.manifest.changeDigest, after.patch.evidence]).toStrictEqual([
      false,
      before.patch.evidence,
    ]);
  });

  it("carries a schema-7 receipt whole, naming the file the base moved under, and as a unit-carry source", () => {
    const receipt = cleanReceiptOver({ reviewed: reading() });
    rebaseOntoMovedBase();
    const after = reading();
    const context = {
      change: { entries: after.change.entries, patch: after.patch.evidence },
      existingComments: [],
      manifest: after.manifest,
      packetReadmeSha256: README,
      preparationSchemaVersion: 8,
    };
    expect([
      carryOver({ current: after, receipt }),
      newestUnitCarrySource({ context, sources: unitLedgerSourcesOf({ receipts: [receipt] }) })!,
    ]).toStrictEqual([
      {
        kind: "carried",
        notice: identicalPatchCarryNotice({ movedPaths: [FILE], receiptId: "R_reviewed" }),
        receipt,
      },
      { evidence: "same-evidence", source: unitLedgerSourcesOf({ receipts: [receipt] })[0]! },
    ]);
  });

  it("still asks again for a schema-6 receipt, which bound no patch", () => {
    const { reviewedPatch: _patch, ...fields } = cleanReceiptOver({ reviewed: reading() });
    const legacy: DigestBoundUnitLedgerReceipt = { ...fields, preparationSchemaVersion: 8, schemaVersion: 6 };
    rebaseOntoMovedBase();
    expect(carryOver({ current: reading(), receipt: legacy })).toStrictEqual({
      kind: "none",
      reasons: [`${FILE}'s status, mode or base-side content moved`],
    });
  });

  it("still asks again when the edit itself moved, even on the same base", () => {
    const receipt = cleanReceiptOver({ reviewed: reading() });
    commitFile({ contents: lines({ edits: { 10: "export const line10 = 3;" } }), message: "count differently" });
    expect(carryOver({ current: reading(), receipt })).toStrictEqual({
      kind: "none",
      reasons: [`${FILE} changed and is not Markdown`],
    });
  });
});
