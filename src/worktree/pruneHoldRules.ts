/**
 * The ordered hold rules `./pruneClassify.ts` judges every worktree by — the safety contract, as data — and the two
 * ways the classifier reads them: the first reason with the week-old waiver applied, and every rule that fires.
 *
 * Split out of `./pruneClassify.ts` along this seam when the `archived` class needed the whole firing set rather than
 * the first reason, and that file passed its size cap. `docs/worktree-prune/classes.md` numbers the rules in this order.
 */
import type { WorktreeFacts } from "./pruneClassify.js";
import { coldnessHold } from "./pruneColdness.js";
import { headOnOwnRemote, recreatableDetached } from "./pruneWitness.js";

/**
 * One hold rule.
 *
 * ORDER IS THE CONTRACT. A hold wins over every safe class, and the FIRST match is the reason a reader sees,
 * so the list runs most-alarming first: a worktree that is both dirty and held by a live session reports the
 * session, because that is the one a human acts on.
 *
 * Every `null` fact holds rather than passes. The scan failing to read a working tree is not evidence the
 * working tree is clean, and treating "unknown" as "safe" is the one way this verb could destroy work.
 */
interface HoldRule {
  /**
   * The rule's stable name. The `archived` class asks WHICH rules fire (`./pruneArchivedClass.ts`), and a rule's
   * prose is for a reader and changes, so membership never keys on it.
   */
  readonly id: HoldRuleId;
  /**
   * Whether the week-old waiver may release this hold.
   *
   * TRUE only for a hold whose whole content is "this tree carries work that exists nowhere else" — which is
   * precisely the set the waiver is about, and precisely the set the capture in `./pruneApply` can make
   * false by pushing that work to a remote branch. FALSE everywhere else, and the four `null` rules are the
   * reason the flag is per-rule rather than a single age test wrapped around the loop: a fact that could not
   * be READ has not been shown to be over a week old either, so the waiver must not reach it.
   */
  readonly waivable: boolean;
  /** The reason this rule gives when it fires, or `undefined` when it does not apply. */
  readonly reason: (input: { facts: WorktreeFacts; nowMs: number; olderThanMs: number }) => string | undefined;
}

/** Every hold rule's stable name, in {@link HOLD_RULES} order. */
export type HoldRuleId =
  | "main-checkout"
  | "live-reference"
  | "tree-unreadable"
  | "hidden-unreadable"
  | "ignored-unreadable"
  | "stashes-unreadable"
  | "ignored-work"
  | "stash"
  | "hidden-edits"
  | "uncommitted"
  | "deletions-off-trunk"
  | "detached-off-origin"
  | "unbacked-unreadable"
  | "commits-off-origin"
  | "activity-unreadable"
  | "warm"
  | "merge-unknown"
  | "locked";

