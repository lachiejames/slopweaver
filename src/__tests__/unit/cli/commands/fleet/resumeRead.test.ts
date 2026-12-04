/**
 * `fleet resume --dry-run`'s read, over plain fakes wrapped in the SAME inert client and reseat deps production uses:
 * every case asserts the forecast exactly AND that nothing was typed, spawned, journalled or tripped.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ReseatDeps } from "../../../../../cli/commands/cmux/reseatPass.js";
import { readResumePreview } from "../../../../../cli/commands/fleet/resumeRead.js";
import { inertClient, inertReseatDeps } from "../../../../../cli/commands/fleet/resumeReadDeps.js";
import {
  chairWouldStand,
  type FleetResumeReadDeps,
  previewChairSeat,
} from "../../../../../cli/commands/fleet/resumeReadSeats.js";
import { workerSeats } from "../../../../../cli/commands/fleet/resumeReadWorkers.js";
import type { CmuxWorkspaceSummary } from "../../../../../cmux/client.js";
import type { AppResumeDocRead } from "../../../../../fleet/appResumePlan.js";
import { FleetErrors } from "../../../../../fleet/errors.js";
import type { FleetPort } from "../../../../../fleet/port.js";
import {
  type FleetResumePreviewAction,
  type FleetResumePreviewSeat,
  PREVIEW_LIMITATIONS,
} from "../../../../../fleet/resumePreview.js";
import { err, ok, unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { PlanRegisterPort } from "../../../../../plans/port.js";
import { foldSessions, type SessionEvent, type SessionItem } from "../../../../../sessions/session.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import { memoryFleetPort } from "../../../../fleetStoreFixture.js";
import { memoryPlanRegisterPort, unavailablePlanRegisterPort } from "../../../../planRegisterFixture.js";
import {
  CHAIR_ID,
  LOGGED_OUT as RESEAT_LOGGED_OUT,
  workspace as reseatTab,
  SEAT_ID,
} from "../cmux/reseatPass/fixtures.js";
import { world } from "../cmux/reseatPass/harness.js";
import type { WorldHarness } from "../cmux/reseatPass/harnessTypes.js";
import { fakeAppDeps, type ScriptedLook } from "./appResumeKit.js";
import { fakeClient, fakeDeps, makeHome, workspace } from "./fleetKit.js";

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const NOW = "2026-12-03T01:00:00.000Z";
const LOGGED_OUT = "│ > │\n  Not logged in · Please run /login";
const APP_ID = "6a1d3b2f-8e4c-4d9f-8b7a-2c3d4e5f6a71";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";

/** The ledger row an app worker's spawn recorded. */
function spawnedApp({ sessionId, slug }: { sessionId: string; slug: string }): SessionEvent {
  return {
    bootModel: { kind: "pinned", model: "opus" },
    branch: `acme/${slug.toLowerCase()}`,
    cwd: `/w/${slug.toLowerCase()}`,
    harness: "app",
    kind: "spawned",
    sessionId,
    sessionKey: slug,
    slug,
    surfaceRef: `app:${sessionId}`,
    tsIso: "2026-12-03T00:00:00.000Z",
    workspaceRef: `app:${sessionId}`,
  };
}

/** What every case reads back: the deps, and every effect the fakes saw. */
interface Rig {
  readonly deps: FleetResumeReadDeps;
  readonly sent: string[];
  readonly spawned: (readonly string[])[];
  readonly tripped: string[];
}

