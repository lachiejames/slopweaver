/**
 * A scripted supervisor chair for driving a Recovery pass or one chair restart with plain functions: each plan's
 * chair behaves as a case names, over the fake app's own session list (`recoveryPassFixture.ts`). No mocks — every
 * effect is a function that records what it was asked.
 */
import { FleetErrors } from "../../../fleet/errors.js";
import type { RecoveryChairReading, RecoveryChairRunLook, RecoveryPinLook } from "../../../fleet/recoveryChair.js";
import { type RecoveryChairOpenFailure, RecoveryChairOpenFailures } from "../../../fleet/recoveryChairOpenFailure.js";
import type { RecoveryVendor } from "../../../fleet/recoveryCheck.js";
import type { RecoveryChairDeps } from "../../../fleet/recoveryPassDeps.js";
import { err, ok } from "../../../lib/result.js";
import type { AppSessionSnapshot } from "../../../sessionHarness/appProtocol.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { AppPinCmuxGate } from "../../../supervisor/appPinCmuxGate.js";
import type { FakeApp } from "./recoveryPassFixture.js";

/**
 * What a chair the press opens on one plan does: `takes-pin-then-ends` takes the pin and is already failed;
 * `unrecorded` runs and takes the pin while the spawn exits 0 reporting no chair, its ledger row lost, and
 * `unrecorded-nonzero` the same with a non-zero exit; `unrecorded-app-gone` reports no chair and the app stops
 * answering; `deferred-app-gone` is a spawn the backoff deferred, after which the app stops answering. Four keep
 * their card running while their RUN says they stopped trying: `asks-owner` recorded a question (a refused takeover's
 * shape), `abandons` ended its cycle, `closes-row` already wrote its own `closed`, and `asks-owner-unclosable` asked
 * and the app will not answer a close of its card. `asks-owner-then-closes-row` asked, then wrote its own `closed`
 * once its run had been read the first time, so while its card was being closed.
 */
export type ChairBehaviour =
  | "takes-pin"
  | "takes-pin-then-ends"
  | "refused"
  | "ends"
  | "silent"
  | "unrecorded"
  | "unrecorded-nonzero"
  | "unrecorded-app-gone"
  | "deferred-app-gone"
  | "asks-owner"
  | "abandons"
  | "closes-row"
  | "asks-owner-unclosable"
  | "asks-owner-then-closes-row";

/** What each run-reporting behaviour's run says once its chair opens. */
const RUN_LOOKS: Readonly<Partial<Record<ChairBehaviour, RecoveryChairRunLook>>> = {
  abandons: { kind: "ended" },
  "asks-owner": { kind: "asked-owner" },
  "asks-owner-then-closes-row": { kind: "asked-owner" },
  "asks-owner-unclosable": { kind: "asked-owner" },
  "closes-row": { kind: "row-closed" },
};

/** The scripted chair and what it saw. */
export interface FakeChair {
  readonly chair: RecoveryChairDeps;
  /** What each app pin gate the press asked before opening an app chair said, in order. */
  readonly pinGates: string[];
  /** The plan of every chair opened, in order. */
  readonly opened: string[];
  /** The slug of every doc whose row was closed, with why. */
  readonly retired: string[];
}

/** What a scripted deferred spawn says, as `cmux spawn`'s own exit-4 reason reads. */
export const DEFERRED_REASON =
  "the spawn backoff deferred the successor (exit 4) — nothing booted; re-run once it opens: held";

/** What a scripted non-zero spawn whose chair opened says. */
const NONZERO_REASON = "the successor did not boot cleanly (exit 1): the pickup was not proven submitted";

/** The behaviours whose chair takes the pin once it opens. */
const TAKES_PIN: ReadonlySet<ChairBehaviour> = new Set([
  "takes-pin",
  "takes-pin-then-ends",
  "unrecorded",
  "unrecorded-nonzero",
]);

/** The behaviours after whose spawn the app stops answering. */
const APP_GOES: ReadonlySet<ChairBehaviour> = new Set(["unrecorded-app-gone", "deferred-app-gone"]);

/** A chair the app lists under its doc's slug, already failed when it `ends`. */
function chairSession({
  ends,
  sessionId,
  slug,
  vendor,
}: {
  ends: boolean;
  sessionId: string;
  slug: string;
  vendor: RecoveryVendor;
}): AppSessionSnapshot {
  return {
    directory: "/repo",
    handle: `app:${sessionId}`,
    ledgerKey: slug,
    openedAtIso: "2026-11-25T10:01:00.000Z",
    sessionId,
    state: ends ? "failed" : "running",
    title: "Supervisor",
    vendor,
  };
}

/**
 * What a scripted spawn reports when it reports no chair, and whether its chair opened first (its ledger row lost).
 *
 * @param behaviour what the chair on this plan does
 * @param alias the plan, named in a refusal
 * @param slug the doc the spawn was seated from
 * @returns the failure and whether a chair opened before it, or undefined when the spawn reports its chair
 */
function scriptedFailure({
  behaviour,
  alias,
  slug,
}: {
  behaviour: ChairBehaviour;
  alias: string;
  slug: string;
}): { readonly failure: RecoveryChairOpenFailure; readonly opensFirst: boolean } | undefined {
  const failures = RecoveryChairOpenFailures;
  switch (behaviour) {
    case "refused":
      return {
        failure: failures.spawnExitedNonzero({ exitCode: 1, reason: `the spawn refused ${alias}`, slug }),
        opensFirst: false,
      };
    case "deferred-app-gone":
      return { failure: failures.spawnDeferred({ reason: DEFERRED_REASON, slug }), opensFirst: false };
    case "unrecorded-app-gone":
      return { failure: failures.spawnExitedZeroUnrecorded({ slug }), opensFirst: false };
    case "unrecorded":
      return { failure: failures.spawnExitedZeroUnrecorded({ slug }), opensFirst: true };
    case "unrecorded-nonzero":
      return { failure: failures.spawnExitedNonzero({ exitCode: 1, reason: NONZERO_REASON, slug }), opensFirst: true };
    case "abandons":
    case "asks-owner":
    case "asks-owner-then-closes-row":
    case "asks-owner-unclosable":
    case "closes-row":
    case "ends":
    case "silent":
    case "takes-pin":
    case "takes-pin-then-ends":
      return undefined;
    default: {
      const unreachable: never = behaviour;
      return unreachable;
    }
  }
}

