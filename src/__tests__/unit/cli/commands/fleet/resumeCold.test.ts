/**
 * The cold walk streams: each tab's observation reaches `observe` before the next tab is read, so the recovery pass
 * refuses and journals a gone transcript before it reads the next tab — the order the pass has always kept, which a
 * read that then hangs must not lose.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readColdWorkers } from "../../../../../cli/commands/fleet/resumeCold.js";
import type { CmuxClient } from "../../../../../cmux/client.js";
import type { CmuxResumeBinding } from "../../../../../cmux/resumeBinding.js";
import { foldSessions, type SessionEvent } from "../../../../../sessions/session.js";
import { memoryFleetPort } from "../../../../fleetStoreFixture.js";
import { fakeClient, fakeDeps, makeHome, passState, workspace } from "./fleetKit.js";

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const A_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const B_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";

/** The ledger row a cmux spawn recorded for tab `id`, in its own worktree. */
function spawnedCmux({ id, sessionId }: { id: string; sessionId: string }): SessionEvent {
  return {
    bootModel: { kind: "pinned", model: "opus" },
    branch: `acme/${id}`,
    cwd: `/w/${id}`,
    harness: "cmux",
    kind: "spawned",
    sessionId,
    sessionKey: id,
    slug: id.toUpperCase(),
    surfaceRef: `surface:${id}`,
    tsIso: "2026-12-03T00:00:00.000Z",
    workspaceRef: `workspace:${id}`,
  };
}

/** The saved session cmux keeps for tab `id`. */
function binding({ id, sessionId }: { id: string; sessionId: string }): CmuxResumeBinding {
  return { argv: undefined, checkpointId: sessionId, cwd: `/w/${id}`, source: "resume_binding" };
}

describe("readColdWorkers", () => {
  it("refuses and journals a gone transcript before it reads the next tab", async () => {
    const fleet = memoryFleetPort();
    const state = passState({ fleet, home });
    const shell = [{ children: [], name: "zsh", pid: 1 }];
    const base = fakeClient({
      bindings: { a: binding({ id: "a", sessionId: A_ID }), b: binding({ id: "b", sessionId: B_ID }) },
      trees: { a: shell, b: shell },
    });
    const reads: string[] = [];
    const client: CmuxClient = {
      ...base,
      readResumeBinding: (options) => {
        reads.push(`${options.workspaceId} after ${state.refusals.map((refusal) => refusal.workspaceRef).join(",")}`);
        return base.readResumeBinding(options);
      },
    };
    const rows = foldSessions({
      events: [spawnedCmux({ id: "a", sessionId: A_ID }), spawnedCmux({ id: "b", sessionId: B_ID })],
    });
    const recorded = await readColdWorkers({
      chairWorkspaceId: undefined,
      deps: fakeDeps({ client, ownWorkspaceId: undefined, transcripts: new Set() }),
      rows,
      skip: [],
      state,
      walls: new Map(),
      workspaces: [workspace({ id: "a" }), workspace({ id: "b" })],
    });
    // The ledger folds newest first, so b is walked before a; a is read only once b's refusal is recorded.
    expect(reads).toEqual(["b after ", "a after workspace:b"]);
    expect(state.refusals.map((refusal) => [refusal.code, refusal.workspaceRef])).toEqual([
      ["NO_RESUMABLE_SESSION", "workspace:b"],
      ["NO_RESUMABLE_SESSION", "workspace:a"],
    ]);
    expect([recorded.cold, recorded.unresumed]).toEqual([[], []]);
  });
});
