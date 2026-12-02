/**
 * The workers' half of `fleet resume`'s forecast (`./resumeRead.ts`): the bare shells walked the way the pass walks them,
 * then every worker in the pass's order with the action its own state leads to. The planners each action runs through
 * are the chair's too (`./resumeReadSeats.ts`).
 */
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import type { FleetCrashLoop } from "../../../fleet/crashLoop.js";
import type { FleetRefusal } from "../../../fleet/refusals.js";
import {
  crashLoopAction,
  type FleetAppResumeTarget,
  type FleetCmuxResumeTarget,
  orderResumeTargets,
} from "../../../fleet/resumePlan.js";
import {
  type FleetResumeBareShell,
  type FleetResumePreviewAction,
  type FleetResumePreviewSeat,
  workerIdentity,
} from "../../../fleet/resumePreview.js";
import type { ReseatWall } from "../../../sessions/reseat.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import { type ColdWorker, type ColdWorkerObservation, inspectColdWorkers } from "./resumeCold.js";
import { appAction, coldAction, type FleetResumeReadDeps, walledAction } from "./resumeReadSeats.js";
import { targetsOf } from "./resumeWorkers.js";

/** What the cold walk saw, split the way the preview shows it. */
interface ColdSplit {
  readonly cold: readonly ColdWorker[];
  readonly unresumable: ReadonlyMap<
    string,
    { readonly workspace: CmuxWorkspaceSummary; readonly refusal: FleetRefusal }
  >;
  readonly bareShells: readonly FleetResumeBareShell[];
  readonly notes: readonly string[];
}

/** Walk the bare shells as the pass does, and split what it saw. */
async function splitCold({
  read,
  rows,
  workspaces,
  walls,
  skip,
  chairWorkspaceId,
}: {
  read: ReseatDeps;
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
  walls: ReadonlyMap<string, ReseatWall>;
  skip: readonly (string | undefined)[];
  chairWorkspaceId: string | undefined;
}): Promise<ColdSplit> {
  const cold: ColdWorker[] = [];
  const unresumable = new Map<string, { readonly workspace: CmuxWorkspaceSummary; readonly refusal: FleetRefusal }>();
  const bareShells: FleetResumeBareShell[] = [];
  const notes: string[] = [];
  const observe = async ({ observation }: { readonly observation: ColdWorkerObservation }): Promise<void> => {
    if (observation.kind === "cold") {
      cold.push(observation.seat);
    } else if (observation.kind === "unresumable") {
      unresumable.set(observation.workspace.workspaceId, observation);
    } else if (observation.kind === "unresumed") {
      bareShells.push({ why: observation.seat.why, workspaceRef: observation.seat.workspace.workspaceRef });
    } else {
      notes.push(observation.line);
    }
  };
  await inspectColdWorkers({ chairWorkspaceId, deps: read, focus: undefined, observe, rows, skip, walls, workspaces });
  return { bareShells, cold, notes, unresumable };
}

/** One cmux worker's action: refused unresumable, held looping, relaunched walled, resumed cold, else held. */
async function cmuxWorkerAction({
  read,
  target,
  split,
  loops,
  walls,
  chairStands,
}: {
  read: ReseatDeps;
  target: FleetCmuxResumeTarget;
  split: ColdSplit;
  loops: ReadonlyMap<string, FleetCrashLoop>;
  walls: ReadonlyMap<string, ReseatWall>;
  chairStands: boolean;
}): Promise<FleetResumePreviewAction> {
  const tab = target.workspace;
  const gone = split.unresumable.get(tab.workspaceId);
  if (gone !== undefined) {
    return { kind: "refuse", refusal: gone.refusal };
  }
  const loop = loops.get(tab.workspaceRef);
  if (loop !== undefined) {
    const hold = crashLoopAction({
      reseats: loop.reseats,
      role: "worker",
      title: target.title,
      workspaceRef: tab.workspaceRef,
    });
    const investigation = chairStands ? "ask-supervisor" : "no-supervisor";
    return { investigation, kind: "hold", refusal: hold.refusal };
  }
  const wall = walls.get(tab.workspaceId);
  if (wall !== undefined) {
    return walledAction({ deps: read, wall, workspace: tab });
  }
  if (split.cold.some((seat) => seat.workspace.workspaceId === tab.workspaceId)) {
    return coldAction({ deps: read, pinnedSessionId: undefined, workspace: tab });
  }
  return {
    kind: "refuse",
    refusal: { code: "HELD", message: "neither walled nor cold", workspaceRef: tab.workspaceRef },
  };
}

/**
 * Every worker the pass would reach, in its order, each with the action its own state leads to.
 *
 * @param deps the preview's reads
 * @param read the inert reseat deps the planners run over
 * @param rows the session ledger's rows
 * @param workspaces every workspace cmux lists
 * @param walls each walled workspace's wall
 * @param chairWorkspaceId the chair's tab, never a worker
 * @param appTargets the app workers, ordered beside the cmux ones
 * @param loops every seat recovery keeps relaunching
 * @param chairStands whether a supervisor would stand to be asked about a loop
 * @returns the workers, the bare shells and the notes the cold walk printed
 */
export async function workerSeats({
  deps,
  read,
  rows,
  workspaces,
  walls,
  chairWorkspaceId,
  appTargets,
  loops,
  chairStands,
}: {
  deps: FleetResumeReadDeps;
  read: ReseatDeps;
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
  walls: ReadonlyMap<string, ReseatWall>;
  chairWorkspaceId: string | undefined;
  appTargets: readonly FleetAppResumeTarget[];
  loops: ReadonlyMap<string, FleetCrashLoop>;
  chairStands: boolean;
}): Promise<{
  readonly workers: readonly FleetResumePreviewSeat[];
  readonly bareShells: readonly FleetResumeBareShell[];
  readonly notes: readonly string[];
}> {
  const skip = [chairWorkspaceId, read.ownWorkspaceId];
  const walled = workspaces.filter((tab) => !skip.includes(tab.workspaceId) && walls.has(tab.workspaceId));
  const split = await splitCold({ chairWorkspaceId, read, rows, skip, walls, workspaces });
  const unresumableTabs = [...split.unresumable.values()].map((seat) => seat.workspace);
  const cmuxTargets = targetsOf({
    home: deps.home,
    rows,
    workspaces: [...walled, ...split.cold.map((seat) => seat.workspace), ...unresumableTabs],
  });
  const workers: FleetResumePreviewSeat[] = [];
  for (const target of orderResumeTargets({ targets: [...cmuxTargets, ...appTargets] })) {
    const seat = { ...workerIdentity({ target }), priority: target.priority, title: target.title };
    if (target.kind === "app") {
      workers.push({ ...seat, action: await appAction({ deps, target }) });
    } else {
      workers.push({ ...seat, action: await cmuxWorkerAction({ chairStands, loops, read, split, target, walls }) });
    }
  }
  return { bareShells: split.bareShells, notes: split.notes, workers };
}