/** What one fake chair's opens change: the pin, each successor's run, and which run closes itself on its next read. */
interface ScriptedWorld {
  pin: RecoveryPinLook;
  readonly runs: Map<string, RecoveryChairRunLook>;
  readonly closesAfterFirstRead: Set<string>;
}

/** What a chair whose card is now listed does to the world, as its behaviour names. */
function scriptOpened({
  app,
  behaviour,
  sessionId,
  slug,
  world,
}: {
  app: FakeApp;
  behaviour: ChairBehaviour;
  sessionId: string;
  slug: string;
  world: ScriptedWorld;
}): void {
  if (TAKES_PIN.has(behaviour)) {
    world.pin = { appSessionId: sessionId, kind: "app" };
  }
  const runLook = RUN_LOOKS[behaviour];
  if (runLook !== undefined) {
    world.runs.set(slug, runLook);
  }
  if (behaviour === "asks-owner-unclosable") {
    app.unclosable.add(sessionId);
  }
  if (behaviour === "asks-owner-then-closes-row") {
    world.closesAfterFirstRead.add(slug);
  }
}

/** A successor's run as the press reads it; one that closes itself does so once it has been read the first time. */
function runOf({ slug, world }: { slug: string; world: ScriptedWorld }): RecoveryChairRunLook {
  const look = world.runs.get(slug);
  if (look === undefined) {
    return { kind: "open" };
  }
  if (world.closesAfterFirstRead.delete(slug)) {
    world.runs.set(slug, { kind: "row-closed" });
  }
  return look;
}

/** The chair's open, behaving as `opens` scripts each plan, recording each alias it was asked to open. */
function scriptedOpen({
  app,
  opened,
  opens,
  world,
}: {
  app: FakeApp;
  opened: string[];
  opens: Readonly<Record<string, ChairBehaviour>>;
  world: ScriptedWorld;
}): RecoveryChairDeps["open"] {
  return async ({ candidate }) => {
    opened.push(candidate.alias);
    const slug = `fresh-supervisor-handoff-${String(opened.length + 9040)}`;
    const behaviour = opens[candidate.alias]!;
    const scripted = scriptedFailure({ alias: candidate.alias, behaviour, slug });
    if (APP_GOES.has(behaviour)) {
      app.listing.fails = true;
    }
    if (scripted?.opensFirst === false) {
      return err(scripted.failure);
    }
    const sessionId = `chair-${String(opened.length)}`;
    const ends = behaviour === "ends" || behaviour === "takes-pin-then-ends";
    app.sessions.push(chairSession({ ends, sessionId, slug, vendor: candidate.vendor }));
    scriptOpened({ app, behaviour, sessionId, slug, world });
    if (scripted !== undefined) {
      return err(scripted.failure);
    }
    return ok({ sessionId, slug });
  };
}

/**
 * A chair read as `reading`, whose opens behave as scripted per plan, over the fake app's own session list.
 *
 * @param app the fake app the chair's sessions appear in
 * @param reading what the press reads of the supervisor
 * @param later what every read after the first says instead, when the supervisor changes during the pass
 * @param opens what a chair opened on each plan does, by alias
 * @param retireFailure the row write's refusal every close answers with, when closing a doc's row fails
 * @param pinGate the app pin's gate over a tokenless read of cmux; letting the pin go on with nothing pinned unless a
 *   case names a read that did not answer
 * @param pinRecord the pin record the gate is judged beside; absent unless a case names one
 * @returns the chair and what it records
 */
export function fakeChair({
  app,
  reading,
  later,
  opens = {},
  retireFailure,
  pinGate = { kind: "may-pin", pinnedWorkspaceRefs: [] },
  pinRecord = { kind: "absent" },
}: {
  app: FakeApp;
  reading: RecoveryChairReading;
  later?: RecoveryChairReading;
  opens?: Readonly<Record<string, ChairBehaviour>>;
  retireFailure?: string;
  pinGate?: AppPinCmuxGate;
  pinRecord?: SupervisorPinDisposition;
}): FakeChair {
  const opened: string[] = [];
  const retired: string[] = [];
  const pinGates: string[] = [];
  let reads = 0;
  const world: ScriptedWorld = { closesAfterFirstRead: new Set(), pin: { kind: "none" }, runs: new Map() };
  const chair: RecoveryChairDeps = {
    appPinGate: async () => {
      pinGates.push(pinGate.kind);
      return { disposition: pinRecord, gate: pinGate };
    },
    open: scriptedOpen({ app, opened, opens, world }),
    pin: () => world.pin,
    read: async () => {
      reads += 1;
      return reads > 1 && later !== undefined ? later : reading;
    },
    retire: ({ slug, why }) => {
      retired.push(`${slug}: ${why}`);
      if (retireFailure !== undefined) {
        return err(FleetErrors.chairRetireFailed({ detail: retireFailure, slug }));
      }
      return ok(undefined);
    },
    run: ({ slug }) => runOf({ slug, world }),
  };
  return { chair, opened, pinGates, retired };
}
