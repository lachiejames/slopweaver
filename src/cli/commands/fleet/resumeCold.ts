/**
 * The cold half of a recovery pass's worker reading: which reopened bare shells `./resumeRun.ts` resumes on their saved
 * session, which it refuses, and which it hands to the standing supervisor to find out — with the one line naming
 * every one of those.
 *
 * A tab that is a bare shell, paired to an OPEN ledger row BY ITS WORKTREE, with a saved session cmux kept for it, is
 * recovered beside the walled ones (`../../../sessions/coldSeat.ts`). One whose transcript is gone is refused
 * `NO_RESUMABLE_SESSION`. One with no saved session at all, one whose saved session is live in another tab, one whose
 * row names no worktree, or whose worktree another tab shares (`pairingGuess`) is handed to the standing supervisor,
 * never typed into and never fresh-spawned. So is a bare shell in any open row's worktree that no open row paired to
 * (`unclaimedWorktreeTabs`). Those pure reasons live in `./resumeColdPairing.ts`; this file walks and records.
 */
import { directoryKey } from "#lib/sameDirectory.js";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import type { FleetRefusal } from "../../../fleet/refusals.js";
import { pairRowsToWorkspaces } from "../../../sessions/closeDone.js";
import type { ReseatWall } from "../../../sessions/reseat.js";
import { ReseatErrors } from "../../../sessions/reseatErrors.js";
import type { SessionItem } from "../../../sessions/session.js";
import { judgeWorkspaceCold } from "../cmux/reseatCold.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import {
  NOT_COLD_LINES,
  OWN_TAB,
  ownSeatTab,
  pairedNotColdReason,
  pairingGuess,
  unclaimedTabReason,
  unclaimedWorktreeTabs,
} from "./resumeColdPairing.js";
import { type PassState, refuseSeat } from "./resumePassState.js";

/** A bare-shell seat this pass would not type into, and why — handed to the caught-up supervisor. */
export interface UnresumedSeat {
  readonly workspace: CmuxWorkspaceSummary;
  readonly why: string;
}

/** A cold seat to resume: its tab and the saved session it resumes on. */
export interface ColdWorker {
  readonly workspace: CmuxWorkspaceSummary;
  readonly sessionId: string;
}

/** The pass's own tab, named when cmux saved a session for it and it is not the chair's. */
async function ownTabUnresumed({
  deps,
  own,
  chairWorkspaceId,
}: {
  deps: ReseatDeps;
  own: CmuxWorkspaceSummary | undefined;
  chairWorkspaceId: string | undefined;
}): Promise<UnresumedSeat | undefined> {
  if (own === undefined || own.workspaceId === chairWorkspaceId) {
    return undefined;
  }
  const binding = await deps.client.readResumeBinding({ workspaceId: own.workspaceId });
  if (binding.isErr()) {
    return { why: `not read — ${binding.error.message}`, workspace: own };
  }
  if (binding.value === undefined) {
    return undefined;
  }
  return { why: OWN_TAB, workspace: own };
}

/** An unclaimed tab in an open row's worktree, named for the supervisor when it is any kind of bare shell. */
async function unclaimedUnresumed({
  deps,
  workspace,
}: {
  deps: ReseatDeps;
  workspace: CmuxWorkspaceSummary;
}): Promise<UnresumedSeat | undefined> {
  const judged = await judgeWorkspaceCold({ deps, pinnedSessionId: undefined, workspace });
  if (judged.isErr()) {
    return { why: `not read — ${judged.error.message}`, workspace };
  }
  const why = unclaimedTabReason({ verdict: judged.value });
  if (why === undefined) {
    return undefined;
  }
  return { why, workspace };
}

/**
 * What one walk over the bare shells saw, in the order it saw it: a cold seat to resume, one whose transcript is gone,
 * a tab named for the supervisor, or a line the pass prints for a tab running something else. Reading it records
 * nothing, so `fleet resume --dry-run` walks the same tabs the real pass does and journals none of it.
 */
