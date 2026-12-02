/**
 * The app half of a recovery pass (`./resumeRun.ts`): the seats the desktop app hosts — an app chair first, then each
 * app worker in the same board order as the cmux ones (`./resumeWorkers.ts`). What to do with each is decided in
 * `../../../fleet/appResumePlan.ts`; this file asks the app, runs the spawn and journals.
 *
 * ## Resumed through the spawn, never typed into
 *
 * An app seat has no tab to type a line into, so it comes back the one way an app seat is reseated anywhere:
 * `cmux spawn <slug> --harness app`, which continues the session the slug's open app row records, in a card the
 * owner can see (AGENTS.md rule 2). The spawn re-checks the app itself and refuses a session it still runs, so a
 * seat that came back between this pass's look and its spawn is never doubled.
 *
 * ## Journalled before and after, under its own name
 *
 * Each app seat the pass acts on is journalled `recovering` before the spawn and `reseated`, `refused` or `held`
 * after, as an `app-seat` line naming the app session and the slug — never a workspace ref it does not have
 * (`../../../fleet/journal.ts`). A spawn that fails is recorded with what the child said; the seat's ledger row is
 * never touched here, so it stays open and the next attempt finds it again. A chair the spawn resumed is not nudged:
 * the spawn boots it on its own doc, and the pass does not wait on it.
 */
import { join } from "node:path";

import { installedTreeRoot } from "#lib/pluginRoot.js";
import type { Result } from "#lib/result.js";

import {
  type AppResumeDocLookup,
  type AppResumePlan,
  appResumeSpawnArgv,
  appSeatAction,
  appSeatLabel,
  planAppResume,
} from "../../../fleet/appResumePlan.js";
import type { FleetRefusal } from "../../../fleet/refusals.js";
import type { FleetAppResumeTarget } from "../../../fleet/resumePlan.js";
import { effectivePriority } from "../../../handover/rowKind.js";
import { isSafeSlug } from "../../../handover/runStore.js";
import { readExactDoc } from "../../../handover/store.js";
import { readAppLifecycle } from "../../../sessionHarness/appHarness.js";
import type { AppLifecycle } from "../../../sessionHarness/appLifecycle.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { foldSessions, parseSessionLog, type SessionItem } from "../../../sessions/session.js";
import { readSessionLogTextChecked } from "../../../sessions/sessionStore.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { type ChildOutcome, describeChildOutcome } from "../../../supervisor/scratch/childOutcome.js";
import { EXIT_DEFERRED, EXIT_OK } from "../../exitCodes.js";
import { runBoundedChild } from "../supervisor/scratchChild.js";
import { journal, nowIso, type PassState, refusePass } from "./resumePassState.js";

/** One app spawn's budget: the same five minutes `handover wake` gives one `cmux spawn` (`../handover/wakeDueRow.ts`). */
const APP_RESUME_SPAWN_TIMEOUT_MS = 300_000;

