/**
 * The scan's two facts behind the `archived` class: whether a tree's history is FOREIGN to origin's trunk, and which
 * branch of another configured remote already carries its HEAD.
 *
 * **The order is the firewall.** The root-set test runs first, and another remote's refs are read only once it has
 * answered `true`. So a tree of origin's own history never has a second remote consulted at all, and every "is this
 * pushed" read stays origin's alone (`./pruneRemote.ts`'s `PRUNE_REMOTE`). This checkout keeps its pre-cut history on
 * an `archive` remote whose roots origin's trunk does not reach (`git merge-base origin/main archive/main` exits 1):
 * a tree on that history is what this class exists for, and nothing else qualifies.
 *
 * **A shallow repository answers nothing.** A shallow boundary reads as a root, so an origin-history tree would read as
 * foreign. The salvage's history check can live with that because a false foreign only costs it a decline; here it
 * would admit a removal, so a repository that is shallow, or cannot say whether it is, gets no archive facts.
 *
 * Read-only: no fetch, no push, no write. Replace refs and the commit-graph file are off for every root read, and
 * `./pruneGit.ts`'s runner already points `GIT_GRAFT_FILE` at nothing.
 */
import type { WorktreeFacts } from "./pruneClassify.js";
import type { GitRunner } from "./pruneGit.js";
import { branchesByRemote, PRUNE_REMOTE } from "./pruneRemote.js";

/** A branch of a configured remote other than origin that contains a tree's HEAD, and that HEAD. */
export interface ArchivedWitness {
  /** The tree's HEAD when the scan read it — the commit the apply must find again, and the one it pins. */
  readonly head: string;
  /** The configured remote whose branch carries it, never {@link PRUNE_REMOTE}. */
  readonly remote: string;
  /** That remote's branch, as the remote names it (`refs/heads/<branch>`). */
  readonly branch: string;
}

/** What the scan established, each `null` when it could not be established safely. */
export interface ArchivedFacts {
  /** Whether HEAD reaches a root commit origin's trunk does not; `null` when unreadable or shallow. */
  readonly foreignHistory: boolean | null;
  /** The carrying branch, asked only once {@link foreignHistory} is `true`; `null` otherwise or when none carries it. */
  readonly archivedBy: ArchivedWitness | null;
}

/** Neither fact established — what every failure path answers. */
const UNKNOWN: ArchivedFacts = { archivedBy: null, foreignHistory: null };

/** Every root read: replace refs and the commit-graph off, either of which could invent or hide a parent. */
const ANCESTRY: readonly string[] = ["--no-replace-objects", "-c", "core.commitGraph=false"];

/**
 * The root commits a revision reaches, or `null` when git could not list them or listed none.
 *
 * @param git how to run git
 * @param path where to ask
 * @param rev the revision whose roots are listed
 * @returns the root shas, never empty
 */
function rootsOf({ git, path, rev }: { git: GitRunner; path: string; rev: string }): ReadonlySet<string> | null {
  const listing = git({ args: [...ANCESTRY, "rev-list", "--max-parents=0", rev, "--"], cwd: path });
  if (listing === null) {
    return null;
  }
  const roots = listing
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(line));
  if (roots.length === 0) {
    return null;
  }
  return new Set(roots);
}

/**
 * Whether `remote` is a configured remote that fetches from a different url than origin — another repository, never an
 * alias of origin's own. A second name for origin's url (this checkout's `public`) can hold origin's history fetched
 * newer than origin's tracking refs, so a stale `refs/remotes/origin/HEAD` would call an origin commit foreign and the
 * alias would carry it; the r1 Codex review built exactly that. Read at the scan and again at the apply.
 *
 * @param git how to run git
 * @param remote the remote to judge
 * @param repoRoot the repository whose config is read
 * @returns true only for a configured remote, not origin, whose fetch url both reads and differs from origin's
 */
export function distinctRemote({
  git,
  remote,
  repoRoot,
}: {
  git: GitRunner;
  remote: string;
  repoRoot: string;
}): boolean {
  const configured = git({ args: ["remote"], cwd: repoRoot });
  if (
    remote === PRUNE_REMOTE ||
    configured === null ||
    !configured.split("\n").some((name) => name.trim() === remote)
  ) {
    return false;
  }
  const url = git({ args: ["remote", "get-url", remote], cwd: repoRoot });
  const originUrl = git({ args: ["remote", "get-url", PRUNE_REMOTE], cwd: repoRoot });
  return url !== null && url !== "" && originUrl !== null && url !== originUrl;
}

