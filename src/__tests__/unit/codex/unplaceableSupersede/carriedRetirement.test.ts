/**
 * A no-tree record retired on a branch, judged for a branch cut from that one.
 *
 * The measured shape: a p2 READY with no tree, retired by `codex supersede` on the parent beside a later placed p2,
 * and a child branch cut from the parent in the same checkout. Continuity carries the parent's placed plan onto the
 * child, so the child's ledger holds the very replacement the retirement row names, yet the row was taken under
 * the parent's name. One row per record is the limit, so the child could never retire the record itself.
 */

import { describe, expect, it } from "vitest";

import type { BranchContinuity } from "../../../../codex/branchContinuity.js";
import { evidenceForBranch } from "../../../../codex/branchContinuityView.js";
import type { FallbackReceiptScan } from "../../../../codex/fallbackDocuments.js";
import { type BranchLedger, type LedgerEntry, ledgerForBranch } from "../../../../codex/ledger.js";
import { type Supersession, unplaceableSupersedeRefusal } from "../../../../codex/supersession.js";
import type { CodexArtifactRecord } from "../../../../codex/types.js";
import { HEAD, planRecord, REPO, treeOn } from "../ledger/fixtures.js";
import { entry } from "./harness.js";

const PARENT = "feature/abc-1";
const CHILD = "feature/abc-1-follow-up";
const CUT_AT = Date.parse("2026-08-02T02:00:00.000Z") / 1000;

/** No receipts at all: the case is about pass records alone. */
const NO_RECEIPTS: FallbackReceiptScan = {
  foreign: 0,
  foreignModes: [],
  foreignReceipts: [],
  pending: 0,
  pendingPlans: 0,
  planReceipts: [],
  problems: [],
  receipts: [],
  unboundReceipts: [],
  unreadable: 0,
};

/** The no-tree p2, recorded before the replacement. */
const NO_TREE: CodexArtifactRecord = {
  ...planRecord({ createdAtIso: "2026-08-02T00:30:00.000Z", pass: "p2", tree: undefined }),
  artifactId: "9bdb9fd8",
};

/** The placed p2 on the parent that the retirement row names. */
const REPLACEMENT: CodexArtifactRecord = {
  ...planRecord({
    createdAtIso: "2026-08-02T01:00:00.000Z",
    pass: "p2",
    tree: treeOn({ branch: PARENT, headSha: HEAD, patch: "" }),
  }),
  artifactId: "fcc30b6b",
};

/** The one row `codex supersede` wrote, on the parent. */
const ROW: Supersession = {
  artifactId: "9bdb9fd8",
  atIso: "2026-08-02T01:30:00.000Z",
  branch: PARENT,
  kind: "no-tree",
  mode: "plan",
  pass: "p2",
  reason: "fcc30b6b re-planned on a captured tree",
  replacedBy: "fcc30b6b",
};

/** The child cut from the parent in this checkout, at {@link CUT_AT}. */
const CUT: BranchContinuity = {
  roots: new Set([REPO]),
  target: CHILD,
  windows: [{ afterEpochSeconds: undefined, branch: PARENT, root: REPO, throughEpochSeconds: CUT_AT }],
};

/** The child's ledger, folded from the evidence as the child's readers see it under `continuity`. */
function childLedger({ continuity }: { continuity: BranchContinuity }): ReturnType<typeof ledgerForBranch> {
  const viewed = evidenceForBranch({
    continuity,
    receipts: NO_RECEIPTS,
    scan: { records: [NO_TREE, REPLACEMENT], unreadable: 0, withoutSidecar: 0 },
  });
  return ledgerForBranch({
    branch: CHILD,
    now: undefined,
    records: viewed.scan.records,
    repoRoot: REPO,
    supersessions: new Map([["9bdb9fd8", ROW]]),
  });
}

