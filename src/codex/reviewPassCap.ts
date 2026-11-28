/**
 * The two-pass review cap, the owner's ruling: one Codex plan, at most TWO review passes, then the change lands
 * with any remaining finding named in the pull request body. A landing rate of about four pull requests a day
 * against about eighty was not acceptable to the owner, who named seven review passes on one change.
 *
 * ## What one review PASS is
 *
 * **One distinct reviewed DIFF on the branch** — the `diffSha256` a review row judged — that reached a verdict a
 * review can give (`CLEAN` or `BROKEN`). Not a model call, a property, a pass id, a commit or a ledger row:
 *
 * - every property of one fan-out shares the diff, so a fan-out is one pass;
 * - `r1`, `r2` and `r3` over one diff are one pass — they are review PROFILES, never ordinals;
 * - a conflict-free rebase leaves the diff's sha256 unchanged (`./diffCarry.ts` carries a review across it on
 *   exactly that key), so it is not another pass;
 * - a `NO_VERDICT` or `FATAL` over a diff established nothing and spends no slot, and a retry over a diff that
 *   already has a verdict is part of that pass;
 * - a Claude fallback receipt counts exactly as a Codex row does — the cap is on review, not on a provider;
 * - a SUPERSEDED row still counts: a retirement changes what the floor reads, never what was spent.
 *
 * A fix that changes the diff and is reviewed again is the next pass. The floor (`./ledger.ts`'s
 * `assessCodexLoop`) reads {@link reviewedDiffs} to decide when a BROKEN finding becomes a leftover; review
 * admission (`../cli/commands/codex/reviewCapGate.ts`) reads {@link reviewCapDecision} to refuse a third.
 *
 * ## Two lanes, each with its own count
 *
 * Every rule above is per LANE (`./reviewLane.ts`). The general lane is every review there has always been, and
 * its two passes stay the owner's base number. The baseline-bump witness lane holds only the exact
 * adversarial review a ratchet bump's landing requires, admitted one property at a time; its rows spend no general
 * pass and never serve the pairing floor, and it has its own {@link WITNESS_REVIEW_PASS_CAP}. So a branch that
 * spent its two general passes can still take its witness, and the witness can never buy a third general review.
 *
 * ## One pass past the cap on a MATERIAL rebase, and only then
 *
 * The owner's general rule: a rebase that incurred material changes to the diff earns one extra review; an
 * identical patch after a rebase earns none. So with EXACTLY the lane's cap spent, a new diff is admitted as the
 * next pass when six facts hold, each read off recorded state or asked of git rather than judged:
 *
 * 1. pass two's newest row and the candidate both carry a reviewed patch (`./patchIdentity.ts`) — a row written
 *    before the identity existed proves nothing, so it stays capped, never guessed;
 * 2. the candidate's merge base differs from pass two's;
 * 3. the candidate's edit identity differs from EVERY reviewed pass's — the edit itself changed, with the base's own
 *    movement taken out, so a pure rebase compares equal and is refused as an identical patch, and so is an edit
 *    rebased back to pass one's;
 * 4. git shows pass two's merge base IS an ancestor of the candidate's — the base moved FORWARD. The base is the
 *    merge base of whatever `--base` the caller names, so a different ref, an older one, is not a rebase;
 * 5. git shows the candidate's merge base is NOT an ancestor of pass two's head — it is new base, never a commit the
 *    branch already held, which a `--base` naming the branch's own commit would otherwise pass for;
 * 6. git shows pass two's head is NOT an ancestor of the candidate's — history was rewritten, which tells a
 *    rebase from merging the base in.
 *
 * The caller asks git ({@link Ancestry}) only when the first three hold, in that order, stopping at the first no.
 * That is the last pass this route admits: with more than the cap spent, only an extension admits a new diff.
 * What it cannot see, stated: a seat can rebase and bundle an unrelated fix into the same diff. A clean rebase that
 * needs a hand edit to fit an API the base changed has exactly that shape, so no recorded fact separates them; nor
 * does any fact tell the base branch from a side branch a seat cut and rebased onto, since no row names the base
 * ref. The blast radius of each is one pass.
 *
 * ## Past that: a supervisor-approved extension
 *
 * Any other pass past the cap is the pinned supervisor's to approve, and reaches the owner only when the approach
 * itself carries a big trade-off. The supervisor approves one exact diff (`./passExtension.ts`), and
 * {@link reviewCapDecision} admits it only when the caller found such a row for THAT diff — so a later fix, a diff
 * the supervisor never saw, is refused again. The landing floor's leftover rule (`./ledgerReviewHalf.ts`) still
 * reads {@link REVIEW_PASS_CAP}: an extension or a material rebase permits a pass, it never obliges one.
 *
 * Pure: the caller folds the ledger and answers the ancestry questions, so every rule here is a plain-value test.
 */

import type { LedgerEntry } from "./ledger.js";
import type { ReviewedPatch } from "./patchIdentity.js";
import { type ReviewLane, reviewLaneOfEntry } from "./reviewLane.js";