export type ColdWorkerObservation =
  | { readonly kind: "cold"; readonly seat: ColdWorker }
  | {
      readonly kind: "unresumable";
      readonly workspace: CmuxWorkspaceSummary;
      readonly sessionId: string;
      readonly refusal: FleetRefusal;
    }
  | { readonly kind: "unresumed"; readonly seat: UnresumedSeat }
  | { readonly kind: "line"; readonly line: string };

/**
 * One paired tab's observations: a cold seat to resume, a seat named for the supervisor, a gone transcript's
 * refusal, or nothing — with a running program's line first, as the pass prints it.
 */
async function pairedObservations({
  deps,
  row,
  workspace,
  workspaces,
}: {
  deps: ReseatDeps;
  row: SessionItem;
  workspace: CmuxWorkspaceSummary;
  workspaces: readonly CmuxWorkspaceSummary[];
}): Promise<readonly ColdWorkerObservation[]> {
  const judged = await judgeWorkspaceCold({ deps, pinnedSessionId: undefined, workspace });
  if (judged.isErr()) {
    return [{ kind: "unresumed", seat: { why: `not read — ${judged.error.message}`, workspace } }];
  }
  const verdict = judged.value;
  if (verdict.kind === "not-cold") {
    const line = NOT_COLD_LINES[verdict.why];
    const seen: ColdWorkerObservation[] =
      line === undefined ? [] : [{ kind: "line", line: `${workspace.workspaceRef}\t${line}` }];
    const why = pairedNotColdReason({ why: verdict.why });
    if (why !== undefined) {
      seen.push({ kind: "unresumed", seat: { why, workspace } });
    }
    return seen;
  }
  const guess = pairingGuess({ rowCwd: row.cwd, workspaces });
  if (guess !== undefined) {
    return [{ kind: "unresumed", seat: { why: guess, workspace } }];
  }
  if (verdict.kind === "cold") {
    return [{ kind: "cold", seat: { sessionId: verdict.sessionId, workspace } }];
  }
  const workspaceRef = workspace.workspaceRef;
  const error = ReseatErrors.noResumableSession({ cwd: verdict.cwd, sessionId: verdict.sessionId, workspaceRef });
  return [
    {
      kind: "unresumable",
      refusal: { code: error.code, message: error.message, workspaceRef },
      sessionId: verdict.sessionId,
      workspace,
    },
  ];
}

/** This pass's own tab, then each unclaimed tab in an open row's worktree, each handed to `observe` as it is read. */
async function observeUnpairedTabs({
  deps,
  chairWorkspaceId,
  own,
  tabs,
  observe,
}: {
  deps: ReseatDeps;
  chairWorkspaceId: string | undefined;
  own: Parameters<typeof ownTabUnresumed>[0]["own"];
  tabs: readonly CmuxWorkspaceSummary[];
  observe: (options: { readonly observation: ColdWorkerObservation }) => Promise<void>;
}): Promise<void> {
  const ownSeat = await ownTabUnresumed({ chairWorkspaceId, deps, own });
  if (ownSeat !== undefined) {
    await observe({ observation: { kind: "unresumed", seat: ownSeat } });
  }
  for (const workspace of tabs) {
    const seat = await unclaimedUnresumed({ deps, workspace });
    if (seat !== undefined) {
      await observe({ observation: { kind: "unresumed", seat } });
    }
  }
}