const HOLD_RULES: readonly HoldRule[] = [
  {
    id: "main-checkout",
    reason: ({ facts }) => (facts.isMainCheckout ? "the repository's own main checkout" : undefined),
    waivable: false,
  },
  {
    id: "live-reference",
    reason: ({ facts }) => (facts.liveRefs.length > 0 ? `referenced by ${facts.liveRefs.join(", ")}` : undefined),
    waivable: false,
  },
  {
    id: "tree-unreadable",
    reason: ({ facts }) =>
      facts.dirtyCount === null && !facts.missing ? "its working tree could not be read" : undefined,
    waivable: false,
  },
  // Not knowing WHETHER a tree is dirty is the same fact as not being able to read it, so it holds the same
  // way and never waives.
  {
    id: "hidden-unreadable",
    reason: ({ facts }) =>
      facts.hiddenFromStatus === null && !facts.missing
        ? "which files it hides from status could not be read"
        : undefined,
    waivable: false,
  },
  {
    id: "ignored-unreadable",
    reason: ({ facts }) =>
      facts.ignoredWork === null && !facts.missing ? "its ignored files could not be listed" : undefined,
    waivable: false,
  },
  {
    id: "stashes-unreadable",
    reason: ({ facts }) => (facts.stashes === null && !facts.missing ? "its stashes could not be listed" : undefined),
    waivable: false,
  },
  // Neither of the next two is waivable: the salvage commits with `add -A`, which stages no ignored file, and
  // pushes a branch, which carries no stash. So no age makes either of them committed somewhere.
  {
    id: "ignored-work",
    reason: ({ facts }) =>
      facts.ignoredWork !== null && facts.ignoredWork.length > 0
        ? `${String(facts.ignoredWork.length)} ignored file(s) no build writes again, such as ${facts.ignoredWork[0]!}`
        : undefined,
    waivable: false,
  },
  {
    id: "stash",
    reason: ({ facts }) =>
      facts.stashes !== null && facts.stashes > 0 ? `${String(facts.stashes)} stash(es) made from it` : undefined,
    waivable: false,
  },
  // A hidden file's edits are reported by no porcelain, so a tree carrying one has a `dirtyCount` that means
  // nothing. WAIVABLE, and that is safe rather than convenient: the waiver leads only into `salvaged`, whose
  // capture CLEARS every one of these bits before it measures anything and DECLINES the whole removal if a
  // bit will not clear. Holding it unwaivably instead would keep a week-old tree forever over an index
  // optimisation. Reproduced as a real deletion of real bytes before this rule existed.
  {
    id: "hidden-edits",
    reason: ({ facts }) =>
      facts.hiddenFromStatus !== null && facts.hiddenFromStatus > 0
        ? `${String(facts.hiddenFromStatus)} file(s) hidden from status by --assume-unchanged or --skip-worktree carry edits status does not report`
        : undefined,
    waivable: true,
  },
  {
    id: "uncommitted",
    reason: ({ facts }) =>
      facts.dirtyCount !== null && facts.dirtyCount > 0 && !facts.deletionsOnly
        ? `${String(facts.dirtyCount)} uncommitted change(s)`
        : undefined,
    waivable: true,
  },
  // An all-deletions tree is only excused when everything else clears it too. If any later rule holds it, it
  // is held with the ordinary wording plus what it looks like, never quietly finished. Its work is either in
  // the trunk or on its own pushed branch (owner): every deleted byte is in HEAD, and HEAD is on a
  // remote, so the removal loses only the intent to delete. Before that word such a tree waited a week and then
  // salvaged — pushing a `salvage/*` branch whose only content was deletions.
  {
    id: "deletions-off-trunk",
    reason: ({ facts }) =>
      facts.dirtyCount !== null && facts.dirtyCount > 0 && facts.mergedIntoTrunk !== true && !headOnOwnRemote({ facts })
        ? `${String(facts.dirtyCount)} deleted file(s), and its work is neither in the trunk nor on its own remote branch — investigate before removing`
        : undefined,
    waivable: true,
  },
  // A detached HEAD is held unless a remote still carries its commit, in which case the tree is
  // recreatable with `git worktree add --detach <sha>` and the `detached` class takes it. The witness
  // being absent — no containing ref, or git could not be asked at all — lands here exactly as before,
  // and past a week the capture MAKES the missing witness by pushing a branch at that sha.
  {
    id: "detached-off-origin",
    reason: ({ facts }) =>
      facts.branch === null && !facts.missing && !recreatableDetached({ facts })
        ? "a detached HEAD origin does not carry, so nothing could recreate this tree"
        : undefined,
    waivable: true,
  },
  // Both of the next two rules are statements about a BRANCH — what a remote carries of it, and whether the
  // trunk has absorbed it — so neither can be asked of a detached tree, which has none. They excluded
  // `recreatableDetached` for exactly that reason while the rule above held every OTHER detached tree
  // outright and made the question moot. The week-old waiver ends that: a detached tree past the week is
  // waived by the rule above and reaches these, where a `null` it could never have answered would hold it
  // forever. The exclusion is therefore widened to what it always meant — a tree with no branch.
  {
    id: "unbacked-unreadable",
    reason: ({ facts }) =>
      facts.branch !== null && facts.unbackedCommits === null && !facts.missing && facts.dirtyCount === 0
        ? "its commits could not be checked against the remotes"
        : undefined,
    waivable: false,
  },
  // WAIVABLE: past the week the salvage pushes these commits to a fresh remote branch and confirms them there
  // before the tree goes. An absorbed branch never reaches this, because the scan counts it as 0 unbacked.
  {
    id: "commits-off-origin",
    reason: ({ facts }) =>
      facts.branch !== null && !facts.missing && facts.unbackedCommits !== null && facts.unbackedCommits > 0
        ? `${String(facts.unbackedCommits)} commit(s) origin does not carry`
        : undefined,
    waivable: true,
  },
  {
    id: "activity-unreadable",
    reason: ({ facts }) =>
      facts.lastActivityMs === null && !facts.missing ? "no activity timestamp could be read" : undefined,
    waivable: false,
  },
  // The coldness rule, and the ONLY rule a closed board row, a pushed branch or an open pull request touches.
  // A run the board reports finished is done being worked on whatever last touched its directory — which is
  // routinely this machine's own indexing or a sibling session's `du`, neither of which is somebody working
  // there. A clean tree on its own pushed branch is resumable from that branch whatever its run's state
  // (owner), so it, like a branch the trunk carries, is cold after a two-hour floor rather than the day — a
  // floor, not nothing, because a seat working there from another cwd is invisible two rules up. An open pull
  // request holds a warm tree for the whole `--older-than` over all of these: {@link coldnessHold}.
  { id: "warm", reason: coldnessHold, waivable: false },
  {
    id: "merge-unknown",
    reason: ({ facts }) =>
      facts.branch !== null && facts.mergedIntoTrunk === null && !facts.missing
        ? "its merge state against the trunk could not be determined"
        : undefined,
    waivable: false,
  },
  // LAST, so every rule number cited elsewhere stays put; unwaivable, so the week-old waiver releasing every rule
  // above still ends here. `git worktree remove` refuses a locked tree without `-f -f` too, but only AFTER the apply
  // has renamed its `node_modules` aside (`./reclaimTrash.ts`), so git's refusal is a backstop and this is the rule.
  {
    id: "locked",
    reason: ({ facts }) => (facts.locked ? "locked by `git worktree lock`" : undefined),
    waivable: false,
  },
];

