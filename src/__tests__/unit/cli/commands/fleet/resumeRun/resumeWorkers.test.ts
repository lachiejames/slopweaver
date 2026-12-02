/**
 * The recovery pass's worker half, driven on its own with no chair standing, because the chair's state is exactly
 * what must never hold it.
 */
import { readFileSync, rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resumeWorkers } from "../../../../../../cli/commands/fleet/resumeWorkers.js";
import type { FleetAppResumeTarget } from "../../../../../../fleet/resumePlan.js";
import { unwrap } from "../../../../../../lib/result.js";
import type { SessionEvent } from "../../../../../../sessions/session.js";
import { appendSessionEvent, sessionLogPath } from "../../../../../../sessions/sessionStore.js";
import { memoryFleetPort } from "../../../../../fleetStoreFixture.js";
import { fakeAppDeps, noAppDeps, type ScriptedLook } from "../appResumeKit.js";
import { fakeClient, fakeDeps, makeHome, passState, workspace } from "../fleetKit.js";

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A signed-out worker's entry, as the pass builds one from its wall read. */
const LOGGED_OUT_ENTRY = { entry: { kind: "walled", wall: { kind: "logged-out" } }, sessionId: undefined } as const;

const APP_ID = "6a1d3b2f-8e4c-4d9f-8b7a-2c3d4e5f6a71";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";

/** One app worker, on `ABC-1` unless the test names another. */
function appTarget({
  priority,
  sessionId = APP_ID,
  slug = "ABC-1",
}: {
  priority: "p1" | "p2" | "p3";
  sessionId?: string;
  slug?: string;
}): FleetAppResumeTarget {
  return { kind: "app", model: "opus", priority, role: "worker", sessionId, slug, title: slug };
}

/** The open ledger row the app worker's spawn recorded. */
const SPAWNED_ROW: SessionEvent = {
  bootModel: { kind: "pinned", model: "opus" },
  branch: "acme/abc-1",
  cwd: "/w/abc-1",
  harness: "app",
  kind: "spawned",
  sessionId: APP_ID,
  sessionKey: "ABC-1",
  slug: "ABC-1",
  surfaceRef: `app:${APP_ID}`,
  tsIso: "2026-10-04T05:00:00.000Z",
  workspaceRef: `app:${APP_ID}`,
};

