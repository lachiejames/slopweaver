/**
 * Which bare-shell tab is a ledger row's seat, and why one is handed to the supervisor rather than typed into — the
 * pure half of the cold reading (`./resumeCold.ts`). Nothing here reads cmux: each answer is a function of the tabs
 * listed, the open rows and one tab's cold-seat verdict, so every reason is a unit test.
 */
import { dirname } from "node:path";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { sameWorktree } from "../../../sessions/closeDone.js";
import type { ColdSeatVerdict, NotColdReason } from "../../../sessions/coldSeat.js";
import type { SessionItem } from "../../../sessions/session.js";

/** Why a cold tab paired on its `workspace:N` alone is not typed into. */
const REF_ONLY_PAIRING = "its ledger row names no worktree, so it paired on a ref cmux reissues on reopen";

/** Why a cold tab sharing its worktree with another tab is not typed into. */
const SHARED_WORKTREE = "another tab is open in the same worktree, so which one is this row's seat would be a guess";

/** Why a cold tab in an open row's worktree that no open row paired to is not typed into. */
const UNCLAIMED_TAB =
  "it is in an open ledger row's worktree but no open row paired to it, so which seat it is is unknown";

/** Why an unclaimed bare shell whose saved session already runs in another tab is named rather than passed over. */
const UNCLAIMED_LIVE_ELSEWHERE =
  "no open row paired to it and its saved session is already live in another tab, so it may be a stale duplicate";

/** Why an unclaimed bare shell nothing saved a session for is named: it may be a seat cmux kept no session for. */
const UNCLAIMED_NO_SESSION =
  "a bare shell in an open ledger row's worktree with no saved session and no open row paired to it, so nothing resumes it";

/** Why a tab with nothing running in it is named: its shell had not started, or had exited, when it was read. */
const NO_PROCESS =
  "nothing was running in it when read — its shell had not started or had exited — so nothing was typed";

/** Why a tab whose one childless process is no shell this pass knows, holding a saved session, is named. */
const UNRECOGNISED_PROMPT =
  "one childless process it does not know as a shell holds a saved session, so nothing was typed into it";

/** Why the tab this pass runs in, when it is a worker's seat, is named rather than resumed. */
export const OWN_TAB = "this pass runs in it, so it cannot be resumed from here — resume it once the pass has ended";

/** The line a paired tab that is not cold, and not for the supervisor, prints instead of passing silently. */
export const NOT_COLD_LINES: Readonly<Record<string, string>> = {
  "not-a-bare-shell":
    "not resumed — something other than one shell at its prompt is running in it; once the tab shows a prompt, run `slopweaver fleet resume` again or `slopweaver cmux reseat <ws>` from a different cmux workspace (another entry in the sidebar)",
  "split-surfaces":
    "not resumed — the workspace holds more than one tab (surface), and a typed line would reach only the selected one; close the extra tabs until one is left, then run `slopweaver fleet resume` again or `slopweaver cmux reseat <ws>` from a different cmux workspace (another entry in the sidebar)",
};

/**
 * The tab this pass runs in, when it is one of a worker's candidate tabs: typing into it would land in this pass, and
 * passing over it in silence would leave a seat with no outcome. It is named only when cmux saved a
 * session for it, so the fresh tab the desktop opens in the main checkout is not named on every pass.
 *
 * @param ownWorkspaceId the workspace this pass runs in, when it runs in cmux
 * @param tabs every tab paired to an open row or in an open row's worktree
 * @returns that tab, or `undefined`
 */
export function ownSeatTab({
  ownWorkspaceId,
  tabs,
}: {
  ownWorkspaceId: string | undefined;
  tabs: readonly CmuxWorkspaceSummary[];
}): CmuxWorkspaceSummary | undefined {
  return tabs.find((tab) => tab.workspaceId === ownWorkspaceId);
}

/**
 * Why a paired tab that is not cold goes to the supervisor: a bare shell nothing saved a session for, or one whose
 * saved session already runs in another tab — either way a bare shell where the row's seat should be —
 * or a lone process no shell this pass knows holding a saved session. A tab running a live session or
 * some other program is not handed over.
 *
 * @param why the cold-seat judge's reason
 * @returns the reason to name it to the supervisor, or `undefined` to pass it over
 */
export function pairedNotColdReason({ why }: { why: NotColdReason }): string | undefined {
  if (why === "no-saved-session") {
    return "no saved session";
  }
  if (why === "live-elsewhere") {
    return "its saved session is already live in another tab, so this bare shell may be a stale duplicate";
  }
  if (why === "unrecognised-prompt") {
    return UNRECOGNISED_PROMPT;
  }
  if (why === "no-process") {
    return NO_PROCESS;
  }
  return undefined;
}

