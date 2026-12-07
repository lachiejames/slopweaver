/**
 * `session standing`'s chair read: the session the supervisor pin record names, judged off its transcript, given the
 * pids the report's one cmux listing found for the record's own workspace.
 *
 * The pids are every one cmux REPORTED for the tab, attributed or listed (`./standingWorkspaces.ts` § `workspacePids`), and the
 * sessions are bound to them through the same registry and process-table filter the chair gate takes
 * (`../../../supervisor/chairRecords.ts`), then narrowed to the recorded session by the same rule
 * (`../../../supervisor/chairRead.ts`), so the two never disagree about who is in the chair.
 */
import { readProcessStarts } from "../../../fleet/processStarts.js";
import { readLaneShapes } from "../../../plans/laneShapeRead.js";
import { planRegisterPort } from "../../../plans/port.js";
import { supervisorPinLabel } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { type ChairRead, chairSessionLine } from "../../../supervisor/chairGate.js";
import { type ChairRequirement, chairRequirement } from "../../../supervisor/chairPolicy.js";
import { claudeHomeDir } from "../../../supervisor/chairRead.js";
import { readChairForPin } from "../../../supervisor/chairReadForPin.js";
import { type BoundChairSessions, readBoundChairSessions } from "../../../supervisor/chairRecords.js";
import {
  recordedChairNotLive,
  recordedChairSessions,
  recordedChairTarget,
} from "../../../supervisor/recordedChairTarget.js";

/** Judges the Claude sessions among the recorded workspace's pids — a seam, so a test reads a frozen transcript. */
export type StandingChairReader = (options: { readonly pids: readonly number[] }) => BoundChairSessions;

/**
 * The production reader: the operator's own `~/.claude` registry, bound by the live process table.
 *
 * @param pids every pid cmux reported for the recorded workspace
 * @returns the judged sessions, or why the table or the registry would not read
 */
export function productionStandingChairReader({ pids }: { readonly pids: readonly number[] }): BoundChairSessions {
  return readBoundChairSessions({ claudeHome: claudeHomeDir(), pids, readStarts: readProcessStarts });
}

/**
 * Reads the recorded chair on whichever host its record names — the desktop app's own answer for an app chair, cmux's
 * strict inventory for a cmux chair this report could not locate (`readChairForPin`, the chair gate's own read) — a
 * seam, so a test reads a frozen answer.
 */
export type StandingHostChairReader = (options: {
  readonly disposition: SupervisorPinDisposition;
}) => Promise<ChairRead>;

/**
 * The production host-neutral reader: the chair gate's own read of the recorded chair.
 *
 * @param disposition the strict supervisor pin read
 * @returns the chair read, the app's answer for an app chair and `gone-chair` for a cmux one cmux no longer lists
 */
export async function productionStandingHostChairReader({
  disposition,
}: {
  readonly disposition: SupervisorPinDisposition;
}): Promise<ChairRead> {
  return readChairForPin({ claudeHome: claudeHomeDir(), disposition });
}

/**
 * Whether `session standing` must read the chair through its host ({@link StandingHostChairReader}) rather than off
 * its own cmux listing: the record names an app chair, which no cmux listing holds, or a cmux chair the listing did
 * not locate, where only cmux's strict word tells a gone chair from an unread one.
 *
 * @param disposition the strict supervisor pin read
 * @param supervisorCwd the recorded workspace's directory off this report's listing, `undefined` when it was not found
 * @returns `true` when the host-neutral read decides the chair
 */
export function standingChairNeedsHostRead({
  disposition,
  supervisorCwd,
}: {
  readonly disposition: SupervisorPinDisposition;
  readonly supervisorCwd: string | undefined;
}): boolean {
  const target = recordedChairTarget({ disposition });
  return target.kind === "app" || (target.kind === "cmux" && supervisorCwd === undefined);
}

/**
 * The read of a chair this report's own cmux listing cannot judge — an app chair, or a cmux chair the listing did not
 * locate: the host's read when it was taken, else why the chair stays unread.
 *
 * @param hostChair the host-neutral read, when it was taken
 * @param target the recorded chair
 * @returns the chair read
 */
