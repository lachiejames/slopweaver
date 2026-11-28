/**
 * The material-rebase half of the review cap's shell (`./reviewCapGate.ts`): the reviewed patch a diff about to be
 * reviewed carries, git's one ancestry answer, and each fact that kept the rule from admitting a diff, in words.
 * The rule itself, and its residue, is `../../../codex/reviewPassCap.ts`.
 */

import type { ReviewDiff } from "../../../codex/gitDiff.js";
import { patchIdentitySha256, type ReviewedPatch, reviewedPatchOf } from "../../../codex/patchIdentity.js";
import type { AncestryQuestion, CapRefusal } from "../../../codex/reviewPassCap.js";
import { gitAncestry } from "../../../devLint/gitAtCommit.js";

/**
 * The reviewed patch of the diff about to be reviewed, its identity computed from the very bytes the review reads.
 *
 * @param diff the frozen diff: its merge base, head and text
 * @returns its base, head and edit identity, or `undefined` when a sha is not a full object id
 */
export function candidatePatchOf({
  diff,
}: {
  diff: Pick<ReviewDiff, "baseSha" | "headSha" | "text">;
}): ReviewedPatch | undefined {
  return reviewedPatchOf({
    baseSha: diff.baseSha,
    headSha: diff.headSha,
    patchIdentity: patchIdentitySha256({ diffText: diff.text }),
  });
}

/**
 * The ancestry seam the cap decision asks, bound to one checkout: git's answer on whether one commit is an ancestor
 * of another — the facts the material-rebase rule cannot read off a record.
 *
 * @param repoRoot the checkout every commit is read in
 * @returns `ancestor` or `not-ancestor` as git answers, `unreadable` when it could not
 */
export function ancestryIn({ repoRoot }: { repoRoot: string }): AncestryQuestion {
  return ({ ancestor, descendant }) => {
    const answer = gitAncestry({ ancestor, descendant, root: repoRoot });
    if (answer === "yes") {
      return "ancestor";
    }
    return answer === "no" ? "not-ancestor" : "unreadable";
  };
}

/** The clause ending the admitted line of the one pass past the cap a material rebase earns. */
export const MATERIAL_REBASE_ADMISSION =
  ", a material rebase: since pass two the base moved forward, history was rewritten and the edit itself changed — " +
  "the one pass past the cap this rule admits";

/** Which fact kept the material-rebase rule from admitting a diff, in words. */
export const REBASE_REFUSAL: Readonly<Record<CapRefusal, string>> = {
  "ancestry-unreadable":
    "git could not answer whether this diff's base and head descend from pass two's, so no rebase is shown",
  "base-held-by-pass-two":
    "this merge base is already inside pass two's head, so it is a commit the branch held, not new base it was " +
    "rebased onto",
  "base-not-forward":
    "pass two's merge base is not an ancestor of this one, so the base did not move forward — a different base ref " +
    "is not a rebase",
  "base-unchanged": "this diff's merge base is pass two's, so no rebase happened — this is a fix after pass two",
  "beyond-the-rebase-pass": "that rule admits one pass past the cap, and this branch is already past it",
  "history-extended":
    "pass two's head is still an ancestor of this head, so the branch was extended (the base merged in), not rebased",
  "identical-patch":
    "the base moved, but with its movement removed the edit is one already reviewed — an identical patch after a " +
    "rebase earns no extra review",
  "no-patch-evidence":
    "pass two's newest row, or this diff, records no usable base, head and patch identity, so no material change " +
    "can be shown (a row written before the identity existed proves nothing)",
};