/** Read deps over fakes, each one wrapped exactly as production wraps the real ones. */
function rig({
  tabs,
  screens = {},
  fleet = memoryFleetPort(),
  port = memoryPlanRegisterPort(),
  rows = [],
  looks = new Map(),
  docs = new Map(),
  pin = { kind: "absent" },
  harness,
}: {
  tabs: readonly CmuxWorkspaceSummary[] | undefined;
  /** A reseat world whose tabs each run a `claude`; the kit's plain fakes, whose trees never read, by default. */
  harness?: WorldHarness;
  screens?: Readonly<Record<string, string>>;
  fleet?: FleetPort;
  port?: PlanRegisterPort;
  rows?: readonly SessionItem[];
  looks?: ReadonlyMap<string, ScriptedLook>;
  docs?: ReadonlyMap<string, AppResumeDocRead>;
  pin?: SupervisorPinDisposition;
}): Rig {
  const sent: string[] = [];
  const spawned: (readonly string[])[] = [];
  const tripped: string[] = [];
  const scripted = harness === undefined ? fakeClient({ screens, sent }) : harness.client;
  const base = tabs === undefined ? scripted : { ...scripted, listWorkspaces: () => Promise.resolve(ok(tabs)) };
  const client = inertClient({ client: base, tripped });
  const app = fakeAppDeps({ docs, looks, spawned });
  const reseatBase = (): ReseatDeps => {
    if (harness === undefined) {
      return { ...fakeDeps({ client: base, ownWorkspaceId: undefined }), client };
    }
    return { ...harness.deps, client };
  };
  const reseat = (): ReseatDeps => inertReseatDeps({ base: reseatBase(), tripped });
  return {
    deps: {
      app: { docOf: app.docOf, env: app.env, look: app.look },
      chairCaughtUp: () => Promise.resolve(false),
      client,
      fleet,
      home,
      nowIso: () => NOW,
      port,
      readConsole: () => ({ kind: "serving", port: 4321 }),
      readLedger: () => ok(rows),
      readPin: () => pin,
      reseat,
      sessionLive: () => false,
    } satisfies FleetResumeReadDeps,
    sent,
    spawned,
    tripped,
  };
}

/** Every effect the fakes saw, beside the journal: all four must stay empty for a read. */
async function effects({ rigged, fleet }: { rigged: Rig; fleet: FleetPort }): Promise<readonly unknown[]> {
  return [rigged.sent, rigged.spawned, rigged.tripped, unwrap(await fleet.readResumeJournal({ home })).events];
}

