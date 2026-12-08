/**
 * The `archived` class's apply-time proof: everything the scan saw is asked again over the wire, and the HEAD is kept
 * under a local ref, before the tree may go. Nothing is fetched and nothing is pushed.
 *
 * The order is the safety:
 *
 * 1. **Not shallow.** A shallow boundary reads as a root, so an origin-history tree could read as foreign.
 * 2. **Foreign to origin's LIVE trunk**, by the salvage's own history check (`./salvageTrunkHistory.ts`'s
 *    `trunkHistoryHead`), which asks `ls-remote` for origin's HEAD now and binds the url through the same judge the
 *    salvage push runs. Only its `FOREIGN_ROOT` verdict admits the tree; a pass means origin now reaches this history
 *    (so the ordinary rules, and salvage, own it) and every other answer is a read that showed nothing.
 * 3. **The sha that verdict judged is the scanned HEAD.** The verdict names the exact commit it read, so a HEAD that
 *    moved since the scan keeps the tree rather than pinning a commit nobody checked.
 * 4. **The carrying remote is still another repository** (`./pruneArchivedScan.ts`'s `distinctRemote`: configured, and
 *    fetching from a url other than origin's), **and still has a live branch containing it** (`./pruneRemote.ts`'s
 *    `remoteStillCarries`, named for that remote), never a remote-tracking ref this clone remembers.
 * 5. **Pinned** under `refs/slopweaver/pruned-archived/<sha>`, so the remote dropping that branch a moment later loses
 *    nothing. The tree's branch is kept by the removal too; the pin is what a detached tree has instead.
 *
 * The removal then runs the same last reads every class does (`./pruneRecheck.ts`'s `changedSinceScan`), HEAD read
 * last against this pin, and `git worktree remove` without `--force`.
 */
import type { GithubPushEdges } from "../admit/githubPush.js";
import { err, ok, type Result } from "../lib/result.js";
import { type ArchivedWitness, distinctRemote } from "./pruneArchivedScan.js";
import type { PruneVerdict } from "./pruneClassify.js";
import { type GitRunner } from "./pruneGit.js";
import { PRUNE_REMOTE, remoteStillCarries } from "./pruneRemote.js";
import type { HostJudge } from "./salvageDestination.js";
import { trunkHistoryHead } from "./salvageTrunkHistory.js";

/** The namespace an archived tree's HEAD is kept under once its tree is gone. */
export const PINNED_ARCHIVED = "refs/slopweaver/pruned-archived/";

/** The repository is shallow, or could not say whether it is. */
interface ShallowError {
  readonly code: "SHALLOW";
  readonly message: string;
}

/** Origin's live trunk reaches every root this HEAD does, so it is not a pre-cut tree. */
interface OriginHistoryError {
  readonly code: "ORIGIN_HISTORY";
  readonly message: string;
}

/** The history check could not reach a verdict. */
interface HistoryUnjudgedError {
  readonly code: "HISTORY_UNJUDGED";
  readonly message: string;
}

/** The commit the history check judged is not the HEAD the scan read. */
interface HeadMovedError {
  readonly code: "HEAD_MOVED";
  readonly message: string;
}

/** The carrying remote is no longer a configured remote of another url than origin's. */
interface NotDistinctError {
  readonly code: "NOT_DISTINCT";
  readonly message: string;
  readonly remote: string;
}

/** No live branch of the carrying remote contains the HEAD any more. */
interface NotCarriedError {
  readonly code: "NOT_CARRIED";
  readonly message: string;
  readonly remote: string;
}

/** The local ref keeping the HEAD could not be written. */
interface PinFailedError {
  readonly code: "PIN_FAILED";
  readonly message: string;
}

/** Why an `archived` tree is kept at apply time. */
export type ArchivedError =
  | HeadMovedError
  | HistoryUnjudgedError
  | NotCarriedError
  | NotDistinctError
  | OriginHistoryError
  | PinFailedError
  | ShallowError;