/**
 * At most this many general review passes on one branch, before any extension. The owner's number, never a
 * session's to raise: only the pinned supervisor admits a pass past it, one exact diff at a time (`./passExtension.ts`).
 */
export const REVIEW_PASS_CAP = 2;

/**
 * At most this many baseline-bump witness passes on one branch: the owner's number again, so a second witness
 * runs only when the diff changed under the first (a fix, a material rebase), and an identical diff is the same
 * pass.
 */
const WITNESS_REVIEW_PASS_CAP = 2;

/** The cap each lane is held to. */
export const LANE_PASS_CAP: Readonly<Record<ReviewLane, number>> = {
  "baseline-bump-witness": WITNESS_REVIEW_PASS_CAP,
  general: REVIEW_PASS_CAP,
};

/** The verdicts that make a reviewed diff a PASS: anything else concluded nothing. */
const PASS_VERDICTS: ReadonlySet<string> = new Set(["CLEAN", "BROKEN"]);

/**
 * Every distinct diff a review in one lane reached a verdict on, oldest first.
 *
 * @param entries the ledger for the branch, newest first — Codex rows and fallback receipts in one list
 * @param lane the lane whose passes are counted; rows in the other lane are not read
 * @returns one sha256 per review pass in that lane, in the order the passes were first taken
 */
export function reviewedDiffs({
  entries,
  lane,
}: {
  entries: readonly LedgerEntry[];
  lane: ReviewLane;
}): readonly string[] {
  const seen: string[] = [];
  for (const entry of entries.toReversed()) {
    const digest = entry.diffSha256;
    if (countsAsPass({ entry, lane }) && digest !== undefined && !seen.includes(digest)) {
      seen.push(digest);
    }
  }
  return seen;
}

/** Whether one row is a pass in a lane: a review that reached a verdict a review can give. */
function countsAsPass({ entry, lane }: { entry: LedgerEntry; lane: ReviewLane }): boolean {
  return entry.mode === "review" && PASS_VERDICTS.has(entry.verdict) && reviewLaneOfEntry({ entry }) === lane;
}

/** What git said when asked whether one commit is an ancestor of another; `unreadable` when it could not answer. */
export type Ancestry = "ancestor" | "not-ancestor" | "unreadable";

/** The seam the decision asks git through: whether `ancestor` is an ancestor of `descendant`. */
export type AncestryQuestion = (pair: { readonly ancestor: string; readonly descendant: string }) => Ancestry;

/** Why a new diff at or past the cap was refused — each a fact the refusal names, never a judgement. */
export type CapRefusal =
  /** More than the cap is already spent: the material-rebase pass, if any, is gone. */
  | "beyond-the-rebase-pass"
  /** Pass two's newest row, or the candidate, carries no reviewed patch, so no rebase can be shown. */
  | "no-patch-evidence"
  /** The candidate's merge base is pass two's: no rebase happened, so this is a fix after pass two. */
  | "base-unchanged"
  /** The edit's identity is a reviewed pass's: an identical patch after a rebase. */
  | "identical-patch"
  /** Pass two's merge base is not an ancestor of the candidate's: the base did not move forward. */
  | "base-not-forward"
  /** The candidate's merge base is an ancestor of pass two's head: a commit the branch already held. */
  | "base-held-by-pass-two"
  /** Pass two's head is an ancestor of the candidate's: history was extended, not rewritten. */
  | "history-extended"
  /** Git could not answer one of the three ancestry questions. */
  | "ancestry-unreadable";

/** The three ancestry facts, in the order they are asked: the pair, the answer the rule needs, and its refusal. */
const ANCESTRY_FACTS: readonly {
  readonly pair: (patches: { readonly candidate: ReviewedPatch; readonly passTwo: ReviewedPatch }) => {
    readonly ancestor: string;
    readonly descendant: string;
  };
  readonly needs: Exclude<Ancestry, "unreadable">;
  readonly refusal: CapRefusal;
}[] = [
  {
    needs: "ancestor",
    pair: ({ candidate, passTwo }) => ({ ancestor: passTwo.baseSha, descendant: candidate.baseSha }),
    refusal: "base-not-forward",
  },
  {
    needs: "not-ancestor",
    pair: ({ candidate, passTwo }) => ({ ancestor: candidate.baseSha, descendant: passTwo.headSha }),
    refusal: "base-held-by-pass-two",
  },
  {
    needs: "not-ancestor",
    pair: ({ candidate, passTwo }) => ({ ancestor: passTwo.headSha, descendant: candidate.headSha }),
    refusal: "history-extended",
  },
];

