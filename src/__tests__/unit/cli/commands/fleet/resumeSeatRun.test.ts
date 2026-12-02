/**
 * `fleet resume <seat>`'s body over an open pass: it reaches the ONE seat it was named and nothing beside it, refuses a
 * seat no longer there rather than reaching another, and holds a looping one without asking any supervisor. The cmux
 * cases run over the reseat pass's own fake world, where every tab runs a `claude` and every effect is journalled.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ReseatDeps } from "../../../../../cli/commands/cmux/reseatPass.js";
import type { AppResumeDeps } from "../../../../../cli/commands/fleet/resumeApp.js";
import type { SeatPass } from "../../../../../cli/commands/fleet/resumeSeatChair.js";
import { resumeNamedSeat } from "../../../../../cli/commands/fleet/resumeSeatRun.js";
import type { CmuxClient, CmuxWorkspaceSummary } from "../../../../../cmux/client.js";
import { reachSession } from "../../../../../cmux/reach.js";
import type { AppResumeDocRead } from "../../../../../fleet/appResumePlan.js";
import type { FleetCrashLoop } from "../../../../../fleet/crashLoop.js";
import type { FleetPort } from "../../../../../fleet/port.js";
import type { FleetResumeSeatKey } from "../../../../../fleet/resumePreview.js";
import { ok, unwrap } from "../../../../../lib/result.js";
import type { CmuxHostReach } from "../../../../../sessionHarness/cmuxHost.js";
import { foldSessions, type SessionEvent } from "../../../../../sessions/session.js";
import { WORKER_NUDGE_LINE } from "../../../../../transcripts/fleetNudge.js";
import { memoryFleetPort } from "../../../../fleetStoreFixture.js";
import { LOGGED_OUT, workspace as reseatTab } from "../cmux/reseatPass/fixtures.js";
import { world } from "../cmux/reseatPass/harness.js";
import type { WorldHarness } from "../cmux/reseatPass/harnessTypes.js";
import { fakeAppDeps, noAppDeps, type ScriptedLook } from "./appResumeKit.js";
import { makeHome, passState } from "./fleetKit.js";

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const APP_ID = "6a1d3b2f-8e4c-4d9f-8b7a-2c3d4e5f6a71";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const CHAIR_ID = "3c2b1a0f-6e5d-4c4b-8a39-281706f5e4d3";
const MOVED_CHAIR_ID = "9e8d7c6b-5a49-4382-a716-05f4e3d2c1b0";

/** The two signed-out tabs every cmux case lists: the one it names, and one it must never reach. */
const NAMED = reseatTab({ id: "ws-seat", ref: "workspace:4" });
const BESIDE = reseatTab({ id: "ws-chair", ref: "workspace:1" });
const NAMED_KEY: FleetResumeSeatKey = { kind: "cmux", workspaceId: "ws-seat", workspaceRef: "workspace:4" };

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

/** An open pass over the reseat world, with no pin, no plan and no app seat unless a case names them. */
function cmuxPass({
  fleet,
  journal,
  loops = new Map(),
  workspaces = [NAMED, BESIDE],
}: {
  fleet: FleetPort;
  journal: string[];
  loops?: ReadonlyMap<string, FleetCrashLoop>;
  workspaces?: readonly CmuxWorkspaceSummary[];
}): SeatPass {
  const harness = world({
    journal,
    screens: new Map([
      ["ws-seat", LOGGED_OUT],
      ["ws-chair", LOGGED_OUT],
    ]),
  });
  const client = seatClient({ harness, journal, workspaces });
  const reseat = (): ReseatDeps => ({ ...harness.deps, client });
  return appPass({ app: noAppDeps(), client, fleet, loops, reseat, rows: [], workspaces });
}

/**
 * The world's client listing `workspaces`, reaching a session with the real reach over it, and showing a relaunched
 * tab signed in: once a line was typed into it, its screen is a bare prompt.
 */
function seatClient({
  harness,
  journal,
  workspaces,
}: {
  harness: WorldHarness;
  journal: readonly string[];
  workspaces: readonly CmuxWorkspaceSummary[];
}): CmuxClient & CmuxHostReach {
  const surface: CmuxClient = {
    ...harness.client,
    listWorkspaces: () => Promise.resolve(ok(workspaces)),
    readScreen: (options) => {
      if (journal.some((effect) => effect.startsWith(`send ${options.target.workspaceId}:`))) {
        return Promise.resolve(ok("> "));
      }
      return harness.client.readScreen(options);
    },
  };
  return {
    ...surface,
    reachSession: ({ target, text, waits }) => reachSession({ client: surface, interrupt: false, target, text, waits }),
  };
}