/**
 * Walk the bare shells and say what each is, recording nothing: tabs that are bare shells, paired to an OPEN ledger
 * row by its worktree, never walled, the chair or this pass's own. A cold one is a seat to recover; one whose
 * transcript is gone is `NO_RESUMABLE_SESSION`; one with no saved session, one whose saved session is live in another
 * tab, paired on its ref alone, sharing its worktree with another tab, or in an open row's worktree with no open row
 * paired to it is named for the supervisor to find out. Pairing takes the first unclaimed tab in a worktree and a
 * ledger row records no session id, so with two tabs there the resumed session could be a done seat's, typed into the
 * wrong tab: a guess is the supervisor's, never this pass's.
 *
 * Each observation is handed to `observe` the moment it is made and awaited before the next tab is read, so the pass
 * journals a gone transcript's refusal before it reads the next tab, as it always has; the preview only collects.
 *
 * With a `focus`, only that one tab is judged — the one seat `fleet resume <seat>` names — and no other tab is read.
 *
 * @param deps the reseat deps, whose reads judge each tab
 * @param rows the session ledger's rows
 * @param workspaces every workspace cmux lists
 * @param walls each walled workspace's wall
 * @param skip the chair's workspace and this pass's own
 * @param chairWorkspaceId the chair's workspace, when one stands
 * @param focus the one workspace id to judge, or `undefined` for every tab the pass reads
 * @param observe called with each observation in the order the pass prints and records it
 */
export async function inspectColdWorkers({
  deps,
  rows,
  workspaces,
  walls,
  skip,
  chairWorkspaceId,
  focus,
  observe,
}: {
  deps: ReseatDeps;
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
  walls: ReadonlyMap<string, ReseatWall>;
  skip: readonly (string | undefined)[];
  chairWorkspaceId: string | undefined;
  focus: string | undefined;
  observe: (options: { readonly observation: ColdWorkerObservation }) => Promise<void>;
}): Promise<void> {
  const open = rows.filter((row) => row.status === "open");
  const paired = pairRowsToWorkspaces({ rows: open, workspaces });
  const passedOver = (workspace: CmuxWorkspaceSummary): boolean =>
    skip.includes(workspace.workspaceId) ||
    walls.has(workspace.workspaceId) ||
    (focus !== undefined && workspace.workspaceId !== focus);
  if (focus === undefined) {
    const unclaimed = unclaimedWorktreeTabs({ keyOf: directoryKey, open, paired, workspaces });
    const own = ownSeatTab({ ownWorkspaceId: deps.ownWorkspaceId, tabs: [...unclaimed, ...paired.values()] });
    const tabs = unclaimed.filter((tab) => !passedOver(tab));
    await observeUnpairedTabs({ chairWorkspaceId, deps, observe, own, tabs });
  }
  for (const [row, workspace] of paired) {
    if (passedOver(workspace)) {
      continue;
    }
    for (const observation of await pairedObservations({ deps, row, workspace, workspaces })) {
      await observe({ observation });
    }
  }
}

/**
 * A recorder for {@link inspectColdWorkers}' `observe` that records each observation on the pass as it arrives: a line
 * printed, a gone transcript refused and journalled there and then, a cold seat or a bare shell kept for the caller.
 *
 * @param state the pass to record on
 * @returns the `observe` to hand the walk, and the cold seats and bare shells it has kept so far
 */
export function coldRecorder({ state }: { state: PassState }): {
  readonly observe: (options: { readonly observation: ColdWorkerObservation }) => Promise<void>;
  readonly cold: readonly ColdWorker[];
  readonly unresumed: readonly UnresumedSeat[];
  readonly refused: () => boolean;
} {
  const cold: ColdWorker[] = [];
  const unresumed: UnresumedSeat[] = [];
  let refusedAny = false;
  const observe = async ({ observation }: { readonly observation: ColdWorkerObservation }): Promise<void> => {
    if (observation.kind === "cold") {
      cold.push(observation.seat);
    } else if (observation.kind === "unresumed") {
      unresumed.push(observation.seat);
    } else if (observation.kind === "line") {
      state.lines.push(observation.line);
    } else {
      refusedAny = true;
      await refuseSeat({ refusal: observation.refusal, role: "worker", sessionId: observation.sessionId, state });
    }
  };
  return { cold, observe, refused: () => refusedAny, unresumed };
}