/** The one way each {@link ArchivedError} is built, so its message is the decline the apply prints. */
const ArchivedErrors = {
  headMoved: (): HeadMovedError => ({
    code: "HEAD_MOVED",
    message: "its HEAD is not the commit the scan found on the other remote — nothing was removed",
  }),
  historyUnjudged: ({ cause }: { cause: string }): HistoryUnjudgedError => ({
    code: "HISTORY_UNJUDGED",
    message: `whether its history is foreign to ${PRUNE_REMOTE}'s live trunk could not be judged (${cause}) — nothing was removed`,
  }),
  notCarried: ({ remote }: { remote: string }): NotCarriedError => ({
    code: "NOT_CARRIED",
    message: `no live ${remote} branch contains its HEAD any more, or ${remote} could not be asked — nothing was removed`,
    remote,
  }),
  notDistinct: ({ remote }: { remote: string }): NotDistinctError => ({
    code: "NOT_DISTINCT",
    message: `${remote} is no longer a configured remote of another url than ${PRUNE_REMOTE}'s — nothing was removed`,
    remote,
  }),
  originHistory: (): OriginHistoryError => ({
    code: "ORIGIN_HISTORY",
    message: `${PRUNE_REMOTE}'s live trunk now reaches every root its HEAD does, so it is not a pre-cut tree — nothing was removed`,
  }),
  pinFailed: (): PinFailedError => ({
    code: "PIN_FAILED",
    message: "its HEAD could not be kept under a local ref — nothing was removed",
  }),
  shallow: (): ShallowError => ({
    code: "SHALLOW",
    message:
      "the repository is shallow, or could not say, so a cut boundary could read as a foreign root — nothing was removed",
  }),
} as const;

/**
 * Prove an `archived` tree may go, and keep its HEAD under a local ref — or say why it stays.
 *
 * @param deps the git edges the history check reads through, the salvage's own
 * @param git how to run git for the shallow read, the remote ask and the pin
 * @param host the host judge origin's url must pass, the one the salvage push runs
 * @param path the worktree being removed
 * @param repoRoot the repository the pin is written into
 * @param witness the scan's carrier: the remote, its branch and the HEAD it contained
 * @returns the pinned sha, or the typed reason the tree is kept
 */
export function pinArchived({
  deps,
  git,
  host,
  path,
  repoRoot,
  witness,
}: {
  deps: GithubPushEdges;
  git: GitRunner;
  host: HostJudge;
  path: string;
  repoRoot: string;
  witness: ArchivedWitness;
}): Result<{ readonly headSha: string }, ArchivedError> {
  if (git({ args: ["rev-parse", "--is-shallow-repository"], cwd: path }) !== "false") {
    return err(ArchivedErrors.shallow());
  }
  const history = trunkHistoryHead({ deps, host, path, remote: PRUNE_REMOTE });
  if (history.isOk()) {
    return err(ArchivedErrors.originHistory());
  }
  if (history.error.code !== "FOREIGN_ROOT") {
    return err(ArchivedErrors.historyUnjudged({ cause: history.error.message }));
  }
  const headSha = history.error.sha;
  if (headSha !== witness.head) {
    return err(ArchivedErrors.headMoved());
  }
  if (!distinctRemote({ git, remote: witness.remote, repoRoot })) {
    return err(ArchivedErrors.notDistinct({ remote: witness.remote }));
  }
  if (!remoteStillCarries({ git, headSha, remote: witness.remote, repoRoot })) {
    return err(ArchivedErrors.notCarried({ remote: witness.remote }));
  }
  if (git({ args: ["update-ref", `${PINNED_ARCHIVED}${headSha}`, headSha], cwd: repoRoot }) === null) {
    return err(ArchivedErrors.pinFailed());
  }
  return ok({ headSha });
}

/**
 * What `./pruneApply.ts`'s `applyVerdict` runs for an `archived` verdict: {@link pinArchived} over the witness the
 * verdict carries, answered in the shape every other pin answers. The apply calls this itself with the edges its caller
 * wired, so no caller can hand it a bare sha in place of the proof (the r1 Codex review removed a tree on one).
 *
 * @param deps the git edges the history check reads through
 * @param git how to run git for the shallow read, the remote ask and the pin
 * @param host the host judge origin's url must pass
 * @param repoRoot the repository the pin is written into
 * @param verdict the `archived` verdict being applied
 * @returns the pinned sha, or the decline that keeps the tree
 */
export function archivedPinFor({
  deps,
  git,
  host,
  repoRoot,
  verdict,
}: {
  deps: GithubPushEdges;
  git: GitRunner;
  host: HostJudge;
  repoRoot: string;
  verdict: PruneVerdict;
}): { headSha: string } | { declined: string } {
  const witness = verdict.archivedBy;
  if (verdict.cls !== "archived" || witness === undefined) {
    return { declined: "its verdict carries no other remote's branch to ask — kept" };
  }
  const pinned = pinArchived({ deps, git, host, path: verdict.path, repoRoot, witness });
  if (pinned.isErr()) {
    return { declined: pinned.error.message };
  }
  return { headSha: pinned.value.headSha };
}