/** The pass's fixed fields around what a case varies. */
function appPass({
  app,
  client,
  fleet,
  loops = new Map(),
  reseat,
  rows,
  workspaces = [],
}: {
  app: AppResumeDeps;
  client: SeatPass["client"];
  fleet: FleetPort;
  loops?: ReadonlyMap<string, FleetCrashLoop>;
  reseat: SeatPass["reseat"];
  rows: SeatPass["rows"];
  workspaces?: readonly CmuxWorkspaceSummary[];
}): SeatPass {
  return {
    accounts: [],
    app,
    client,
    disposition: { kind: "absent" },
    ledger: ok(rows),
    loops,
    request: { bootPaceSeconds: 1, episodeId: "ep-1", home, reorientSeconds: 1 },
    reseat,
    rows,
    state: passState({ fleet, home }),
    workspaces,
  };
}

/** Each journalled seat event as `ref phase`, the order the pass wrote them. */
async function seatEvents({ fleet }: { fleet: FleetPort }): Promise<readonly string[]> {
  return unwrap(await fleet.readResumeJournal({ home })).events.map((event) =>
    "workspaceRef" in event && "phase" in event ? `${event.workspaceRef} ${event.phase}` : event.kind,
  );
}

describe("resumeNamedSeat over a cmux worker", () => {
  it("relaunches the named walled worker alone, typing into and stopping nothing beside it", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const pass = cmuxPass({ fleet, journal });
    await resumeNamedSeat({ key: NAMED_KEY, pass });
    expect(journal.map((effect) => effect.split(":")[0])).toEqual([
      "route ws-seat",
      "boot-slot",
      "stop 393",
      "send ws-seat",
      "send ws-seat",
    ]);
    expect(journal.at(-1)).toBe(`send ws-seat: ${WORKER_NUDGE_LINE}`);
    expect(await seatEvents({ fleet })).toEqual(["workspace:4 recovering", "workspace:4 reseated"]);
    expect([pass.state.passRefusal, pass.state.refusals]).toEqual([undefined, []]);
  });

  it("refuses HELD on a seat cmux no longer lists, reaching no other seat in its place", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const pass = cmuxPass({ fleet, journal, workspaces: [BESIDE] });
    await resumeNamedSeat({ key: NAMED_KEY, pass });
    expect(pass.state.passRefusal).toEqual({
      code: "HELD",
      message:
        "workspace:4 was chosen for a one-seat resume, but cmux no longer lists that workspace — nothing was resumed in its place",
    });
    expect([journal, await seatEvents({ fleet })]).toEqual([[], []]);
  });

  it("refuses HELD on a ref cmux now gives another workspace, rather than reaching that one", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const pass = cmuxPass({ fleet, journal, workspaces: [{ ...BESIDE, workspaceRef: "workspace:4" }] });
    await resumeNamedSeat({ key: NAMED_KEY, pass });
    expect(pass.state.refusals.map((refusal) => refusal.code)).toEqual(["HELD"]);
    expect([journal, await seatEvents({ fleet })]).toEqual([[], []]);
  });

  it("holds a crash-looping named worker, saying no supervisor was asked, and stops nothing", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const loops = new Map([
      ["workspace:4", { reseats: 3, sinceIso: "2026-12-03T00:00:00.000Z", workspaceRef: "workspace:4" }],
    ]);
    const pass = cmuxPass({ fleet, journal, loops });
    await resumeNamedSeat({ key: NAMED_KEY, pass });
    expect(pass.state.refusals.map((refusal) => refusal.code)).toEqual(["CRASH_LOOP"]);
    expect(pass.state.lines.at(-1)).toBe("workspace:4\ta one-seat pass asks no supervisor to investigate this loop");
    expect([journal, await seatEvents({ fleet })]).toEqual([[], ["workspace:4 held"]]);
  });
});