/**
 * Every hold rule that fires on a tree, waivable or not and past the first — the whole set, which the `archived`
 * class reads, rather than the first reason a reader sees.
 *
 * @param facts the gathered facts
 * @param nowMs the instant the whole plan is judged against
 * @param olderThanMs how cold a worktree must be before it is eligible
 * @returns each firing rule's id, in rule order
 */
export function firingRules({
  facts,
  nowMs,
  olderThanMs,
}: {
  facts: WorktreeFacts;
  nowMs: number;
  olderThanMs: number;
}): readonly HoldRuleId[] {
  return HOLD_RULES.filter((rule) => rule.reason({ facts, nowMs, olderThanMs }) !== undefined).map((rule) => rule.id);
}

/** What the ordered hold rules said about one worktree. */
export interface HoldOutcome {
  /** The decisive hold reason, or `undefined` when nothing holds this worktree. */
  readonly held: string | undefined;
  /**
   * The reasons the week-old waiver released, in rule order, empty for every ordinary tree.
   *
   * NON-EMPTY IS THE WHOLE SAFETY OF THE `salvaged` CLASS. A tree only reaches an ordinary class when
   * this is empty; anything the waiver touched is `salvaged` instead, whose application pushes the work to
   * a remote before it removes anything. Collapsing this to a boolean, or dropping it and letting a waived
   * tree fall through to the classifier's branch decision, is the exact bug that would delete uncommitted work.
   */
  readonly waived: readonly string[];
}

/**
 * Run the ordered hold rules, applying the week-old waiver to the ones it reaches.
 *
 * @param facts the gathered facts
 * @param nowMs the clock the caller read once, so a whole plan is judged against one instant
 * @param olderThanMs how cold a worktree must be before it is eligible
 * @param nukeAfterMs how old a worktree must be before a waivable hold is released by a capture
 * @returns the decisive hold, and every reason the waiver released
 */
export function holdReason({
  facts,
  nowMs,
  nukeAfterMs,
  olderThanMs,
}: {
  facts: WorktreeFacts;
  nowMs: number;
  nukeAfterMs: number;
  olderThanMs: number;
}): HoldOutcome {
  const input = { facts, nowMs, olderThanMs };
  const lastActivityMs = facts.lastActivityMs;
  const pastTheWaiver = lastActivityMs !== null && nowMs - lastActivityMs >= nukeAfterMs;
  const waived: string[] = [];
  for (const rule of HOLD_RULES) {
    const reason = rule.reason(input);
    if (reason === undefined) {
      continue;
    }
    if (rule.waivable && pastTheWaiver) {
      waived.push(reason);
      continue;
    }
    return { held: reason, waived };
  }
  return { held: undefined, waived };
}