describe("readResumePreview", () => {
  it("forecasts two walled workers' relaunches on their own sessions and the missing pin, acting on nothing", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const rigged = rig({
      fleet,
      harness: world({
        journal,
        screens: new Map([
          ["ws-seat", RESEAT_LOGGED_OUT],
          ["ws-chair", RESEAT_LOGGED_OUT],
        ]),
      }),
      tabs: [reseatTab({ id: "ws-seat", ref: "workspace:4" }), reseatTab({ id: "ws-chair", ref: "workspace:1" })],
    });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.passRefusals).toEqual([
      {
        code: "NO_CHAIR_PIN",
        message: "no supervisor pin is recorded under this home, so there is no chair to resume",
      },
    ]);
    expect(preview.chair).toBe(undefined);
    expect(preview.workers.map((seat) => [seat.label, seat.action])).toEqual([
      ["workspace:1", { kind: "relaunch-walled", model: "fable", sessionId: CHAIR_ID, wall: { kind: "logged-out" } }],
      ["workspace:4", { kind: "relaunch-walled", model: "opus", sessionId: SEAT_ID, wall: { kind: "logged-out" } }],
    ]);
    expect(preview.limitations).toEqual(PREVIEW_LIMITATIONS);
    expect([journal, ...(await effects({ fleet, rigged }))]).toEqual([[], [], [], [], []]);
  });

  it("forecasts a worker whose process tree will not read as the pass's own CMUX_READ_FAILED refusal", async () => {
    const fleet = memoryFleetPort();
    const rigged = rig({ fleet, screens: { a: LOGGED_OUT }, tabs: [workspace({ id: "a" })] });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.workers.map((seat) => [seat.label, seat.action])).toEqual([
      [
        "workspace:a",
        {
          kind: "refuse",
          refusal: {
            code: "CMUX_READ_FAILED",
            message: expect.stringContaining("cmux could not read workspace:a's process tree"),
            workspaceRef: "workspace:a",
          },
        },
      ],
    ]);
    expect(await effects({ fleet, rigged })).toEqual([[], [], [], []]);
  });

  it("holds a crash-looping worker with no supervisor to ask, off the journal's own history", async () => {
    const fleet = memoryFleetPort();
    for (const [attemptId, atIso] of [
      ["att-1", "2026-12-03T00:10:00.000Z"],
      ["att-2", "2026-12-03T00:20:00.000Z"],
      ["att-3", "2026-12-03T00:30:00.000Z"],
    ] as const) {
      unwrap(
        await fleet.appendResumeEvent({
          event: {
            atIso,
            attemptId,
            kind: "seat",
            phase: "reseated",
            role: "worker",
            schemaVersion: 1,
            workspaceRef: "workspace:a",
          },
          home,
        }),
      );
    }
    const rigged = rig({ fleet, screens: { a: LOGGED_OUT }, tabs: [workspace({ id: "a" })] });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.workers[0]!.action).toEqual({
      investigation: "no-supervisor",
      kind: "hold",
      refusal: {
        code: "CRASH_LOOP",
        message: expect.stringContaining("relaunched 3 times in the last hour"),
        workspaceRef: "workspace:a",
      },
    });
    expect([rigged.sent, rigged.tripped, unwrap(await fleet.readResumeJournal({ home })).events.length]).toEqual([
      [],
      [],
      3,
    ]);
  });

  it("forecasts an absent app worker's exact spawn and leaves a running one, spawning neither", async () => {
    const fleet = memoryFleetPort();
    const rows = foldSessions({
      events: [
        spawnedApp({ sessionId: APP_ID, slug: "ABC-1" }),
        spawnedApp({ sessionId: OTHER_APP_ID, slug: "ABC-2" }),
      ],
    });
    const rigged = rig({
      docs: new Map<string, AppResumeDocRead>([
        ["ABC-1", { kind: "doc", priority: "p1", supervisor: false }],
        ["ABC-2", { kind: "doc", priority: "p2", supervisor: false }],
      ]),
      fleet,
      looks: new Map<string, ScriptedLook>([
        [APP_ID, "absent"],
        [OTHER_APP_ID, "running"],
      ]),
      rows,
      tabs: [],
    });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.workers.map((seat) => [seat.label, seat.selectors, seat.action])).toEqual([
      [
        `app:${APP_ID}`,
        ["ABC-1"],
        {
          argv: ["cmux", "spawn", "ABC-1", "--driver", "claude", "--model", "opus", "--home", home, "--harness", "app"],
          kind: "resume-app",
          lifecycle: "absent",
        },
      ],
      [`app:${OTHER_APP_ID}`, ["ABC-2"], { kind: "leave-app", lifecycle: "running" }],
    ]);
    expect(await effects({ fleet, rigged })).toEqual([[], [], [], []]);
  });

  it("forecasts a plan register that will not read as the pass's refusal, reading nothing past it", async () => {
    const fleet = memoryFleetPort();
    const rigged = rig({ fleet, port: unavailablePlanRegisterPort(), tabs: [workspace({ id: "a" })] });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.passRefusals.map((refusal) => refusal.code)).toEqual(["STORE_REFUSED"]);
    expect([preview.console, preview.workers]).toEqual([undefined, []]);
    expect(await effects({ fleet, rigged })).toEqual([[], [], [], []]);
  });

  it("forecasts a cmux that refuses its list as the pass's refusal, keeping the console's line", async () => {
    const fleet = memoryFleetPort();
    const rigged = rig({ fleet, tabs: undefined });
    const preview = unwrap(await readResumePreview({ deps: rigged.deps }));
    expect(preview.passRefusals.map((refusal) => refusal.code)).toEqual(["NO_CHAIR_PIN", "CMUX_ACCESS_DENIED"]);
    expect([preview.console, preview.workers]).toEqual([{ kind: "serving", port: 4321 }, []]);
  });

  it("fails on a recovery journal that will not read, as the real pass would not open on one", async () => {
    const outage = FleetErrors.storeUnavailable({ doing: "read the journal", reason: "a fixture refusal on read" });
    const fleet: FleetPort = { ...memoryFleetPort(), readResumeJournal: () => Promise.resolve(err(outage)) };
    const rigged = rig({ fleet, tabs: [] });
    const failure = unwrapErr(await readResumePreview({ deps: rigged.deps }));
    expect(failure.code).toBe("RESUME_JOURNAL_READ_FAILED");
    expect(failure.message).toContain("a fixture refusal on read");
  });
});

