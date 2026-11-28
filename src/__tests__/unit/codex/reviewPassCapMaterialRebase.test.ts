/**
 * The one pass past the cap a MATERIAL rebase earns, as a pure decision: with exactly the cap spent, a new diff is
 * admitted only when pass two's newest row and the candidate both carry a reviewed patch, the base moved forward to
 * commits pass two never held, the edit's identity matches no reviewed pass and git says history was rewritten. Each
 * failed fact refuses in its own name, git is asked only once the recorded facts hold, and there is never a fourth by
 * this route.
 */
import { describe, expect, it } from "vitest";

import type { LedgerEntry } from "../../../codex/ledger.js";
import type { ReviewedPatch } from "../../../codex/patchIdentity.js";
import { type Ancestry, type ReviewCapDecision, reviewCapDecision } from "../../../codex/reviewPassCap.js";
import { ledgerRow as row } from "./ledgerEntryFixture.js";

const OLD_BASE = "1".repeat(40);
const NEW_BASE = "2".repeat(40);
const PASS_TWO_HEAD = "3".repeat(40);
const REBASED_HEAD = "4".repeat(40);
const EDIT = "a".repeat(64);
const CHANGED_EDIT = "b".repeat(64);
const PASS_ONE_EDIT = "c".repeat(64);

/** Pass two's reviewed patch: the old base, its head, the edit as reviewed. */
const PASS_TWO: ReviewedPatch = { baseSha: OLD_BASE, headSha: PASS_TWO_HEAD, patchIdentitySha256: EDIT };

/** A rebased candidate whose edit changed. */
const MATERIAL: ReviewedPatch = { baseSha: NEW_BASE, headSha: REBASED_HEAD, patchIdentitySha256: CHANGED_EDIT };

/** The three questions a material rebase asks git, keyed `ancestor>descendant`, each answered as a real rebase. */
const BASE_FORWARD = `${OLD_BASE}>${NEW_BASE}`;
const BASE_NEW = `${NEW_BASE}>${PASS_TWO_HEAD}`;
const HISTORY_REWRITTEN = `${PASS_TWO_HEAD}>${REBASED_HEAD}`;
const REBASE_ANSWERS: Readonly<Record<string, Ancestry>> = {
  [BASE_FORWARD]: "ancestor",
  [BASE_NEW]: "not-ancestor",
  [HISTORY_REWRITTEN]: "not-ancestor",
};

/** Two general passes, `a` then `b`, pass two's row carrying `passTwo` — an explicit `undefined` included. */
function twoPasses(over: { passTwo?: ReviewedPatch | undefined } = {}): readonly LedgerEntry[] {
  const { passTwo } = { passTwo: PASS_TWO, ...over };
  return [
    row({ artifactId: "second", createdAtIso: "2026-11-11T02:00:00.000Z", diffSha256: "b", reviewedPatch: passTwo }),
    row({ artifactId: "first", reviewedPatch: { ...PASS_TWO, patchIdentitySha256: PASS_ONE_EDIT } }),
  ];
}

/**
 * The decision over candidate diff `c` with a material candidate patch, git answering as a real rebase would; a case
 * overrides what it is about, an explicit `undefined` included (a spread keeps it, where a destructuring default
 * would not). `asked` is every question git was asked, as `ancestor>descendant`.
 */
function decide(
  over: {
    answers?: Readonly<Record<string, Ancestry>>;
    approvedPastCap?: boolean;
    candidateDiffSha256?: string;
    candidatePatch?: ReviewedPatch | undefined;
    entries?: readonly LedgerEntry[];
    lane?: "general" | "baseline-bump-witness";
  } = {},
): { readonly decision: ReviewCapDecision; readonly asked: readonly string[] } {
  const { answers, approvedPastCap, candidateDiffSha256, candidatePatch, entries, lane } = {
    approvedPastCap: false,
    candidateDiffSha256: "c",
    candidatePatch: MATERIAL,
    entries: twoPasses(),
    lane: "general" as const,
    ...over,
    answers: { ...REBASE_ANSWERS, ...over.answers },
  };
  const asked: string[] = [];
  const decision = reviewCapDecision({
    ancestry: ({ ancestor, descendant }) => {
      asked.push(`${ancestor}>${descendant}`);
      return answers[`${ancestor}>${descendant}`]!;
    },
    approvedPastCap,
    candidateDiffSha256,
    candidatePatch,
    entries,
    lane,
  });
  return { asked, decision };
}

