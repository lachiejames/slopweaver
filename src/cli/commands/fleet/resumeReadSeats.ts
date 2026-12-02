/**
 * The per-seat reads of `fleet resume`'s forecast (`./resumeRead.ts`): what the recovery pass would do with the chair
 * and with an app seat, and the walled and cold planners every seat's action runs through — planned up to its line,
 * acted on nowhere. The workers' walk and order are `./resumeReadWorkers.ts`.
 */
import type { Result } from "#lib/result.js";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { appResumeSpawnArgv, appSeatAction } from "../../../fleet/appResumePlan.js";
import type { FleetPort } from "../../../fleet/port.js";
import { type FleetAppResumeTarget, fleetRefusalFromReseat } from "../../../fleet/resumePlan.js";
import type {
  FleetResumeConsoleForecast,
  FleetResumePreviewAction,
  FleetResumePreviewSeat,
} from "../../../fleet/resumePreview.js";
import type { PlanRegisterPort } from "../../../plans/port.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { ReseatWall } from "../../../sessions/reseat.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { ClaudeCmuxSupervisorPin } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { judgeWorkspaceCold } from "../cmux/reseatCold.js";
import { planWalledReseat, type ReseatDeps } from "../cmux/reseatPass.js";
import { planColdWorkspace } from "../cmux/reseatRelaunch.js";
import { type AppResumeDeps, appUnreadableRefusal } from "./resumeApp.js";
import { NO_CHAIR_WORKSPACE_REFUSAL } from "./resumeChair.js";
import { noSessionRefusal, notColdChairRefusal, readChairHosting } from "./resumeChairStanding.js";

/** What the preview reads through — reads only; nothing here can journal, lock, spawn, stop or type. */
export interface FleetResumeReadDeps {
  readonly home: string;
  /** The cmux client: `inertClient` over the real one in production. */
  readonly client: CmuxHostSurface;
  readonly fleet: Pick<FleetPort, "readResumeJournal">;
  readonly port: PlanRegisterPort;
  /** The app's lifecycle read, its environment and the board — never its spawn. */
  readonly app: Pick<AppResumeDeps, "look" | "docOf" | "env">;
  /** The reseat deps over this fleet's rows and tabs: `inertReseatDeps` over the pass's own in production. */
  readonly reseat: (options: {
    readonly rows: readonly SessionItem[];
    readonly workspaces: readonly CmuxWorkspaceSummary[];
  }) => ReseatDeps;
  readonly readConsole: () => FleetResumeConsoleForecast;
  readonly readLedger: () => Result<readonly SessionItem[]>;
  readonly readPin: () => SupervisorPinDisposition;
  /** Whether a live process carries this Claude session anywhere on the machine. */
  readonly sessionLive: (options: { readonly sessionId: string }) => boolean;
  /** Whether the chair has said it is caught up since its current process started. */
  readonly chairCaughtUp: (options: { readonly sessionId: string }) => Promise<boolean>;
  readonly nowIso: () => string;
}

/**
 * The chair as a preview seat, keyed by the session it holds so a one-seat pass refuses a chair that changed since.
 *
 * @param action what the pass would do with it
 * @param sessionId the chair's session: the cmux pin's, or the app chair's
 * @returns the seat, named `supervisor`
 */
export function previewChairSeat({
  action,
  sessionId,
}: {
  action: FleetResumePreviewAction;
  sessionId: string;
}): FleetResumePreviewSeat {
  return {
    action,
    key: { kind: "supervisor", sessionId },
    label: "supervisor",
    priority: "chair",
    selectors: ["supervisor"],
    title: "Supervisor",
  };
}

/** A reseat refusal as the action that forecasts it. */
function refused({
  error,
  workspaceRef,
}: {
  error: Parameters<typeof fleetRefusalFromReseat>[0]["error"];
  workspaceRef: string;
}): FleetResumePreviewAction {
  return { kind: "refuse", refusal: fleetRefusalFromReseat({ alias: undefined, error, workspaceRef }) };
}

/**
 * A walled seat's relaunch, planned up to its line.
 *
 * @param deps the inert reseat deps the planner runs over
 * @param workspace the walled tab
 * @param wall what its screen shows
 * @returns the relaunch the pass would make, or the refusal it would record
 */
export async function walledAction({
  deps,
  workspace,
  wall,
}: {
  deps: ReseatDeps;
  workspace: CmuxWorkspaceSummary;
  wall: ReseatWall;
}): Promise<FleetResumePreviewAction> {
  const planned = await planWalledReseat({ deps, prior: wall, workspace });
  if (planned.isErr()) {
    return refused({ error: planned.error, workspaceRef: workspace.workspaceRef });
  }
  return { kind: "relaunch-walled", model: planned.value.model, sessionId: planned.value.sessionId, wall };
}

