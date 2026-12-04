/**
 * A pin record that is there and will not read leaves the chair UNRESOLVED, and a reseat pass then holds every seat:
 * the lenient read once folded malformed JSON into "no record", so `isChair` answered false and a live session was
 * planned and stopped as a worker while who the supervisor was could not be told.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { reseatWorkspace } from "../../../../../../cli/commands/cmux/reseatPass.js";
import { coldResumeWorkspace, reseatChairOf } from "../../../../../../cli/commands/cmux/reseatRelaunch.js";
import { readSupervisorPinDisposition, supervisorPinPath } from "../../../../../../sessions/supervisorPinStore.js";
import { BARE, CHAIR_ID, LOGGED_OUT, workspace } from "./fixtures.js";
import { coldWorld, world } from "./harness.js";

const WHY = "the supervisor pin does not parse as one record shape";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/**
 * A state home whose pin record is malformed JSON.
 *
 * @returns the home
 */
function malformedPinHome(): string {
  const home = mkdtempSync(join(tmpdir(), "reseat-chair-"));
  homes.push(home);
  const path = supervisorPinPath({ home });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{ not json");
  return home;
}

describe("reseatChairOf", () => {
  it("reads malformed JSON as unresolved, never as no chair", () => {
    const disposition = readSupervisorPinDisposition({ home: malformedPinHome() });

    expect(reseatChairOf({ disposition })).toEqual({
      chairSessionId: undefined,
      chairUnresolved: WHY,
      chairWorkspaceId: undefined,
    });
  });

  it("names no chair for an absent record", () => {
    expect(reseatChairOf({ disposition: { kind: "absent" } })).toEqual({
      chairSessionId: undefined,
      chairUnresolved: undefined,
      chairWorkspaceId: undefined,
    });
  });

  it("names the recorded Claude session and the workspace that locates it", () => {
    const record = {
      pinnedAtIso: "2026-12-01T00:00:00.000Z",
      session: { host: "claude-code" as const, id: CHAIR_ID },
      workspaceId: "ws-chair",
      workspaceRef: "workspace:1",
    };

    expect(reseatChairOf({ disposition: { kind: "pin", record } })).toEqual({
      chairSessionId: CHAIR_ID,
      chairUnresolved: undefined,
      chairWorkspaceId: "ws-chair",
    });
  });
});

describe("a reseat pass over an unresolved chair", () => {
  it("stops and types nothing into a live walled session it would otherwise relaunch as a worker", async () => {
    const journal: string[] = [];
    const { client, deps } = world({ journal, screens: new Map([["ws-seat", LOGGED_OUT]]) });
    const chair = reseatChairOf({ disposition: readSupervisorPinDisposition({ home: malformedPinHome() }) });

    const outcome = await reseatWorkspace({
      deps: { ...deps, ...chair, client },
      wall: { kind: "logged-out" },
      workspace: workspace({ id: "ws-seat", ref: "workspace:4" }),
    });

    expect(journal).toEqual([]);
    expect(outcome).toEqual({
      error: {
        code: "CHAIR_UNRESOLVED",
        message: `the supervisor pin record will not read (${WHY}), so whether workspace:4 runs the supervisor cannot be told and nothing was stopped or typed — repair or remove the record, then reseat again`,
      },
      kind: "refused",
      workspaceRef: "workspace:4",
    });
  });

  it("types nothing into a cold bare tab either", async () => {
    const journal: string[] = [];
    const { client, deps } = coldWorld({ journal, trees: [BARE, BARE] });

    const outcome = await coldResumeWorkspace({
      deps: { ...deps, chairSessionId: undefined, chairUnresolved: WHY, chairWorkspaceId: undefined, client },
      pinnedSessionId: undefined,
      workspace: workspace({ id: "ws-seat", ref: "workspace:4" }),
    });

    expect(journal).toEqual([]);
    expect(outcome).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "CHAIR_UNRESOLVED" }), kind: "refused" }),
    );
  });
});