describe("a no-tree retirement taken on a branch the judged one was cut from", () => {
  it("retires the record on the child when continuity carries the replacement the row names", () => {
    const ledger = childLedger({ continuity: CUT });
    expect(ledger.entries.map((each) => each.artifactId)).toEqual(["fcc30b6b"]);
    expect([ledger.unknowable, ledger.unplaceable[0]!.superseded]).toEqual([0, ROW]);
  });

  it("keeps counting it on the child when no continuity carries the replacement", () => {
    const ledger = childLedger({ continuity: { ...CUT, windows: [] } });
    expect(ledger.entries).toEqual([]);
    expect([ledger.unknowable, ledger.unplaceable[0]!.superseded]).toEqual([1, undefined]);
  });

  it("reads the carried retirement as already spent, so supersede still takes one row per record", () => {
    const ledger = childLedger({ continuity: CUT });
    expect(
      unplaceableSupersedeRefusal({
        alreadyRetired: new Set(["9bdb9fd8"]),
        artifactId: "9bdb9fd8",
        entries: ledger.entries,
        unplaceable: ledger.unplaceable,
      }),
    ).toBe("9bdb9fd8 is already superseded — one row retires it once, and the row is permanent");
  });
});

describe("which rows on the judged branch carry a no-tree retirement taken elsewhere", () => {
  /** A placed p2 row under the replacement's id, which a case overrides. */
  const PLAN_ROW = {
    artifactId: "fcc30b6b",
    createdAtIso: "2026-08-02T01:00:00.000Z",
    mode: "plan",
    pass: "p2",
    propertyId: undefined,
  } as const;

  /** The child's ledger over the no-tree record alone, with `fallbackEntries` as its only placed rows. */
  function ledgerBeside({ fallbackEntries }: { fallbackEntries: readonly LedgerEntry[] }): BranchLedger {
    return ledgerForBranch({
      branch: CHILD,
      fallbackEntries,
      now: undefined,
      records: [NO_TREE],
      repoRoot: REPO,
      supersessions: new Map([["9bdb9fd8", ROW]]),
    });
  }

  /** The retirement standing on the child, as `[unknowable, superseded]`. */
  function standing({ ledger }: { ledger: BranchLedger }): readonly unknown[] {
    return [ledger.unknowable, ledger.unplaceable[0]!.superseded];
  }

  it("does not retire it beside a placed row under another id", () => {
    const other = entry({ ...PLAN_ROW, artifactId: "0a1b2c3d" });
    expect(standing({ ledger: ledgerBeside({ fallbackEntries: [other] }) })).toEqual([1, undefined]);
  });

  it("retires it beside a fallback receipt carrying the replacement's id", () => {
    const receipt = entry({ ...PLAN_ROW, provider: "claude-code" });
    expect(standing({ ledger: ledgerBeside({ fallbackEntries: [receipt] }) })).toEqual([0, ROW]);
  });

  it("still retires it once that replacement has gone stale", () => {
    const stale = entry({
      ...PLAN_ROW,
      freshness: { kind: "stale", reason: "the committed tree changed after the pass read it" },
    });
    expect(standing({ ledger: ledgerBeside({ fallbackEntries: [stale] }) })).toEqual([0, ROW]);
  });

  it("still retires it once that replacement's own wording was retired", () => {
    const retired = entry({ artifactId: "fcc30b6b", createdAtIso: "2026-08-02T01:00:00.000Z" });
    const ledger = ledgerForBranch({
      branch: CHILD,
      fallbackEntries: [retired],
      now: undefined,
      records: [NO_TREE],
      repoRoot: REPO,
      supersessions: new Map<string, Supersession>([
        ["9bdb9fd8", ROW],
        [
          "fcc30b6b",
          {
            artifactId: "fcc30b6b",
            atIso: "2026-08-02T03:00:00.000Z",
            propertyId: "r1-01",
            reason: "unsatisfiable wording",
            replacedBy: "5e6f7a8b",
          },
        ],
      ]),
    });
    expect(ledger.entries[0]!.superseded!.replacedBy).toBe("5e6f7a8b");
    expect(standing({ ledger })).toEqual([0, ROW]);
  });

  it("does not retire it from another checkout's ledger holding the replacement", () => {
    const ledger = ledgerForBranch({
      branch: CHILD,
      now: undefined,
      records: [NO_TREE, { ...REPLACEMENT, repoRoot: "/w/acme-clone", tree: { ...REPLACEMENT.tree!, branch: CHILD } }],
      repoRoot: REPO,
      supersessions: new Map([["9bdb9fd8", ROW]]),
    });
    expect([ledger.entries, ...standing({ ledger })]).toEqual([[], 1, undefined]);
  });
});