describe("reviewCapDecision on a material rebase", () => {
  it("admits a third pass when the base moved forward, the edit changed and history was rewritten", () => {
    const { asked, decision } = decide({});
    expect(decision).toEqual({ kind: "allowed", materialRebase: true, pass: 3, pastCap: true });
    expect(asked).toEqual([BASE_FORWARD, BASE_NEW, HISTORY_REWRITTEN]);
  });

  it("refuses an identical patch after the base moved, without asking git", () => {
    const { asked, decision } = decide({ candidatePatch: { ...MATERIAL, patchIdentitySha256: EDIT } });
    expect(decision).toEqual({ kind: "capped", refusal: "identical-patch", reviewed: ["a", "b"] });
    expect(asked).toEqual([]);
  });

  it("refuses an edit rebased back to pass ONE's as an identical patch too", () => {
    const { asked, decision } = decide({ candidatePatch: { ...MATERIAL, patchIdentitySha256: PASS_ONE_EDIT } });
    expect(decision).toEqual({ kind: "capped", refusal: "identical-patch", reviewed: ["a", "b"] });
    expect(asked).toEqual([]);
  });

  it("refuses pass one's edit even when a newer pass-one retry recorded no identity, never reading only the newest", () => {
    const [second, first] = twoPasses();
    const newerPassOne = row({
      artifactId: "again",
      createdAtIso: "2026-11-11T03:00:00.000Z",
      reviewedPatch: undefined,
    });
    const { asked, decision } = decide({
      candidatePatch: { ...MATERIAL, patchIdentitySha256: PASS_ONE_EDIT },
      entries: [newerPassOne, second!, first!],
    });
    expect(decision).toEqual({ kind: "capped", refusal: "identical-patch", reviewed: ["a", "b"] });
    expect(asked).toEqual([]);
  });

  it("refuses a changed edit on an unchanged base as a fix after pass two, without asking git", () => {
    const { asked, decision } = decide({ candidatePatch: { ...MATERIAL, baseSha: OLD_BASE } });
    expect(decision).toEqual({ kind: "capped", refusal: "base-unchanged", reviewed: ["a", "b"] });
    expect(asked).toEqual([]);
  });

  it("refuses a base that pass two's base is not an ancestor of — a different ref — asking nothing more", () => {
    const { asked, decision } = decide({ answers: { [BASE_FORWARD]: "not-ancestor" } });
    expect(decision).toEqual({ kind: "capped", refusal: "base-not-forward", reviewed: ["a", "b"] });
    expect(asked).toEqual([BASE_FORWARD]);
  });

  it("refuses a base that pass two's head already held — a commit of the branch, never new base", () => {
    const { asked, decision } = decide({ answers: { [BASE_NEW]: "ancestor" } });
    expect(decision).toEqual({ kind: "capped", refusal: "base-held-by-pass-two", reviewed: ["a", "b"] });
    expect(asked).toEqual([BASE_FORWARD, BASE_NEW]);
  });

  it("refuses when pass two's head is still an ancestor — the base merged in, not a rebase", () => {
    expect(decide({ answers: { [HISTORY_REWRITTEN]: "ancestor" } }).decision).toEqual({
      kind: "capped",
      refusal: "history-extended",
      reviewed: ["a", "b"],
    });
  });

  it.each([
    { asked: [BASE_FORWARD], question: BASE_FORWARD },
    { asked: [BASE_FORWARD, BASE_NEW], question: BASE_NEW },
    { asked: [BASE_FORWARD, BASE_NEW, HISTORY_REWRITTEN], question: HISTORY_REWRITTEN },
  ])("refuses when git cannot answer $question, and asks nothing after it", ({ asked, question }) => {
    const result = decide({ answers: { [question]: "unreadable" } });
    expect(result.decision).toEqual({ kind: "capped", refusal: "ancestry-unreadable", reviewed: ["a", "b"] });
    expect(result.asked).toEqual(asked);
  });

  it("refuses when pass two's row predates the identity, without asking git", () => {
    const { asked, decision } = decide({ entries: twoPasses({ passTwo: undefined }) });
    expect(decision).toEqual({ kind: "capped", refusal: "no-patch-evidence", reviewed: ["a", "b"] });
    expect(asked).toEqual([]);
  });

  it("refuses when the candidate carries no reviewed patch", () => {
    expect(decide({ candidatePatch: undefined }).decision).toEqual({
      kind: "capped",
      refusal: "no-patch-evidence",
      reviewed: ["a", "b"],
    });
  });

  it("reads pass two's NEWEST row, never borrowing an older sibling's evidence", () => {
    const entries = [
      row({ artifactId: "retry", createdAtIso: "2026-11-11T03:00:00.000Z", diffSha256: "b", reviewedPatch: undefined }),
      ...twoPasses(),
    ];
    expect(decide({ entries }).decision).toEqual({
      kind: "capped",
      refusal: "no-patch-evidence",
      reviewed: ["a", "b"],
    });
  });

  it("reads a Claude fallback receipt as pass two exactly as a Codex row", () => {
    const [second, first] = twoPasses();
    const entries = [{ ...second!, provider: "claude-code" as const }, first!];
    expect(decide({ entries }).decision).toEqual({ kind: "allowed", materialRebase: true, pass: 3, pastCap: true });
  });

  it("never admits a fourth diff by this route, however material, and never asks git for one", () => {
    const entries = [
      row({ artifactId: "third", createdAtIso: "2026-11-11T04:00:00.000Z", diffSha256: "c" }),
      ...twoPasses(),
    ];
    const { asked, decision } = decide({ candidateDiffSha256: "d", entries });
    expect(decision).toEqual({ kind: "capped", refusal: "beyond-the-rebase-pass", reviewed: ["a", "b", "c"] });
    expect(asked).toEqual([]);
  });

  it("still admits a fourth diff the supervisor extended, as today", () => {
    const entries = [
      row({ artifactId: "third", createdAtIso: "2026-11-11T04:00:00.000Z", diffSha256: "c" }),
      ...twoPasses(),
    ];
    expect(decide({ approvedPastCap: true, candidateDiffSha256: "d", entries }).decision).toEqual({
      kind: "allowed",
      materialRebase: false,
      pass: 4,
      pastCap: true,
    });
  });

  it("lets an extension admit the third diff without asking git", () => {
    const { asked, decision } = decide({ answers: { [HISTORY_REWRITTEN]: "ancestor" }, approvedPastCap: true });
    expect(decision).toEqual({ kind: "allowed", materialRebase: false, pass: 3, pastCap: true });
    expect(asked).toEqual([]);
  });

  it("applies in the witness lane on that lane's own count", () => {
    const witnessRows = twoPasses().map((entry) => ({
      ...entry,
      pass: "r3" as const,
      propertyId: `baseline-bump-${"e".repeat(64)}`,
      propertyStatement: `Ratchet bump ${"e".repeat(64)}: each loosening listed is JUSTIFIED`,
    }));
    expect(decide({ entries: witnessRows, lane: "baseline-bump-witness" }).decision).toEqual({
      kind: "allowed",
      materialRebase: true,
      pass: 3,
      pastCap: true,
    });
    expect(decide({ entries: witnessRows, lane: "general" }).decision).toEqual({
      kind: "allowed",
      materialRebase: false,
      pass: 1,
      pastCap: false,
    });
  });
});