/**
 * A cold seat's resume, planned up to its line — the chair's on its pin.
 *
 * @param deps the inert reseat deps the planner runs over
 * @param workspace the bare-shell tab
 * @param pinnedSessionId the supervisor pin's session for the chair, `undefined` for a worker
 * @returns the resume the pass would make, or the refusal it would record
 */
export async function coldAction({
  deps,
  workspace,
  pinnedSessionId,
}: {
  deps: ReseatDeps;
  workspace: CmuxWorkspaceSummary;
  pinnedSessionId: string | undefined;
}): Promise<FleetResumePreviewAction> {
  const planned = await planColdWorkspace({ deps, pinnedSessionId, workspace });
  if (planned.isErr()) {
    return refused({ error: planned.error, workspaceRef: workspace.workspaceRef });
  }
  return { kind: "resume-cold", model: planned.value.model, sessionId: planned.value.sessionId };
}

/**
 * The cmux chair, judged the way `chairStanding` judges it but acted on nowhere: walled, live in its tab, or cold on
 * the pin.
 *
 * @param deps the preview's reads, for the session and caught-up checks
 * @param read the inert reseat deps the planners run over
 * @param chair the pin's tab, when cmux lists it
 * @param pin the cmux pin
 * @param wall the chair tab's wall, when it shows one
 * @returns what the pass would do with the chair
 */
export async function cmuxChairAction({
  deps,
  read,
  chair,
  pin,
  wall,
}: {
  deps: FleetResumeReadDeps;
  read: ReseatDeps;
  chair: CmuxWorkspaceSummary | undefined;
  pin: ClaudeCmuxSupervisorPin;
  wall: ReseatWall | undefined;
}): Promise<FleetResumePreviewAction> {
  if (chair === undefined) {
    return { kind: "refuse", refusal: NO_CHAIR_WORKSPACE_REFUSAL };
  }
  const sessionId = pin.session.id;
  const workspaceRef = chair.workspaceRef;
  if (wall !== undefined) {
    return walledAction({ deps: read, wall, workspace: chair });
  }
  if (deps.sessionLive({ sessionId })) {
    const hosted = await readChairHosting({ chair, client: deps.client, deps: read, sessionId });
    if (hosted.isErr()) {
      return refused({ error: hosted.error, workspaceRef });
    }
    return { caughtUp: await deps.chairCaughtUp({ sessionId }), kind: "standing" };
  }
  const judged = await judgeWorkspaceCold({ deps: read, pinnedSessionId: sessionId, workspace: chair });
  if (judged.isErr()) {
    return { kind: "refuse", refusal: noSessionRefusal({ why: judged.error.message, workspaceRef }) };
  }
  if (judged.value.kind === "not-cold") {
    return { kind: "refuse", refusal: notColdChairRefusal({ chair, verdict: judged.value }) };
  }
  return coldAction({ deps: read, pinnedSessionId: sessionId, workspace: chair });
}

/**
 * One app seat: left live, resumed by its spawn, or held — the decision `resumeAppSeat` makes.
 *
 * @param deps the preview's reads, for the app's lifecycle and the spawn's environment
 * @param target the app seat
 * @returns what the pass would do with it
 */
export async function appAction({
  deps,
  target,
}: {
  deps: FleetResumeReadDeps;
  target: FleetAppResumeTarget;
}): Promise<FleetResumePreviewAction> {
  const action = appSeatAction({ look: await deps.app.look({ sessionId: target.sessionId }) });
  if (action.kind === "hold") {
    return { investigation: undefined, kind: "hold", refusal: appUnreadableRefusal({ target, why: action.why }) };
  }
  if (action.kind === "leave") {
    return { kind: "leave-app", lifecycle: action.lifecycle };
  }
  const argv = appResumeSpawnArgv({ env: deps.app.env, home: deps.home, target });
  if (argv.isErr()) {
    return { kind: "refuse", refusal: argv.error };
  }
  return { argv: argv.value, kind: "resume-app", lifecycle: action.lifecycle };
}

/**
 * Whether a chair action leaves a supervisor standing to be asked — forecast, since a relaunch can still fail.
 *
 * @param chair the chair's forecast, when there is a chair
 * @returns true when the chair stands, or would once relaunched or resumed
 */
export function chairWouldStand({ chair }: { chair: FleetResumePreviewSeat | undefined }): boolean {
  if (chair === undefined) {
    return false;
  }
  const kind = chair.action.kind;
  return kind === "standing" || kind === "relaunch-walled" || kind === "resume-cold";
}