function unlocatedChairRead({
  hostChair,
  target,
}: {
  readonly hostChair: ChairRead | undefined;
  readonly target: Exclude<ReturnType<typeof recordedChairTarget>, { kind: "unresolved" }>;
}): ChairRead {
  if (hostChair !== undefined) {
    return hostChair;
  }
  if (target.kind === "app") {
    return {
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the recorded chair ${supervisorPinLabel({ pin: target.pin })} is a session the desktop app hosts, and its read was not taken`,
    };
  }
  return {
    cause: "chair-host-unmeasured",
    kind: "unresolved",
    why: `the supervisor pin record names workspace ${target.pin.workspaceRef}, which this report could not locate in cmux (its listing failed, or does not hold it)`,
  };
}

/**
 * The chair read `session standing` judges: nobody recorded, the recorded session judged, or why it could not be.
 *
 * The supervisor pin record decides who the chair is (`recordedChairTarget`, through `decideSupervisor`). No record is
 * nobody, whatever cmux shows pinned or titled; a record naming a Codex thread reads unresolved, never judged, since a
 * Claude tab in that workspace is not the chair; a record too damaged to name the host reads unresolved the same way.
 * The record's own workspace (`./standingWorkspaces.ts`) supplies the pids, and only the session whose id the record
 * names is judged: another session in that workspace — the chair after a `/clear`, a forked resume, a restored shell
 * — is never the chair. An app chair, and a cmux chair the listing did not locate, take the host's own read
 * ({@link standingChairNeedsHostRead}), so a workspace cmux's strict inventory no longer lists reads gone rather than
 * unread, and a cmux that did not answer reads as that refusal, never as gone.
 *
 * @param workspaces the recorded workspace's directory, cmux id and pids, off the one listing this report took
 * @param readChair judges the Claude sessions among the recorded workspace's pids
 * @param hostChair the host-neutral read, taken when {@link standingChairNeedsHostRead} said so
 * @param disposition the strict supervisor pin read
 * @returns the chair read
 */
export function standingChairRead({
  workspaces,
  readChair,
  hostChair,
  disposition,
}: {
  readonly workspaces: {
    readonly supervisorCwd: string | undefined;
    readonly supervisorWorkspaceId: string | undefined;
    readonly supervisorPids: readonly number[];
  };
  readonly readChair: StandingChairReader;
  readonly hostChair?: ChairRead | undefined;
  readonly disposition: SupervisorPinDisposition;
}): ChairRead {
  const target = recordedChairTarget({ disposition });
  if (target.kind === "unresolved") {
    return target;
  }
  if (target.kind === "app" || workspaces.supervisorCwd === undefined) {
    return unlocatedChairRead({ hostChair, target });
  }
  const judged = readChair({ pids: workspaces.supervisorPids });
  if (judged.kind === "unresolved") {
    return judged;
  }
  const chair = recordedChairSessions({ pin: target.pin, sessions: judged.sessions });
  if (chair.length === 0) {
    return {
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why: recordedChairNotLive({
        liveSessionIds: judged.sessions.map((reading) => reading.sessionId),
        pin: target.pin,
      }),
    };
  }
  // `session standing` never restores anything, so an id the listing did not carry is reported as the empty
  // string rather than guessed at — `chairRestore.ts` compares it and an empty one can never equal a caller's.
  let workspaceId = "";
  if (workspaces.supervisorWorkspaceId !== undefined) {
    workspaceId = workspaces.supervisorWorkspaceId;
  }
  return {
    directory: workspaces.supervisorCwd,
    kind: "resolved",
    location: { kind: "cmux", workspaceId },
    sessions: chair,
  };
}

/**
 * What the chair must be on, from the plan lanes of the home `session standing` reports on (`chairPolicy.ts`).
 *
 * @param home the resolved state home, whose plan register decides the lanes
 * @param nowMs the instant the lanes are judged at, epoch milliseconds
 * @returns the chair's requirement; an unreadable register keeps today's Fable rule
 */
export async function standingChairRequirement({
  home,
  nowMs,
}: {
  readonly home: string;
  readonly nowMs: number;
}): Promise<ChairRequirement> {
  const lanes = await readLaneShapes({ home, nowIso: new Date(nowMs).toISOString(), read: planRegisterPort().read });
  return chairRequirement({ lanes });
}

/**
 * The chair's lines under the supervisor's: why no Claude chair runs, or one line per session judged against the
 * model the lanes require.
 *
 * @param chair the chair read
 * @param requirement what the chair must be on
 * @returns the indented lines, empty when a Claude chair was required but not resolved
 */
export function standingChairLines({
  chair,
  requirement,
}: {
  readonly chair: ChairRead;
  readonly requirement: ChairRequirement;
}): readonly string[] {
  if (requirement.kind === "claude-unavailable") {
    return [`  chair: ${requirement.why}`];
  }
  if (chair.kind !== "resolved") {
    return [];
  }
  return chair.sessions.map((reading) => `  chair ${chairSessionLine({ reading, required: requirement.model })}`);
}
