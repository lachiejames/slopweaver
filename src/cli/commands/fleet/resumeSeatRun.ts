/**
 * `slopweaver fleet resume <seat>`: the recovery pass narrowed to ONE seat. It opens and finishes an attempt exactly as
 * the whole pass does (`./resumeRun.ts`) — the lock, the journal's start and finish, the plan register refused before
 * anything — and then reaches only the seat it was named.
 *
 * ## What it never touches
 *
 * The console, the chair (unless the chair is the seat named), and every other worker. A worker named alone is
 * reseated with no supervisor asked about it: a crash-looping worker is HELD and the line says no supervisor was asked
 * to investigate, rather than the pass reaching into the chair's tab.
 *
 * ## The seat is re-read under the lock, never substituted
 *
 * The verb chose the seat off a read made before this pass held the lock. So the key is re-checked against the
 * workspaces listed under the lock — the same id AND the same ref, never the chair's tab, never this pass's own — and
 * re-judged walled or cold. A seat that is gone ends the pass refused `HELD` with nothing else reached; one that is
 * there but no longer walled or cold is held with the reason the cold walk gave. Neither ever falls through to
 * another seat.
 *
 * `supervisor` runs the chair's whole half, keyed by the chair's session (`./resumeSeatChair.ts`).
 */
import { err, ok, type Result } from "#lib/result.js";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { planAppResume } from "../../../fleet/appResumePlan.js";
import type { FleetPort } from "../../../fleet/port.js";
import { crashLoopAction } from "../../../fleet/resumePlan.js";
import type { FleetResumeSeatKey } from "../../../fleet/resumePreview.js";
import type { PlanRegisterPort } from "../../../plans/port.js";
import type { CmuxHostReach, CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { ReseatWall } from "../../../sessions/reseat.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import { type AppResumeDeps, readLedgerRows, resumeAppSeat } from "./resumeApp.js";
import { workerKeepOutTab } from "./resumeChair.js";
import { type ColdWorker, coldRecorder, inspectColdWorkers } from "./resumeCold.js";
import { type FleetResumeRequest, openRegisteredPass } from "./resumeOpen.js";
import { type FleetResumeCompletion, finish, refusePass, refuseSeat } from "./resumePassState.js";
import { passDeps } from "./resumeRun.js";
import { readWalls } from "./resumeSeat.js";
import { resumeSupervisorSeat, type SeatPass, seatGoneRefusal } from "./resumeSeatChair.js";
import { entriesOf, resumeWorkers, targetsOf } from "./resumeWorkers.js";

/** One app worker, found again by its session AND its slug in the plan read under the lock. */
async function resumeAppWorkerSeat({
  pass,
  key,
}: {
  pass: SeatPass;
  key: Extract<FleetResumeSeatKey, { kind: "app" }>;
}): Promise<void> {
  const plan = planAppResume({ docOf: pass.app.docOf, ledger: pass.ledger, pin: pass.disposition });
  if (plan.kind === "unreadable") {
    refusePass({ refusal: plan.refusal, state: pass.state });
    return;
  }
  const target = plan.workers.targets.find((seat) => seat.sessionId === key.sessionId && seat.slug === key.slug);
  if (target === undefined) {
    const why = "no open app row names that session on that board row any more";
    refusePass({ refusal: seatGoneRefusal({ label: key.slug, why }), state: pass.state });
    return;
  }
  await resumeAppSeat({ deps: pass.app, state: pass.state, target });
}

/** The chair's tab, kept out of a worker's one-seat pass whatever the pin's own state — protection, never authority. */
function chairTabOf({ pass }: { pass: SeatPass }): CmuxWorkspaceSummary | undefined {
  const pin = pass.disposition.kind === "pin" ? pass.disposition.record : undefined;
  return workerKeepOutTab({ pin, workspaces: pass.workspaces });
}

/** The named tab, found again by its id AND its ref, never the chair's or this pass's own — else the pass refused. */
function refindTab({
  pass,
  key,
  chairId,
  ownWorkspaceId,
}: {
  pass: SeatPass;
  key: Extract<FleetResumeSeatKey, { kind: "cmux" }>;
  chairId: string | undefined;
  ownWorkspaceId: string | undefined;
}): CmuxWorkspaceSummary | undefined {
  const tab = pass.workspaces.find(
    (listed) => listed.workspaceId === key.workspaceId && listed.workspaceRef === key.workspaceRef,
  );
  if (tab === undefined) {
    const refusal = seatGoneRefusal({ label: key.workspaceRef, why: "cmux no longer lists that workspace" });
    refusePass({ refusal, state: pass.state });
    return undefined;
  }
  if (tab.workspaceId === chairId || tab.workspaceId === ownWorkspaceId) {
    const refusal = seatGoneRefusal({
      label: key.workspaceRef,
      why: "that tab is the supervisor's or this pass's own",
    });
    refusePass({ refusal, state: pass.state });
    return undefined;
  }
  return tab;
}

/**
 * A tab with no wall, walked as the pass walks the bare shells: its cold seat, or nothing once the walk recorded why
 * it is not one — a held line when the walk itself recorded no refusal for it.
 */
async function coldSeatOf({
  pass,
  deps,
  tab,
  chairId,
  walls,
}: {
  pass: SeatPass;
  deps: ReseatDeps;
  tab: CmuxWorkspaceSummary;
  chairId: string | undefined;
  walls: ReadonlyMap<string, ReseatWall>;
}): Promise<readonly ColdWorker[]> {
  const recorded = coldRecorder({ state: pass.state });
  await inspectColdWorkers({
    chairWorkspaceId: chairId,
    deps,
    focus: tab.workspaceId,
    observe: recorded.observe,
    rows: pass.rows,
    skip: [chairId, deps.ownWorkspaceId],
    walls,
    workspaces: pass.workspaces,
  });
  if (recorded.cold.length === 0 && !recorded.refused()) {
    const why = recorded.unresumed[0]?.why;
    const reason = why === undefined ? "" : ` — ${why}`;
    const message = `${tab.workspaceRef} is neither walled nor a cold seat to resume now${reason}`;
    const refusal = { code: "HELD", message, workspaceRef: tab.workspaceRef } as const;
    await refuseSeat({ phase: "held", refusal, role: "worker", sessionId: undefined, state: pass.state });
  }
  return recorded.cold;
}

/** Hold the named seat when it is crash-looping, saying no supervisor was asked; whether it was held. */
async function heldForLoop({
  pass,
  tab,
  title,
}: {
  pass: SeatPass;
  tab: CmuxWorkspaceSummary;
  title: string;
}): Promise<boolean> {
  const loop = pass.loops.get(tab.workspaceRef);
  if (loop === undefined) {
    return false;
  }
  const hold = crashLoopAction({ reseats: loop.reseats, role: "worker", title, workspaceRef: tab.workspaceRef });
  await refuseSeat({ phase: "held", refusal: hold.refusal, role: "worker", sessionId: undefined, state: pass.state });
  pass.state.lines.push(`${tab.workspaceRef}\ta one-seat pass asks no supervisor to investigate this loop`);
  return true;
}

/** One cmux worker: re-found, re-judged walled or cold, held when looping, else reseated alone. */
async function resumeCmuxWorkerSeat({
  pass,
  key,
}: {
  pass: SeatPass;
  key: Extract<FleetResumeSeatKey, { kind: "cmux" }>;
}): Promise<void> {
  const signedOut = new Map<string, string>();
  const deps = pass.reseat({ signedOut });
  const chairId = chairTabOf({ pass })?.workspaceId;
  const tab = refindTab({ chairId, key, ownWorkspaceId: deps.ownWorkspaceId, pass });
  if (tab === undefined) {
    return;
  }
  const walls = await readWalls({ deps, workspaces: [tab] });
  const isWalled = walls.has(tab.workspaceId);
  const cold = isWalled ? [] : await coldSeatOf({ chairId, deps, pass, tab, walls });
  if (!isWalled && cold.length === 0) {
    return;
  }
  const targets = targetsOf({ home: pass.request.home, rows: pass.rows, workspaces: [tab] });
  const title = targets[0] === undefined ? tab.workspaceRef : targets[0].title;
  if (await heldForLoop({ pass, tab, title })) {
    return;
  }
  const { state } = pass;
  const walled = isWalled ? [tab] : [];
  await resumeWorkers({
    accounts: pass.accounts,
    app: pass.app,
    chair: undefined,
    client: pass.client,
    deps,
    entries: entriesOf({ cold, walled, walls }),
    loops: new Map(),
    signedOut,
    state,
    targets,
  });
}

/**
 * Run one recovery attempt narrowed to one seat, chosen by the verb off a preview and re-read here under the lock.
 *
 * @param request the invocation
 * @param key the seat to reach, as the preview identified it
 * @param client the open cmux client
 * @param fleet where the recovery journal lives
 * @param port where the plan register is read
 * @param app the desktop app, the spawn and the board an app seat is resumed through
 * @returns how it ended and whether its finish was journalled, or why it could not start
 */
export async function runFleetResumeSeat({
  request,
  key,
  client,
  fleet,
  port,
  app,
}: {
  request: FleetResumeRequest;
  key: FleetResumeSeatKey;
  client: CmuxHostSurface & CmuxHostReach;
  fleet: FleetPort;
  port: PlanRegisterPort;
  app: AppResumeDeps;
}): Promise<Result<FleetResumeCompletion, string>> {
  const opened = await openRegisteredPass({ fleet, port, request });
  if (opened.isErr()) {
    return err(opened.error);
  }
  if (opened.value.kind === "refused") {
    return ok(opened.value.completion);
  }
  const { accounts, loops, names, state } = opened.value;
  const disposition = readSupervisorPinDisposition({ home: request.home });
  const listed = await client.listWorkspaces();
  if (listed.isErr()) {
    refusePass({ refusal: { code: "CMUX_ACCESS_DENIED", message: listed.error.message }, state });
    return ok(await finish({ accounts: names, state }));
  }
  const ledger = readLedgerRows({ home: request.home });
  const rows = ledger.isOk() ? ledger.value : [];
  const workspaces = listed.value;
  await resumeNamedSeat({
    key,
    pass: {
      accounts,
      app,
      client,
      disposition,
      ledger,
      loops,
      request,
      reseat: ({ signedOut }) => passDeps({ accounts, client, port, request, rows, signedOut, workspaces }),
      rows,
      state,
      workspaces,
    },
  });
  return ok(await finish({ accounts: names, state }));
}

/**
 * Reach the one named seat on an open pass, recording on it — the body {@link runFleetResumeSeat} runs between
 * opening and finishing the attempt.
 *
 * @param pass the open pass and everything it read under the lock
 * @param key the seat to reach, as the preview identified it
 */
export async function resumeNamedSeat({ pass, key }: { pass: SeatPass; key: FleetResumeSeatKey }): Promise<void> {
  if (key.kind === "supervisor") {
    await resumeSupervisorSeat({ pass, sessionId: key.sessionId });
  } else if (key.kind === "app") {
    await resumeAppWorkerSeat({ key, pass });
  } else {
    await resumeCmuxWorkerSeat({ key, pass });
  }
}
