/**
 * Which trees a packet repository still has registered, read from the repository's own `.git/worktrees`, so the reap
 * can tell whether a review anywhere on this machine still reads the packet.
 *
 * ## Why the pools directory is not enough
 *
 * A review pass reads a tree registered against the packet repository: a pooled slot under the reviewing process's
 * own temp folder, or a fresh snapshot under a staging directory there when every slot is leased. Neither temp
 * folder is recorded anywhere, so a reap that looks only under its own sees neither one minted by a process with a
 * different temp folder, nor any fresh snapshot at all. The registrations live in the repository itself, so they
 * are what every such tree has in common.
 *
 * A registration whose tree is gone is stale (a pool removed without deregistering, a fresh snapshot whose cleanup
 * failed), and holds nothing. One whose `gitdir` file cannot be read, or reads as no absolute `<tree>/.git` path,
 * may be a tree still being added, so it is unknown, and unknown is read as live: a relative `gitdir`
 * (`worktree.useRelativePaths`) is kept that way too. A plain file there is no registration git writes or reads, so
 * it is skipped. No link is followed.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isNotFoundError } from "#lib/presentFile.js";

/** What a packet repository's registrations came to: every tree still there, or why they could not be read. */
export type RegisteredTrees =
  | { readonly kind: "read"; readonly trees: readonly string[] }
  | { readonly kind: "unreadable"; readonly detail: string };

/** Whether anything is at a path, a link not followed; a failure other than absence throws. */
function anythingAt({ path }: { path: string }): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error: unknown) {
    if (isNotFoundError({ error })) {
      return false;
    }
    throw error;
  }
}

/** The tree one registration names, or why it names none this module can trust. */
function registeredTree({ registration }: { registration: string }): string {
  if (!lstatSync(registration).isDirectory()) {
    throw new Error(`registration ${registration} is not a directory (a link is never followed)`);
  }
  const gitdir = readFileSync(join(registration, "gitdir"), "utf8").trim();
  if (!isAbsolute(gitdir) || !gitdir.endsWith("/.git")) {
    throw new Error(`registration ${registration} names ${JSON.stringify(gitdir)}, not an absolute <tree>/.git path`);
  }
  return dirname(gitdir);
}

/**
 * Every tree a repository still has registered whose directory is there.
 *
 * @param repoRoot the packet repository, whose `.git` is a directory of its own
 * @returns every such tree, as its registration spells it, or unreadable with why when any registration is unknown
 */
export function readRegisteredTrees({ repoRoot }: { repoRoot: string }): RegisteredTrees {
  const worktrees = join(repoRoot, ".git", "worktrees");
  try {
    if (!anythingAt({ path: worktrees })) {
      return { kind: "read", trees: [] };
    }
    if (!lstatSync(worktrees).isDirectory()) {
      return { detail: `${worktrees} is not a directory (a link is never followed)`, kind: "unreadable" };
    }
    const trees = readdirSync(worktrees)
      .toSorted()
      .map((name) => join(worktrees, name))
      // Git writes only a directory per registration there, so a plain file (a `.DS_Store`) registers nothing.
      // `lstat` reads a link as a link, never as the file it names, so a link still reads as unknown below.
      .filter((entry) => !lstatSync(entry).isFile())
      .map((registration) => registeredTree({ registration }))
      .filter((tree) => anythingAt({ path: tree }));
    return { kind: "read", trees };
  } catch (error: unknown) {
    return { detail: errorMessage({ error }), kind: "unreadable" };
  }
}

/**
 * Whether a repository may still be read by a tree registered against it: any such tree there, or any registration
 * that could not be read.
 *
 * @param repoRoot the packet repository, under its own name or its aside name
 * @returns true unless every registration was read and none names a tree still there
 */
export function anyTreeRegistered({ repoRoot }: { repoRoot: string }): boolean {
  const registered = readRegisteredTrees({ repoRoot });
  return registered.kind === "unreadable" || registered.trees.length > 0;
}
