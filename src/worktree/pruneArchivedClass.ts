/**
 * The `archived` class: a PRE-CUT tree — its history reaches a root commit origin's trunk does not — that is clean,
 * cold and already carried by a branch of another configured remote, removed with nothing pushed.
 *
 * MEASURED: an apply planned 30 trees `salvaged` and kept all 30, each declined by the salvage's history
 * check ("its history reaches 1 root commit origin's live trunk does not"). That decline is right — a salvage must never
 * put another history on the public repository — but a clean one had its HEAD inside `archive/main` (`git branch -r --contains HEAD`), so its work was already backed up and the
 * salvage loop kept it every hour for nothing. Each such tree was ~0.4 GB unique (`du -shc` over three: 2.4G first,
 * then 401M, 398M).
 *
 * **Membership is every firing hold rule, not the first.** The tree must be held ONLY by "a detached HEAD origin does
 * not carry" and/or "commits origin does not carry" — the two rules that say origin lacks the commits, which another
 * remote's branch answers. Any other rule firing (dirt, a hidden edit, an ignored file no build writes, a stash, a lock,
 * a live reference, warmth, an unreadable fact) keeps the ordinary verdict, so a dirty pre-cut tree is still `salvaged`
 * and still declined, exactly as before.
 *
 * **`--older-than`, never `--nuke-after`.** The week-old waiver is the delay before a removal MAKES a backup by pushing
 * one; here the backup already exists and nothing is pushed, so the 24-hour rule `pushed` and `detached` answer to is
 * the one that applies. The raw age is required on top of the coldness rule, so a closed board row, which disarms that
 * rule, does not shorten it.
 *
 * Scan-time evidence only: the apply asks origin's live trunk and the carrying remote again over the wire before it
 * pins and removes anything (`./pruneArchived.ts`).
 */
import type { PruneVerdict, WorktreeFacts } from "./pruneClassify.js";
import { renderAge } from "./pruneColdness.js";
import type { HoldRuleId } from "./pruneHoldRules.js";

/** The only hold rules another remote's branch can answer: each says origin lacks the tree's commits. */
const ANSWERED_BY_ARCHIVE: ReadonlySet<HoldRuleId> = new Set<HoldRuleId>(["detached-off-origin", "commits-off-origin"]);

/**
 * The `archived` verdict for a tree, or `undefined` when it is not a member and the ordinary rules decide it.
 *
 * @param facts the gathered facts
 * @param firing every hold rule that fires on the tree, in rule order
 * @param nowMs the instant the whole plan is judged against
 * @param olderThanMs how long untouched the tree must be
 * @returns the verdict, its branch KEPT and its witness carried for the apply, or `undefined`
 */
export function archivedDecision({
  facts,
  firing,
  nowMs,
  olderThanMs,
}: {
  facts: WorktreeFacts;
  firing: readonly HoldRuleId[];
  nowMs: number;
  olderThanMs: number;
}):
  Pick<PruneVerdict, "activityFloorMs" | "archivedBy" | "cls" | "deleteBranch" | "reason" | "scannedHead"> | undefined {
  const witness = facts.archivedBy;
  const lastActivityMs = facts.lastActivityMs;
  if (facts.foreignHistory !== true || witness === undefined || witness === null || lastActivityMs === null) {
    return undefined;
  }
  const ageMs = nowMs - lastActivityMs;
  if (ageMs < olderThanMs || firing.length === 0 || !firing.every((id) => ANSWERED_BY_ARCHIVE.has(id))) {
    return undefined;
  }
  const carrier = `${witness.remote}/${witness.branch.replace(/^refs\/heads\//u, "")}`;
  return {
    activityFloorMs: olderThanMs,
    archivedBy: witness,
    cls: "archived",
    deleteBranch: false,
    reason:
      `a pre-cut history origin's trunk does not reach, clean, untouched ${renderAge({ ms: ageMs })}, and ` +
      `${carrier} contains its HEAD ${witness.head.slice(0, 8)} — the apply asks both remotes again, pins the HEAD ` +
      "and removes the tree with nothing pushed, the branch kept",
    scannedHead: witness.head,
  };
}
