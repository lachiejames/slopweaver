/**
 * The reads behind `slopweaver fleet resume --dry-run`, and behind naming one seat for `fleet resume <seat>`: the reads
 * the recovery pass (`./resumeRun.ts`) makes, in its order, turned into a forecast (`../../../fleet/resumePreview.ts`)
 * instead of acted on. It is never handed the journal's writer or the fleet lock, and in production its client and
 * reseat deps are inert (`./resumeReadDeps.ts`). What it would do with each seat is `./resumeReadSeats.ts`.
 *
 * ## Where it reads differently from the pass, on purpose
 *
 * - **No credential is routed.** The route writes plan probes, so a walled or cold seat is planned up to its line and
 *   no further: a sign-in or usage refusal the route would raise is not forecast, and the limitations say so.
 * - **A cold chair is judged once.** The pass gives a reopened chair tab a minute to come up as a bare shell
 *   (`awaitColdVerdict`); the preview reads it once and forecasts what that read shows.
 * - **A seat whose transcript is gone is listed among the workers**, refused `NO_RESUMABLE_SESSION`, in board order,
 *   so it can be named; the pass refuses it while reading the bare shells, before the first worker.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { planAppResume } from "../../../fleet/appResumePlan.js";
import { crashLoopingSeats, type FleetCrashLoop } from "../../../fleet/crashLoop.js";
import type { FleetRefusal } from "../../../fleet/refusals.js";
import type { FleetAppResumeTarget } from "../../../fleet/resumePlan.js";
import {
  type FleetResumePreview,
  type FleetResumePreviewSeat,
  PREVIEW_LIMITATIONS,
} from "../../../fleet/resumePreview.js";
import type { ReseatWall } from "../../../sessions/reseat.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { ClaudeCmuxSupervisorPin } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import { type FleetCommandError, FleetCommandErrors } from "./errors.js";
import { chairWorkspaceOf, cmuxPinVerdict, workerKeepOutTab } from "./resumeChair.js";
import { accountsOf } from "./resumeEvidence.js";
import { unreadableRegisterRefusal } from "./resumeOpen.js";
import {
  appAction,
  chairWouldStand,
  cmuxChairAction,
  type FleetResumeReadDeps,
  previewChairSeat,
} from "./resumeReadSeats.js";
import { workerSeats } from "./resumeReadWorkers.js";
import { readWalls } from "./resumeSeat.js";

/** A forecast with nothing in it yet, read now. */
function emptyPreview({ nowIso }: { nowIso: string }): FleetResumePreview {
  return {
    bareShells: [],
    chair: undefined,
    chairStands: false,
    console: undefined,
    limitations: PREVIEW_LIMITATIONS,
    notes: [],
    passRefusals: [],
    readAtIso: nowIso,
    schemaVersion: 1,
    selection: { kind: "all" },
    workers: [],
  };
}

/** The app half as the pass plans it: an app chair, the app workers, and the seats it passes over or refuses. */
async function appHalf({
  deps,
  ledger,
  disposition,
}: {
  deps: FleetResumeReadDeps;
  ledger: Result<readonly SessionItem[]>;
  disposition: SupervisorPinDisposition;
}): Promise<{
  readonly chair: FleetResumePreviewSeat | undefined;
  readonly targets: readonly FleetAppResumeTarget[];
  readonly notes: readonly string[];
  readonly refusals: readonly FleetRefusal[];
}> {
  const plan = planAppResume({ docOf: deps.app.docOf, ledger, pin: disposition });
  if (plan.kind === "unreadable") {
    return { chair: undefined, notes: [], refusals: [plan.refusal], targets: [] };
  }
  const notes = plan.workers.passedOver.map((passed) => `${passed.slug}\tapp seat not resumed — ${passed.why}`);
  const targets = plan.workers.targets;
  if (plan.chair.kind === "unmatched") {
    return { chair: undefined, notes, refusals: [plan.chair.refusal], targets };
  }
  if (plan.chair.kind === "target") {
    const target = plan.chair.target;
    const chair = previewChairSeat({ action: await appAction({ deps, target }), sessionId: target.sessionId });
    return { chair, notes, refusals: [], targets };
  }
  return { chair: undefined, notes, refusals: [], targets };
}