/** What the app half acts through — the app, the spawn and the board — so a test drives it with plain fakes. */
export interface AppResumeDeps {
  /** Ask the app where one session stands. */
  readonly look: (options: {
    readonly sessionId: string;
  }) => Promise<Result<AppLifecycle, { readonly message: string }>>;
  /** Run one `slopweaver` child with this argv, bounded. */
  readonly runChild: (options: { readonly argv: readonly string[] }) => Promise<ChildOutcome>;
  /** The environment the spawn inherits, read for the Fable override the spawn's own gate reads. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly docOf: AppResumeDocLookup;
}

/**
 * The board lookup over one home's handover directory: a LIVE doc only, an archived or missing one none.
 *
 * @param home the state home the board lives under
 * @returns the lookup
 */
function boardDocOf({ home }: { home: string }): AppResumeDocLookup {
  const handoverDir = stateHomePaths({ home }).handovers;
  return ({ slug }) => {
    if (!isSafeSlug({ slug })) {
      return { kind: "unreadable", why: `${slug} is not a slug the board can open` };
    }
    const found = readExactDoc({ handoverDir, slug });
    if (found.isErr()) {
      return { kind: "unreadable", why: found.error.message };
    }
    if (found.value === undefined || found.value.archived) {
      return { kind: "none" };
    }
    const { doc } = found.value;
    return {
      kind: "doc",
      priority: effectivePriority({ declared: doc.priority, kind: doc.kind }),
      supervisor: doc.role === "supervisor",
    };
  };
}

/**
 * The production deps: the app's socket, a bounded child of the installed launcher, this process's environment and
 * the home's board.
 *
 * @param home the state home the pass runs under
 * @returns the deps `fleet resume` acts through outside a test
 */
export function appResumeProductionDeps({ home }: { home: string }): AppResumeDeps {
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  const bin = join(installedTreeRoot({ importMetaUrl: import.meta.url }), "bin", "slopweaver");
  return {
    docOf: boardDocOf({ home }),
    env: process.env,
    look: ({ sessionId }) => readAppLifecycle({ sessionId, transport }),
    runChild: ({ argv }) => runBoundedChild({ argv, bin, timeoutMs: APP_RESUME_SPAWN_TIMEOUT_MS }),
  };
}

/** Journal one app seat's phase. */
async function journalAppSeat({
  state,
  target,
  phase,
  refusal,
}: {
  state: PassState;
  target: FleetAppResumeTarget;
  phase: "recovering" | "reseated" | "refused" | "held";
  refusal: FleetRefusal | undefined;
}): Promise<void> {
  await journal({
    event: {
      appSessionId: target.sessionId,
      atIso: nowIso(),
      attemptId: state.attemptId,
      kind: "app-seat",
      phase,
      role: target.role,
      schemaVersion: 1,
      slug: target.slug,
      ...(refusal === undefined ? {} : { refusal }),
    },
    state,
  });
}

/** Record one refusal against an app seat: kept for the finish line, printed, journalled. */
async function refuseAppSeat({
  state,
  target,
  refusal,
  phase,
}: {
  state: PassState;
  target: FleetAppResumeTarget;
  refusal: FleetRefusal;
  phase: "refused" | "held";
}): Promise<void> {
  state.refusals.push(refusal);
  state.lines.push(`${appSeatLabel({ target })}\t${phase} ${refusal.code} — ${refusal.message}`);
  await journalAppSeat({ phase, refusal, state, target });
}

/**
 * The hold for an app seat the desktop app would not answer for, shared by the pass and its preview.
 *
 * @param target the app seat
 * @param why what the app's lifecycle read said
 * @returns the `APP_SEAT_UNREADABLE` refusal
 */
export function appUnreadableRefusal({ target, why }: { target: FleetAppResumeTarget; why: string }): FleetRefusal {
  const message = `${appSeatLabel({ target })} (${target.slug}): the desktop app did not answer for it (${why}), so it was left as it stood`;
  return { code: "APP_SEAT_UNREADABLE", message };
}

/** How one app seat ended in this pass. */
export type AppSeatOutcome = "live" | "resumed" | "held" | "refused";

/** Journal how the spawn that resumed one app seat ended. */
async function recordSpawn({
  state,
  target,
  outcome,
}: {
  state: PassState;
  target: FleetAppResumeTarget;
  outcome: ChildOutcome;
}): Promise<AppSeatOutcome> {
  const label = appSeatLabel({ target });
  if (outcome.kind === "exited" && outcome.exitCode === EXIT_OK) {
    await journalAppSeat({ phase: "reseated", refusal: undefined, state, target });
    state.lines.push(`${label}\t${target.slug} resumed in the desktop app`);
    return "resumed";
  }
  if (outcome.kind === "exited" && outcome.exitCode === EXIT_DEFERRED) {
    const message = `${label} (${target.slug}): the spawn backoff deferred it (exit 4) — nothing booted, and the next attempt tries again`;
    await refuseAppSeat({ phase: "held", refusal: { code: "HELD", message }, state, target });
    return "held";
  }
  const message = `${label} (${target.slug}): cmux spawn --harness app ended ${describeChildOutcome({ outcome })}; its ledger row is left open for the next attempt`;
  await refuseAppSeat({ phase: "refused", refusal: { code: "APP_RESUME_FAILED", message }, state, target });
  return "refused";
}

/**
 * Bring one app seat back: leave a live one, hold one the app would not answer for, and resume one the app no longer
 * runs through `cmux spawn <slug> --harness app` — journalled before and after.
 *
 * @param state the pass to record on
 * @param deps the app, the spawn and the board
 * @param target the app seat
 * @returns how it ended
 */
export async function resumeAppSeat({
  state,
  deps,
  target,
}: {
  state: PassState;
  deps: AppResumeDeps;
  target: FleetAppResumeTarget;
}): Promise<AppSeatOutcome> {
  const label = appSeatLabel({ target });
  const action = appSeatAction({ look: await deps.look({ sessionId: target.sessionId }) });
  if (action.kind === "hold") {
    await refuseAppSeat({ phase: "held", refusal: appUnreadableRefusal({ target, why: action.why }), state, target });
    return "held";
  }
  if (action.kind === "leave") {
    state.lines.push(`${label}\t${target.slug} is ${action.lifecycle} in the desktop app — left alone`);
    return "live";
  }
  const argv = appResumeSpawnArgv({ env: deps.env, home: state.home, target });
  if (argv.isErr()) {
    await refuseAppSeat({ phase: "refused", refusal: argv.error, state, target });
    return "refused";
  }
  await journalAppSeat({ phase: "recovering", refusal: undefined, state, target });
  return recordSpawn({ outcome: await deps.runChild({ argv: argv.value }), state, target });
}

/**
 * One app worker, in its place in the board order: held, journalled, when an earlier relaunch failed after its stop,
 * exactly as a cold cmux seat is; resumed otherwise.
 *
 * @param state the pass to record on
 * @param deps the app, the spawn and the board
 * @param target the app worker
 */
export async function resumeAppWorker({
  state,
  deps,
  target,
}: {
  state: PassState;
  deps: AppResumeDeps;
  target: FleetAppResumeTarget;
}): Promise<void> {
  if (state.deferred) {
    const message = `${appSeatLabel({ target })} (${target.slug}): an earlier relaunch failed after its stop, so this app seat waits for the next attempt`;
    await refuseAppSeat({ phase: "held", refusal: { code: "HELD", message }, state, target });
    return;
  }
  await resumeAppSeat({ deps, state, target });
}

/**
 * The app half's first step, before any worker: say what it could not read, name every open app row it passes over,
 * and bring an app chair back — or record why the pin's app session matched no row.
 *
 * @param state the pass to record on
 * @param deps the app, the spawn and the board
 * @param plan the app half, planned off one strict ledger read
 * @returns the app workers to recover in board order beside the cmux ones
 */
export async function resumeAppChair({
  state,
  deps,
  plan,
}: {
  state: PassState;
  deps: AppResumeDeps;
  plan: AppResumePlan;
}): Promise<readonly FleetAppResumeTarget[]> {
  if (plan.kind === "unreadable") {
    refusePass({ refusal: plan.refusal, state });
    return [];
  }
  for (const passed of plan.workers.passedOver) {
    state.lines.push(`${passed.slug}\tapp seat not resumed — ${passed.why}`);
  }
  if (plan.chair.kind === "unmatched") {
    refusePass({ refusal: plan.chair.refusal, state });
  } else if (plan.chair.kind === "target") {
    await resumeAppSeat({ deps, state, target: plan.chair.target });
  }
  return plan.workers.targets;
}

/**
 * The session ledger, read STRICTLY and folded to its rows — the one read both halves of a pass, and its preview,
 * plan from.
 *
 * @param home the state home whose ledger is read
 * @returns every row, or why the ledger would not read
 */
export function readLedgerRows({ home }: { home: string }): Result<readonly SessionItem[]> {
  return readSessionLogTextChecked({ home }).map((text) => foldSessions({ events: parseSessionLog({ text }).events }));
}

/**
 * The app half off ONE strict ledger read: a ledger that will not read leaves the cmux half with no rows, as it
 * always has, and touches no app seat at all.
 *
 * @param state the pass to record on
 * @param deps the app, the spawn and the board
 * @param disposition the supervisor pin as the strict read found it, for an app chair
 * @returns the ledger's rows for the cmux half, and the app workers to recover beside the cmux ones
 */
export async function resumeAppHalf({
  state,
  deps,
  disposition,
}: {
  state: PassState;
  deps: AppResumeDeps;
  disposition: SupervisorPinDisposition;
}): Promise<{ readonly rows: readonly SessionItem[]; readonly targets: readonly FleetAppResumeTarget[] }> {
  const ledger = readLedgerRows({ home: state.home });
  const plan = planAppResume({ docOf: deps.docOf, ledger, pin: disposition });
  const targets = await resumeAppChair({ deps, plan, state });
  if (ledger.isErr()) {
    return { rows: [], targets };
  }
  return { rows: ledger.value, targets };
}