describe("resumeWorkers", () => {
  it("relaunches a walled worker with no supervisor standing, and holds a looping one saying no one was asked", async () => {
    const client = fakeClient({});
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const walled = workspace({ id: "walled" });
    const looping = workspace({ id: "looping" });
    await resumeWorkers({
      accounts: [],
      app: noAppDeps(),
      chair: undefined,
      client,
      deps: fakeDeps({ client, ownWorkspaceId: undefined }),
      entries: new Map([
        ["walled", LOGGED_OUT_ENTRY],
        ["looping", LOGGED_OUT_ENTRY],
      ]),
      loops: new Map([
        ["workspace:looping", { reseats: 3, sinceIso: "2026-10-11T00:00:00.000Z", workspaceRef: "workspace:looping" }],
      ]),
      signedOut: new Map(),
      state,
      targets: [
        { kind: "cmux", priority: "p1", title: "walled", workspace: walled },
        { kind: "cmux", priority: "p2", title: "looping", workspace: looping },
      ],
    });
    expect(
      unwrap(await fleet.readResumeJournal({ home })).events.map((event) => [
        event.kind,
        "phase" in event ? event.phase : "",
      ]),
    ).toEqual([
      ["seat", "recovering"],
      ["seat", "refused"],
      ["seat", "held"],
    ]);
    expect(state.lines.at(-1)).toBe("workspace:looping\tno supervisor stands to investigate this loop");
  });

  it("passes over every later worker only when an earlier relaunch failed after its stop", async () => {
    const client = fakeClient({});
    const state = { ...passState({ fleet: memoryFleetPort(), home }), deferred: true };
    const spawned: (readonly string[])[] = [];
    await resumeWorkers({
      accounts: [],
      app: fakeAppDeps({ looks: new Map([[APP_ID, "absent"]]), spawned }),
      chair: undefined,
      client,
      deps: fakeDeps({ client, ownWorkspaceId: undefined }),
      entries: new Map([["walled", LOGGED_OUT_ENTRY]]),
      loops: new Map(),
      signedOut: new Map(),
      state,
      targets: [
        { kind: "cmux", priority: "p1", title: "walled", workspace: workspace({ id: "walled" }) },
        appTarget({ priority: "p2" }),
      ],
    });
    expect(state.lines).toEqual([
      "workspace:walled\tnot yet — an earlier relaunch failed after its stop, so this one waits for the next attempt",
      `app:${APP_ID}\theld HELD — app:${APP_ID} (ABC-1): an earlier relaunch failed after its stop, so this app seat waits for the next attempt`,
    ]);
    expect(spawned).toEqual([]);
  });

  it("resumes an absent or failed app worker in board order beside the cmux ones, with the exact explicit app argv", async () => {
    const client = fakeClient({});
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const spawned: (readonly string[])[] = [];
    await resumeWorkers({
      accounts: [],
      app: fakeAppDeps({
        looks: new Map([
          [APP_ID, "absent"],
          [OTHER_APP_ID, "failed"],
        ]),
        spawned,
      }),
      chair: undefined,
      client,
      deps: fakeDeps({ client, ownWorkspaceId: undefined }),
      entries: new Map([["walled", LOGGED_OUT_ENTRY]]),
      loops: new Map(),
      signedOut: new Map(),
      state,
      targets: [
        appTarget({ priority: "p3", sessionId: OTHER_APP_ID, slug: "acme-later" }),
        { kind: "cmux", priority: "p2", title: "walled", workspace: workspace({ id: "walled" }) },
        appTarget({ priority: "p1" }),
      ],
    });
    expect(spawned).toEqual([
      ["cmux", "spawn", "ABC-1", "--driver", "claude", "--model", "opus", "--home", home, "--harness", "app"],
      ["cmux", "spawn", "acme-later", "--driver", "claude", "--model", "opus", "--home", home, "--harness", "app"],
    ]);
    expect(
      unwrap(await fleet.readResumeJournal({ home })).events.map((event) => [
        event.kind,
        "phase" in event ? event.phase : "",
      ]),
    ).toEqual([
      ["app-seat", "recovering"],
      ["app-seat", "reseated"],
      ["seat", "recovering"],
      ["seat", "refused"],
      ["app-seat", "recovering"],
      ["app-seat", "reseated"],
    ]);
  });

  it("leaves a live app worker alone and holds one the app will not answer for, spawning neither", async () => {
    const client = fakeClient({});
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const spawned: (readonly string[])[] = [];
    await resumeWorkers({
      accounts: [],
      app: fakeAppDeps({
        looks: new Map<string, ScriptedLook>([
          [APP_ID, "running"],
          [OTHER_APP_ID, { unreadable: "the app socket refused" }],
        ]),
        spawned,
      }),
      chair: undefined,
      client,
      deps: fakeDeps({ client, ownWorkspaceId: undefined }),
      entries: new Map(),
      loops: new Map(),
      signedOut: new Map(),
      state,
      targets: [
        appTarget({ priority: "p1" }),
        appTarget({ priority: "p2", sessionId: OTHER_APP_ID, slug: "acme-mute" }),
      ],
    });
    expect(spawned).toEqual([]);
    expect(state.lines).toEqual([
      `app:${APP_ID}\tABC-1 is running in the desktop app — left alone`,
      `app:${OTHER_APP_ID}\theld APP_SEAT_UNREADABLE — app:${OTHER_APP_ID} (acme-mute): the desktop app did not answer for it (the app socket refused), so it was left as it stood`,
    ]);
    expect(state.refusals.map((refusal) => refusal.code)).toEqual(["APP_SEAT_UNREADABLE"]);
    expect(state.deferred).toBe(false);
    const events = unwrap(await fleet.readResumeJournal({ home })).events;
    expect(events.map((event) => [event.kind, "phase" in event ? event.phase : ""])).toEqual([["app-seat", "held"]]);
  });

  it("journals a failed spawn with what the child said, and never closes the seat's ledger row", async () => {
    appendSessionEvent({ event: SPAWNED_ROW, home });
    const ledgerBefore = readFileSync(sessionLogPath({ home }), "utf8");
    const client = fakeClient({});
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const spawned: (readonly string[])[] = [];
    await resumeWorkers({
      accounts: [],
      app: fakeAppDeps({
        looks: new Map([[APP_ID, "failed"]]),
        outcome: { durationMs: 12, exitCode: 1, kind: "exited" },
        spawned,
      }),
      chair: undefined,
      client,
      deps: fakeDeps({ client, ownWorkspaceId: undefined }),
      entries: new Map(),
      loops: new Map(),
      signedOut: new Map(),
      state,
      targets: [appTarget({ priority: "p1" })],
    });
    expect(spawned).toHaveLength(1);
    const events = unwrap(await fleet.readResumeJournal({ home })).events;
    expect(events.map((event) => [event.kind, "phase" in event ? event.phase : ""])).toEqual([
      ["app-seat", "recovering"],
      ["app-seat", "refused"],
    ]);
    expect(state.refusals.map((refusal) => refusal.code)).toEqual(["APP_RESUME_FAILED"]);
    expect(state.refusals[0]!.message).toContain("its ledger row is left open for the next attempt");
    expect(state.deferred).toBe(false);
    expect(readFileSync(sessionLogPath({ home }), "utf8")).toBe(ledgerBefore);
  });
});