describe("resumeNamedSeat over the chair or an app worker", () => {
  it("refuses the chair named with no pin recorded, reaching nothing", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const pass = cmuxPass({ fleet, journal });
    await resumeNamedSeat({ key: { kind: "supervisor", sessionId: CHAIR_ID }, pass });
    expect(pass.state.refusals.map((refusal) => refusal.code)).toEqual(["NO_CHAIR_PIN"]);
    expect([journal, await seatEvents({ fleet })]).toEqual([[], []]);
  });

  it("refuses HELD on a pin that moved to another session since the preview, never reaching the new chair", async () => {
    const fleet = memoryFleetPort();
    const journal: string[] = [];
    const record = {
      pinnedAtIso: "2026-12-03T00:00:00.000Z",
      session: { host: "claude-code", id: MOVED_CHAIR_ID },
      workspaceId: "ws-chair",
      workspaceRef: "workspace:1",
    } as const;
    const pass: SeatPass = { ...cmuxPass({ fleet, journal }), disposition: { kind: "pin", record } };
    await resumeNamedSeat({ key: { kind: "supervisor", sessionId: CHAIR_ID }, pass });
    expect(pass.state.passRefusal).toEqual({
      code: "HELD",
      message: `supervisor was chosen for a one-seat resume, but the supervisor is now session ${MOVED_CHAIR_ID}, not session ${CHAIR_ID} the preview read — nothing was resumed in its place`,
    });
    expect([journal, await seatEvents({ fleet })]).toEqual([[], []]);
  });

  it("refuses HELD on an app pin that moved to another session since the preview, spawning nothing", async () => {
    const fleet = memoryFleetPort();
    const spawned: (readonly string[])[] = [];
    const app = fakeAppDeps({
      docs: new Map<string, AppResumeDocRead>([["ABC-9", { kind: "doc", priority: "p1", supervisor: true }]]),
      looks: new Map<string, ScriptedLook>([[OTHER_APP_ID, "absent"]]),
      spawned,
    });
    const journal: string[] = [];
    const harness = world({ journal, screens: new Map() });
    const client = seatClient({ harness, journal, workspaces: [] });
    const reseat = (): ReseatDeps => ({ ...harness.deps, client });
    const rows = foldSessions({ events: [spawnedApp({ sessionId: OTHER_APP_ID, slug: "ABC-9" })] });
    const record = {
      appSessionId: OTHER_APP_ID,
      pinnedAtIso: "2026-12-03T00:00:00.000Z",
      session: { host: "claude-code", id: MOVED_CHAIR_ID },
    } as const;
    const pass: SeatPass = {
      ...appPass({ app, client, fleet, reseat, rows }),
      disposition: { kind: "pin", record },
    };
    await resumeNamedSeat({ key: { kind: "supervisor", sessionId: APP_ID }, pass });
    expect(pass.state.passRefusal).toEqual({
      code: "HELD",
      message: `supervisor was chosen for a one-seat resume, but the supervisor is now session ${OTHER_APP_ID}, not session ${APP_ID} the preview read — nothing was resumed in its place`,
    });
    expect([spawned, journal, await seatEvents({ fleet })]).toEqual([[], [], []]);
  });

  it("spawns only the named app worker, and refuses HELD on a slug its session no longer carries", async () => {
    const rows = foldSessions({
      events: [
        spawnedApp({ sessionId: APP_ID, slug: "ABC-1" }),
        spawnedApp({ sessionId: OTHER_APP_ID, slug: "ABC-2" }),
      ],
    });
    const spawned: (readonly string[])[] = [];
    const app = fakeAppDeps({
      docs: new Map<string, AppResumeDocRead>([
        ["ABC-1", { kind: "doc", priority: "p1", supervisor: false }],
        ["ABC-2", { kind: "doc", priority: "p2", supervisor: false }],
      ]),
      looks: new Map<string, ScriptedLook>([
        [APP_ID, "absent"],
        [OTHER_APP_ID, "absent"],
      ]),
      spawned,
    });
    const journal: string[] = [];
    const harness = world({ journal, screens: new Map() });
    const client = seatClient({ harness, journal, workspaces: [] });
    const reseat = (): ReseatDeps => ({ ...harness.deps, client });
    const named = appPass({ app, client, fleet: memoryFleetPort(), reseat, rows });
    await resumeNamedSeat({ key: { kind: "app", sessionId: OTHER_APP_ID, slug: "ABC-2" }, pass: named });
    const moved = appPass({ app, client, fleet: memoryFleetPort(), reseat, rows });
    await resumeNamedSeat({ key: { kind: "app", sessionId: APP_ID, slug: "ABC-2" }, pass: moved });
    expect(spawned).toEqual([
      ["cmux", "spawn", "ABC-2", "--driver", "claude", "--model", "opus", "--home", home, "--harness", "app"],
    ]);
    expect([named.state.refusals, moved.state.refusals.map((refusal) => refusal.code), journal]).toEqual([
      [],
      ["HELD"],
      [],
    ]);
  });
});
