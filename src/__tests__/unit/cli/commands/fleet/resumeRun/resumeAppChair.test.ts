/**
 * The app half's first step: an app chair resumed through its own spawn with no nudge, one the pin matched no row for
 * refused as the pass's, and an unreadable ledger touching no app seat at all.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resumeAppChair } from "../../../../../../cli/commands/fleet/resumeApp.js";
import type { AppResumePlan } from "../../../../../../fleet/appResumePlan.js";
import type { FleetAppResumeTarget } from "../../../../../../fleet/resumePlan.js";
import { unwrap } from "../../../../../../lib/result.js";
import { memoryFleetPort } from "../../../../../fleetStoreFixture.js";
import { fakeAppDeps } from "../appResumeKit.js";
import { makeHome, passState } from "../fleetKit.js";

const CHAIR_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";

const CHAIR: FleetAppResumeTarget = {
  kind: "app",
  model: "opus",
  priority: "p0",
  role: "supervisor",
  sessionId: CHAIR_ID,
  slug: "acme-chair",
  title: "acme-chair",
};

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("resumeAppChair", () => {
  it("resumes an absent app chair with the exact explicit app argv, journalled before and after", async () => {
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const spawned: (readonly string[])[] = [];
    const plan: AppResumePlan = {
      chair: { kind: "target", target: CHAIR },
      kind: "planned",
      workers: { passedOver: [{ slug: "acme-gone", why: "its board doc is archived or gone" }], targets: [] },
    };
    const workers = await resumeAppChair({
      deps: fakeAppDeps({ looks: new Map([[CHAIR_ID, "absent"]]), spawned }),
      plan,
      state,
    });
    expect(workers).toEqual([]);
    expect(spawned).toEqual([
      ["cmux", "spawn", "acme-chair", "--driver", "claude", "--model", "opus", "--home", home, "--harness", "app"],
    ]);
    expect(state.lines).toEqual([
      "acme-gone\tapp seat not resumed — its board doc is archived or gone",
      `app:${CHAIR_ID}\tacme-chair resumed in the desktop app`,
    ]);
    const events = unwrap(await fleet.readResumeJournal({ home })).events;
    expect(
      events.map((event) => [event.kind, "phase" in event ? event.phase : "", "role" in event ? event.role : ""]),
    ).toEqual([
      ["app-seat", "recovering", "supervisor"],
      ["app-seat", "reseated", "supervisor"],
    ]);
  });

  it("leaves a live app chair alone", async () => {
    const state = passState({ fleet: memoryFleetPort(), home });
    const spawned: (readonly string[])[] = [];
    await resumeAppChair({
      deps: fakeAppDeps({ looks: new Map([[CHAIR_ID, "idle"]]), spawned }),
      plan: { chair: { kind: "target", target: CHAIR }, kind: "planned", workers: { passedOver: [], targets: [] } },
      state,
    });
    expect(spawned).toEqual([]);
    expect(state.lines).toEqual([`app:${CHAIR_ID}\tacme-chair is idle in the desktop app — left alone`]);
    expect(state.refusals).toEqual([]);
  });

  it("refuses an unmatched app chair as the pass's own, spawning nothing", async () => {
    const state = passState({ fleet: memoryFleetPort(), home });
    const spawned: (readonly string[])[] = [];
    const refusal = { code: "APP_CHAIR_UNMATCHED" as const, message: "the supervisor pin names app:x, and 0 rows" };
    await resumeAppChair({
      deps: fakeAppDeps({ looks: new Map(), spawned }),
      plan: { chair: { kind: "unmatched", refusal }, kind: "planned", workers: { passedOver: [], targets: [] } },
      state,
    });
    expect(spawned).toEqual([]);
    expect(state.passRefusal).toEqual(refusal);
  });

  it("touches no app seat when the ledger would not read, and hands back no worker", async () => {
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const spawned: (readonly string[])[] = [];
    const refusal = { code: "APP_SEAT_UNREADABLE" as const, message: "the session ledger did not read (EACCES)" };
    const workers = await resumeAppChair({
      deps: fakeAppDeps({ looks: new Map([[CHAIR_ID, "absent"]]), spawned }),
      plan: { kind: "unreadable", refusal },
      state,
    });
    expect(workers).toEqual([]);
    expect(spawned).toEqual([]);
    expect(state.refusals).toEqual([refusal]);
    expect(unwrap(await fleet.readResumeJournal({ home })).events).toEqual([]);
  });
});