describe("workerSeats", () => {
  it("never reads the chair's tab as a worker, and plans the walled seat beside it, acting on nothing", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const tabs = [reseatTab({ id: "ws-seat", ref: "workspace:4" }), reseatTab({ id: "ws-chair", ref: "workspace:1" })];
    const rigged = rig({
      fleet,
      harness: world({
        journal,
        screens: new Map([
          ["ws-seat", RESEAT_LOGGED_OUT],
          ["ws-chair", RESEAT_LOGGED_OUT],
        ]),
      }),
      tabs,
    });
    const seats = await workerSeats({
      appTargets: [],
      chairStands: false,
      chairWorkspaceId: "ws-chair",
      deps: rigged.deps,
      loops: new Map(),
      read: rigged.deps.reseat({ rows: [], workspaces: tabs }),
      rows: [],
      walls: new Map([
        ["ws-seat", { kind: "logged-out" }],
        ["ws-chair", { kind: "logged-out" }],
      ]),
      workspaces: tabs,
    });
    expect(seats.workers.map((seat) => [seat.label, seat.action])).toEqual([
      ["workspace:4", { kind: "relaunch-walled", model: "opus", sessionId: SEAT_ID, wall: { kind: "logged-out" } }],
    ]);
    expect([seats.bareShells, seats.notes]).toEqual([[], []]);
    expect([journal, ...(await effects({ fleet, rigged }))]).toEqual([[], [], [], [], []]);
  });
});

/** The chair as the preview keys it, on session `s`. */
function chairOn({ action }: { action: FleetResumePreviewAction }): FleetResumePreviewSeat {
  return previewChairSeat({ action, sessionId: "s" });
}

describe("chairWouldStand", () => {
  it("counts a chair standing, relaunched or resumed as one a looping worker's supervisor would be asked", () => {
    expect([
      chairWouldStand({ chair: undefined }),
      chairWouldStand({ chair: chairOn({ action: { caughtUp: true, kind: "standing" } }) }),
      chairWouldStand({ chair: chairOn({ action: { kind: "resume-cold", model: "opus", sessionId: "s" } }) }),
      chairWouldStand({ chair: chairOn({ action: { kind: "refuse", refusal: { code: "HELD", message: "held" } } }) }),
    ]).toEqual([false, true, true, false]);
  });

  it("keys the chair by the session it holds, so a one-seat pass can refuse a chair that moved", () => {
    expect(chairOn({ action: { caughtUp: true, kind: "standing" } }).key).toEqual({
      kind: "supervisor",
      sessionId: "s",
    });
  });
});

describe("the inert wrappers", () => {
  it("record and refuse every cmux action, passing each read through", async () => {
    const tripped: string[] = [];
    const sent: string[] = [];
    const client = inertClient({ client: fakeClient({ screens: { a: "hello" }, sent }), tripped });
    const target = { workspaceId: "a" };
    const typed = await client.sendLine({ target, text: "go" });
    const read = await client.readScreen({ target });
    expect([typed.isErr(), unwrap(read), sent, tripped]).toEqual([true, "hello", [], ["cmux sendLine"]]);
  });

  it("record and refuse a stop, a lock, a route and a boot slot", async () => {
    const tripped: string[] = [];
    const deps = inertReseatDeps({ base: fakeDeps({ client: fakeClient({}), ownWorkspaceId: undefined }), tripped });
    const stopped = await deps.stop({ pid: 4242 });
    const locked = deps.acquireReseatLock({ workspaceId: "a" });
    await deps.awaitBootSlot();
    expect([stopped, locked.isErr(), deps.dryRun, tripped]).toEqual([
      false,
      true,
      true,
      ["stop pid 4242", "reseat lock on a", "boot slot"],
    ]);
  });
});