/**
 * The tabs no open row claimed that sit in ANY open row's worktree. cmux renumbers every tab on reopen, and a dispatch
 * row (no slug) pairs on its recorded ref alone, so its reopened tab pairs to nothing; and a second tab
 * in a worktree whose row paired to the first is never judged by pairing at all. Either would pass
 * silently. A tab counts as in a worktree when ANY ancestor of its directory, itself included, is the row's directory
 * as spelled or keys to the row's key, or when its own key sits under the row's: so a subdirectory, one
 * reached through a symlinked root, one under an interior link that resolves elsewhere, both at once
 *, and one reached through a link from outside all count. Which seat such a tab is cannot be said, so it is
 * never typed into.
 *
 * @param open the open ledger rows
 * @param paired each open row's paired tab
 * @param workspaces every workspace cmux lists
 * @param keyOf a directory's comparable key — its real path with the worktrees alias folded (`directoryKey`)
 * @returns each such tab once, in cmux's order
 */
export function unclaimedWorktreeTabs({
  open,
  paired,
  workspaces,
  keyOf,
}: {
  open: readonly SessionItem[];
  paired: ReadonlyMap<SessionItem, CmuxWorkspaceSummary>;
  workspaces: readonly CmuxWorkspaceSummary[];
  keyOf: (options: { readonly path: string }) => string;
}): readonly CmuxWorkspaceSummary[] {
  const claimed = new Set([...paired.values()].map((workspace) => workspace.workspaceId));
  const openDirs = open.flatMap((row) => (row.cwd === undefined ? [] : [row.cwd]));
  const dirs = new Set(openDirs.map((dir) => trimSlash({ path: dir })));
  const keys = new Set(openDirs.map((dir) => trimSlash({ path: keyOf({ path: dir }) })));
  return workspaces.filter((workspace) => {
    if (claimed.has(workspace.workspaceId)) {
      return false;
    }
    const tabDir = workspace.currentDirectory;
    const tabKey = trimSlash({ path: keyOf({ path: tabDir }) });
    return (
      openDirs.some((dir) => sameWorktree({ a: dir, b: tabDir })) ||
      ancestorsOf({ path: tabDir }).some(
        (ancestor) => dirs.has(ancestor) || keys.has(trimSlash({ path: keyOf({ path: ancestor }) })),
      ) ||
      [...keys].some((key) => tabKey.startsWith(`${key}/`))
    );
  });
}

/** `path` without a trailing slash, the root kept as `/`. */
function trimSlash({ path }: { path: string }): string {
  const trimmed = path.replace(/\/+$/u, "");
  return trimmed === "" ? "/" : trimmed;
}

/** `path` and every directory above it, nearest first, as spelled. */
function ancestorsOf({ path }: { path: string }): readonly string[] {
  const ancestors = [trimSlash({ path })];
  for (let parent = dirname(ancestors[0]!); parent !== ancestors.at(-1); parent = dirname(parent)) {
    ancestors.push(parent);
  }
  return ancestors;
}

/**
 * Why an unclaimed tab in an open row's worktree goes to the supervisor: any bare shell — resumable, transcript gone,
 * already live in another tab, or holding no saved session at all — is named, never typed into, and so
 * is a lone process no shell this pass knows holding a saved session. A tab running something is not a
 * seat this pass can say anything about.
 *
 * @param verdict the tab's cold-seat verdict
 * @returns the reason to name it to the supervisor, or `undefined` to pass it over
 */
export function unclaimedTabReason({ verdict }: { verdict: ColdSeatVerdict }): string | undefined {
  if (verdict.kind !== "not-cold") {
    return UNCLAIMED_TAB;
  }
  if (verdict.why === "live-elsewhere") {
    return UNCLAIMED_LIVE_ELSEWHERE;
  }
  if (verdict.why === "unrecognised-prompt") {
    return UNRECOGNISED_PROMPT;
  }
  if (verdict.why === "no-saved-session") {
    return UNCLAIMED_NO_SESSION;
  }
  if (verdict.why === "no-process") {
    return NO_PROCESS;
  }
  return undefined;
}

/**
 * Why a cold tab's pairing to its ledger row is a guess rather than a fact: a row naming no worktree paired on a ref
 * cmux reissues on reopen, and a worktree two tabs share cannot say which one is the row's seat.
 *
 * @param rowCwd the worktree the open ledger row names, absent when it names only a ref
 * @param workspaces every workspace cmux lists
 * @returns the reason to hand the seat to the supervisor, or `undefined` when the pairing is the row's own tab
 */
export function pairingGuess({
  rowCwd,
  workspaces,
}: {
  rowCwd: string | undefined;
  workspaces: readonly CmuxWorkspaceSummary[];
}): string | undefined {
  if (rowCwd === undefined) {
    return REF_ONLY_PAIRING;
  }
  if (workspaces.filter((other) => sameWorktree({ a: rowCwd, b: other.currentDirectory })).length > 1) {
    return SHARED_WORKTREE;
  }
  return undefined;
}