/** Whether a review over one more diff may run in a lane. */
export type ReviewCapDecision =
  /**
   * The diff is already one of the lane's passes, a slot under the cap is open, the supervisor approved this exact
   * diff past it, or it is the material-rebase pass; `pass` is its 1-based number, `pastCap` says whether it is
   * beyond the cap, and `materialRebase` says the rebase rule is what admitted it.
   */
  | { readonly kind: "allowed"; readonly pass: number; readonly pastCap: boolean; readonly materialRebase: boolean }
  /** The cap is spent on other diffs and nothing admits this one, for the reason named. */
  | { readonly kind: "capped"; readonly reviewed: readonly string[]; readonly refusal: CapRefusal };

/**
 * The newest row of one pass in a lane — the one whose base, head and identity speak for that pass. The fold is
 * newest first, so this is the first match. A newest row with no reviewed patch is returned as is: an older sibling's
 * evidence is never borrowed.
 */
function newestRowOf({
  diffSha256,
  entries,
  lane,
}: {
  diffSha256: string;
  entries: readonly LedgerEntry[];
  lane: ReviewLane;
}): LedgerEntry | undefined {
  return entries.find((entry) => entry.diffSha256 === diffSha256 && countsAsPass({ entry, lane }));
}

/**
 * Decide whether a review of the candidate diff may run in one lane on this branch.
 *
 * @param entries the ledger for the branch, newest first
 * @param candidateDiffSha256 the sha256 of the diff about to be reviewed
 * @param candidatePatch the candidate's merge base, head and edit identity, as captured for review
 * @param lane the lane admission put the review in
 * @param approvedPastCap whether a supervisor-approved extension names this exact diff in this lane on this branch
 *   of this repository (`./passExtension.ts`'s `approvalFor`)
 * @param ancestry asks git one ancestry question — called only when every recorded fact for a material rebase
 *   already holds, and at most three times, stopping at the first answer the rule refuses
 * @returns allowed with the pass number it would be, or capped with the diffs already reviewed in that lane and the
 *   reason
 */
export function reviewCapDecision({
  entries,
  candidateDiffSha256,
  candidatePatch,
  lane,
  approvedPastCap,
  ancestry,
}: {
  entries: readonly LedgerEntry[];
  candidateDiffSha256: string;
  candidatePatch: ReviewedPatch | undefined;
  lane: ReviewLane;
  approvedPastCap: boolean;
  ancestry: AncestryQuestion;
}): ReviewCapDecision {
  const reviewed = reviewedDiffs({ entries, lane });
  const cap = LANE_PASS_CAP[lane];
  const known = reviewed.indexOf(candidateDiffSha256);
  if (known >= 0) {
    return { kind: "allowed", materialRebase: false, pass: known + 1, pastCap: known >= cap };
  }
  if (reviewed.length < cap) {
    return { kind: "allowed", materialRebase: false, pass: reviewed.length + 1, pastCap: false };
  }
  if (approvedPastCap) {
    return { kind: "allowed", materialRebase: false, pass: reviewed.length + 1, pastCap: true };
  }
  if (reviewed.length > cap) {
    return { kind: "capped", refusal: "beyond-the-rebase-pass", reviewed };
  }
  // Every row of every pass, never only each pass's newest: a newer retry with no identity must not hide an older one.
  const reviewedIdentities = entries
    .filter((entry) => countsAsPass({ entry, lane }))
    .map((entry) => entry.reviewedPatch?.patchIdentitySha256);
  const refusal = materialRebaseRefusal({
    ancestry,
    candidatePatch,
    passTwo: newestRowOf({ diffSha256: reviewed[cap - 1]!, entries, lane })?.reviewedPatch,
    reviewedIdentities,
  });
  if (refusal !== undefined) {
    return { kind: "capped", refusal, reviewed };
  }
  return { kind: "allowed", materialRebase: true, pass: cap + 1, pastCap: true };
}

/**
 * The material-rebase rule over pass two's reviewed patch and the candidate's, in the module header's order.
 *
 * @param reviewedIdentities the patch identity of every row of every pass in the lane, where one was recorded — an
 *   edit matching any is identical
 * @returns the refusal that applies, or `undefined` when the rebase was material
 */
function materialRebaseRefusal({
  ancestry,
  candidatePatch,
  passTwo,
  reviewedIdentities,
}: {
  ancestry: AncestryQuestion;
  candidatePatch: ReviewedPatch | undefined;
  passTwo: ReviewedPatch | undefined;
  reviewedIdentities: readonly (string | undefined)[];
}): CapRefusal | undefined {
  if (passTwo === undefined || candidatePatch === undefined) {
    return "no-patch-evidence";
  }
  if (candidatePatch.baseSha === passTwo.baseSha) {
    return "base-unchanged";
  }
  if (reviewedIdentities.includes(candidatePatch.patchIdentitySha256)) {
    return "identical-patch";
  }
  for (const fact of ANCESTRY_FACTS) {
    const answer = ancestry(fact.pair({ candidate: candidatePatch, passTwo }));
    if (answer === "unreadable") {
      return "ancestry-unreadable";
    }
    if (answer !== fact.needs) {
      return fact.refusal;
    }
  }
  return undefined;
}