/**
 * The first branch, in name order, that a remote of another url than origin carries `head` on.
 *
 * @param git how to run git
 * @param head the commit to find
 * @param repoRoot the repository whose remote-tracking refs are read
 * @returns the witness, or `null` when none carries it or git could not be asked
 */
function carrierOf({
  git,
  head,
  repoRoot,
}: {
  git: GitRunner;
  head: string;
  repoRoot: string;
}): ArchivedWitness | null {
  const remotes = git({ args: ["remote"], cwd: repoRoot });
  const refs = git({
    args: ["for-each-ref", "--contains", head, "--format=%(refname)", "refs/remotes/"],
    cwd: repoRoot,
  });
  if (remotes === null || refs === null) {
    return null;
  }
  const byRemote = branchesByRemote({ refs, remotes });
  const candidates = [...byRemote.entries()]
    .filter(([remote]) => distinctRemote({ git, remote, repoRoot }))
    .flatMap(([remote, branches]) => branches.map((branch) => ({ branch, head, remote })))
    .toSorted((left, right) => `${left.remote}\0${left.branch}`.localeCompare(`${right.remote}\0${right.branch}`));
  const [first] = candidates;
  if (first === undefined) {
    return null;
  }
  return first;
}

/**
 * Read a tree's archive facts: the root-set test against origin's trunk, then — only when it answers foreign — the
 * branch of another configured remote carrying HEAD.
 *
 * @param git how to run git
 * @param path the worktree whose HEAD is judged
 * @param repoRoot the repository whose remote-tracking refs are read
 * @param trunk origin's trunk ref, fully qualified (`./pruneScan.ts`'s `trunkRefOf`)
 * @returns both facts, each `null` when it could not be established
 */
export function scanArchivedFacts({
  git,
  path,
  repoRoot,
  trunk,
}: {
  git: GitRunner;
  path: string;
  repoRoot: string;
  trunk: string;
}): ArchivedFacts {
  if (git({ args: ["rev-parse", "--is-shallow-repository"], cwd: path }) !== "false") {
    return UNKNOWN;
  }
  const head = git({ args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], cwd: path });
  if (head === null || head === "") {
    return UNKNOWN;
  }
  const trunkRoots = rootsOf({ git, path, rev: trunk });
  const headRoots = rootsOf({ git, path, rev: head });
  if (trunkRoots === null || headRoots === null) {
    return UNKNOWN;
  }
  if ([...headRoots].every((root) => trunkRoots.has(root))) {
    // The firewall: an origin-history tree never has another remote's refs read.
    return { archivedBy: null, foreignHistory: false };
  }
  return { archivedBy: carrierOf({ git, head, repoRoot }), foreignHistory: true };
}

/**
 * The archive facts for a scanned tree, asked only of the one shape `archived` can take: clean, and origin not wholly
 * carrying it — a detached HEAD no origin ref contains, or a branch with commits origin lacks. Every other tree gets
 * nothing, so the scan pays the root walk only where it can matter and the classifier sees no facts to act on.
 *
 * @param facts what the scan already read of the tree
 * @param git how to run git
 * @param repoRoot the repository whose remote-tracking refs are read
 * @param trunk origin's trunk ref, fully qualified
 * @returns both facts, or neither when the tree is not that shape
 */
export function archivedFactsOf({
  facts,
  git,
  repoRoot,
  trunk,
}: {
  facts: Pick<WorktreeFacts, "branch" | "dirtyCount" | "headOnRemoteRef" | "path" | "unbackedCommits">;
  git: GitRunner;
  repoRoot: string;
  trunk: string;
}): Partial<ArchivedFacts> {
  const detachedOffOrigin = facts.branch === null && facts.headOnRemoteRef === null;
  const commitsOffOrigin = facts.branch !== null && facts.unbackedCommits !== null && facts.unbackedCommits > 0;
  if (facts.dirtyCount !== 0 || !(detachedOffOrigin || commitsOffOrigin)) {
    return {};
  }
  return scanArchivedFacts({ git, path: facts.path, repoRoot, trunk });
}