/** The cmux chair on its pin, with the note the pass prints when it relaunches a looping one anyway. */
async function cmuxChairHalf({
  deps,
  read,
  pin,
  chairTab,
  walls,
  loops,
}: {
  deps: FleetResumeReadDeps;
  read: ReseatDeps;
  pin: ClaudeCmuxSupervisorPin;
  chairTab: CmuxWorkspaceSummary | undefined;
  walls: ReadonlyMap<string, ReseatWall>;
  loops: ReadonlyMap<string, FleetCrashLoop>;
}): Promise<{ readonly chair: FleetResumePreviewSeat; readonly notes: readonly string[] }> {
  const wall = chairTab === undefined ? undefined : walls.get(chairTab.workspaceId);
  const action = await cmuxChairAction({ chair: chairTab, deps, pin, read, wall });
  const chair = previewChairSeat({ action, sessionId: pin.session.id });
  const looping = chairTab !== undefined && wall !== undefined && loops.has(chairTab.workspaceRef);
  if (!looping) {
    return { chair, notes: [] };
  }
  const note =
    "supervisor\tin a crash loop — the pass relaunches it anyway and, once caught up, asks it to find the cause";
  return { chair, notes: [note] };
}

/**
 * Read the fleet the way a recovery pass would, and forecast every step of it, acting on nothing.
 *
 * Only a journal that will not read fails the preview, because the real pass would not open on one either. Every other
 * read that fails is forecast as the refusal the real pass would record — an unreadable plan register, a cmux list
 * that is refused, a pin that is missing — since that IS what the pass would do.
 *
 * @param deps the reads, inert in production
 * @returns the whole-fleet preview, or why the recovery journal would not read
 */
export async function readResumePreview({
  deps,
}: {
  deps: FleetResumeReadDeps;
}): Promise<Result<FleetResumePreview, FleetCommandError>> {
  const history = await deps.fleet.readResumeJournal({ home: deps.home });
  if (history.isErr()) {
    return err(FleetCommandErrors.resumeJournalReadFailed({ cause: history.error }));
  }
  const loops = crashLoopingSeats({ events: history.value.events, nowIso: deps.nowIso() });
  const empty = emptyPreview({ nowIso: deps.nowIso() });
  const accounts = await accountsOf({ home: deps.home, port: deps.port });
  if (accounts.isErr()) {
    return ok({ ...empty, passRefusals: [unreadableRegisterRefusal({ message: accounts.error.message })] });
  }
  const forecast = deps.readConsole();
  const disposition = deps.readPin();
  const pinVerdict = cmuxPinVerdict({ disposition });
  const pinRefusals = pinVerdict.kind === "refused" ? [pinVerdict.refusal] : [];
  const listed = await deps.client.listWorkspaces();
  if (listed.isErr()) {
    const denied = { code: "CMUX_ACCESS_DENIED", message: listed.error.message } as const;
    return ok({ ...empty, console: forecast, passRefusals: [...pinRefusals, denied] });
  }
  const workspaces = listed.value;
  const ledger = deps.readLedger();
  const app = await appHalf({ deps, disposition, ledger });
  const rows = ledger.isOk() ? ledger.value : [];
  const read = deps.reseat({ rows, workspaces });
  const walls = await readWalls({ deps: read, workspaces });
  const pin = pinVerdict.kind === "pin" ? pinVerdict.pin : undefined;
  const chairTab = chairWorkspaceOf({ pin, workspaces });
  const cmux = pin === undefined ? undefined : await cmuxChairHalf({ chairTab, deps, loops, pin, read, walls });
  const chair = cmux === undefined ? app.chair : cmux.chair;
  const chairStands = cmux !== undefined && chairWouldStand({ chair });
  const record = disposition.kind === "pin" ? disposition.record : undefined;
  const chairWorkspaceId = workerKeepOutTab({ pin: record, workspaces })?.workspaceId;
  const appTargets = app.targets;
  const workers = await workerSeats({
    appTargets,
    chairStands,
    chairWorkspaceId,
    deps,
    loops,
    read,
    rows,
    walls,
    workspaces,
  });
  return ok({
    ...empty,
    bareShells: workers.bareShells,
    chair,
    chairStands,
    console: forecast,
    notes: [...app.notes, ...(cmux === undefined ? [] : cmux.notes), ...workers.notes],
    passRefusals: [...pinRefusals, ...app.refusals],
    workers: workers.workers,
  });
}