/**
 * The cold workers, recorded on the pass: {@link inspectColdWorkers} over every tab, each observation recorded by
 * {@link coldRecorder} as it is made.
 *
 * @param state the pass to record a refusal on
 * @param deps the guarded reseat deps
 * @param rows the session ledger's rows
 * @param workspaces every workspace cmux lists
 * @param walls each walled workspace's wall
 * @param skip the chair's workspace and this pass's own
 * @param chairWorkspaceId the chair's workspace, when one stands
 * @returns the cold seats with their saved session, and the bare shells left for the supervisor with the reason
 */
export async function readColdWorkers({
  state,
  deps,
  rows,
  workspaces,
  walls,
  skip,
  chairWorkspaceId,
}: {
  state: PassState;
  deps: ReseatDeps;
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
  walls: ReadonlyMap<string, ReseatWall>;
  skip: readonly (string | undefined)[];
  chairWorkspaceId: string | undefined;
}): Promise<{ readonly cold: readonly ColdWorker[]; readonly unresumed: readonly UnresumedSeat[] }> {
  const recorder = coldRecorder({ state });
  await inspectColdWorkers({
    chairWorkspaceId,
    deps,
    focus: undefined,
    observe: recorder.observe,
    rows,
    skip,
    walls,
    workspaces,
  });
  return { cold: recorder.cold, unresumed: recorder.unresumed };
}

/**
 * The pass's own record of the bare-shell seats it would not type into, printed whether or not a chair is asked.
 *
 * @param chairStanding whether a supervisor stands to be sent the line
 * @param line the instruction naming every such seat
 * @returns the line for the pass's output
 */
export function unresumedPassLine({ chairStanding, line }: { chairStanding: boolean; line: string }): string {
  if (chairStanding) {
    return `supervisor\tasked to find out about these — ${line}`;
  }
  return `supervisor\tnone stands to find out about these — ${line}`;
}

/**
 * The seats still standing once cmux is listed again, after the walk: the workspace list is read once at the start of
 * the pass, so a tab closed while the walk ran is read as a failed read (`surface.resume.get (not_found)`) and would
 * otherwise be named as a seat nobody could read. MEASURED, one attempt: two workspaces,
 * closed by the chair minutes earlier on rows reading DONE, named exactly that way. A list that will not
 * read keeps every seat: one more name is the fail-safe direction.
 *
 * @param unresumed the seats the walk would name
 * @param relisted every workspace cmux lists now, or `undefined` when the list would not read
 * @returns the seats still listed, and the refs dropped as closed since
 */
export function stillListedSeats({
  unresumed,
  relisted,
}: {
  unresumed: readonly UnresumedSeat[];
  relisted: readonly CmuxWorkspaceSummary[] | undefined;
}): { readonly standing: readonly UnresumedSeat[]; readonly closed: readonly string[] } {
  if (relisted === undefined) {
    return { closed: [], standing: unresumed };
  }
  const listed = new Set(relisted.map((workspace) => workspace.workspaceId));
  return {
    closed: unresumed
      .filter((seat) => !listed.has(seat.workspace.workspaceId))
      .map((seat) => seat.workspace.workspaceRef),
    standing: unresumed.filter((seat) => listed.has(seat.workspace.workspaceId)),
  };
}

/**
 * The one line the caught-up supervisor gets for every bare-shell seat this pass would not type into.
 *
 * @param unresumed those seats, each with its reason
 * @returns the instruction
 */
export function unresumedSeatsLine({ unresumed }: { unresumed: readonly UnresumedSeat[] }): string {
  const named = unresumed.map((seat) => `${seat.workspace.workspaceRef} (${seat.why})`).join(", ");
  return (
    `fleet resume: ${named} — a bare shell paired to an open ledger row, not resumed. ` +
    "Find out what each was doing; never fresh-spawn one in its place without saying so."
  );
}
