/** Seat recovery's pure half: which screens are read, and how each walled seat is placed and reported. */
import { describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { CODEX_MODEL } from "../../../codex/profiles.js";
import {
  type NonRespawnableSeat,
  planSeatRecovery,
  type RespawnableSeat,
  renderSeatRecoveryOutcome,
  renderSeatRecoverySummary,
  seatRecoveryScreenTargets,
} from "../../../sessions/seatRecovery.js";
import type { SeatWall } from "../../../sessions/seatWall.js";
import type { SessionItem } from "../../../sessions/session.js";

/** The retry line two bot workers rendered byte for byte (`claude/limitBanner.ts`). */
const LIMIT_LINE = "✻ Weekly limit reached · Retrying in 5h (Sep 13 at 8am) · attempt 1/300";

const LOGGED_OUT_WALL: SeatWall = { kind: "logged-out" };
const LIMIT_WALL: SeatWall = { banner: LIMIT_LINE, kind: "limit-retrying" };

/** One live workspace as `cmux list` reports it. */
function workspace(over: Partial<CmuxWorkspaceSummary> = {}): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/w/.claude/worktrees/a-doc",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: "a doc",
    windowId: "window:1",
    workspaceId: "id-1",
    workspaceRef: "workspace:1",
    ...over,
  };
}

/** One open, slug-backed ledger row pinned to opus. */
function row(over: Partial<SessionItem> = {}): SessionItem {
  return {
    bootModel: { kind: "pinned", model: "opus" },
    cwd: "/w/.claude/worktrees/a-doc",
    lastEventIso: "2026-09-19T09:00:00.000Z",
    sessionKey: "a-doc",
    slug: "a-doc",
    spawnedIso: "2026-09-19T09:00:00.000Z",
    status: "open",
    workspaceRef: "workspace:1010",
    ...over,
  };
}

/** The plan for one walled workspace `id-9`, renumbered to `workspace:9`, over one row. */
function planOne({
  wall,
  over = {},
}: {
  wall: SeatWall;
  over?: Partial<SessionItem>;
}): ReturnType<typeof planSeatRecovery> {
  return planSeatRecovery({
    rows: [row(over)],
    wallsByWorkspaceId: new Map([["id-9", wall]]),
    workspaces: [workspace({ workspaceId: "id-9", workspaceRef: "workspace:9" })],
  });
}

describe("seatRecoveryScreenTargets", () => {
  it("never reads a pinned workspace or the caller's own, and keeps every other one in inventory order", () => {
    const targets = seatRecoveryScreenTargets({
      chairWorkspaceId: undefined,
      ownWorkspaceId: "mine",
      workspaces: [
        workspace({ workspaceId: "busy" }),
        workspace({ pinned: true, workspaceId: "chair" }),
        workspace({ workspaceId: "mine" }),
        workspace({ workspaceId: "seat" }),
      ],
    });
    expect(targets.map((target) => target.workspaceId)).toEqual(["busy", "seat"]);
  });

  it("never reads the RECORDED chair even when cmux's row for it omits the pin", () => {
    const targets = seatRecoveryScreenTargets({
      chairWorkspaceId: "chair",
      ownWorkspaceId: undefined,
      workspaces: [workspace({ workspaceId: "chair" }), workspace({ workspaceId: "seat" })],
    });
    expect(targets.map((target) => target.workspaceId)).toEqual(["seat"]);
  });
});

describe("planSeatRecovery", () => {
  it("re-seats a logged-out workspace cmux renumbered, pairing its row by worktree, on the row's own model", () => {
    const plan = planOne({ wall: LOGGED_OUT_WALL });
    expect(plan.map((item) => [item.kind, item.wall.kind, item.workspace.workspaceRef])).toEqual([
      ["respawn", "logged-out", "workspace:9"],
    ]);
    expect(plan[0]).toMatchObject({ model: "opus", slug: "a-doc" });
  });

  it("re-seats a limit-walled workspace the same way, carrying its banner", () => {
    const plan = planOne({ wall: LIMIT_WALL });
    expect(plan.map((item) => [item.kind, item.wall, item.workspace.workspaceRef])).toEqual([
      ["respawn", LIMIT_WALL, "workspace:9"],
    ]);
    expect(plan[0]).toMatchObject({ model: "opus", slug: "a-doc" });
  });

  it("leaves an unwalled workspace out of the plan entirely", () => {
    const plan = planSeatRecovery({ rows: [row()], wallsByWorkspaceId: new Map(), workspaces: [workspace()] });
    expect(plan).toEqual([]);
  });

  it("reports a walled workspace no open doc row claims, and never re-seats it", () => {
    const plan = planSeatRecovery({
      rows: [row({ status: "closed" })],
      wallsByWorkspaceId: new Map([["id-1", LIMIT_WALL]]),
      workspaces: [workspace()],
    });
    expect(plan.map((item) => [item.kind, "reason" in item ? item.reason : ""])).toEqual([
      ["not-respawnable", "no-slug-row"],
    ]);
  });

  it("reports a row whose boot model was inherited, because cmux spawn refuses a boot with no --model", () => {
    const plan = planSeatRecovery({
      rows: [row({ bootModel: { kind: "inherited" } })],
      wallsByWorkspaceId: new Map([["id-1", LOGGED_OUT_WALL]]),
      workspaces: [workspace()],
    });
    expect(plan.map((item) => [item.kind, "reason" in item ? item.reason : ""])).toEqual([
      ["not-respawnable", "no-pinned-model"],
    ]);
  });

  it("reports a row pinned to the Codex model, since re-booting it would hand Claude a model it cannot run", () => {
    const plan = planOne({ over: { bootModel: { kind: "pinned", model: CODEX_MODEL } }, wall: LOGGED_OUT_WALL });
    expect(plan.map((item) => [item.kind, "reason" in item ? item.reason : ""])).toEqual([
      ["not-respawnable", "not-a-claude-model"],
    ]);
  });

  it("still re-seats a row pinned to a dated Claude id", () => {
    const plan = planOne({ over: { bootModel: { kind: "pinned", model: "claude-opus-5-5" } }, wall: LOGGED_OUT_WALL });
    expect(plan[0]).toMatchObject({ kind: "respawn", model: "claude-opus-5-5" });
  });
});

describe("renderSeatRecoveryOutcome", () => {
  const loggedOut = planOne({ wall: LOGGED_OUT_WALL })[0] as RespawnableSeat;
  const limited = planOne({ wall: LIMIT_WALL })[0] as RespawnableSeat;

  it("names the wall and the re-run when the spawn failed after the close", () => {
    expect(renderSeatRecoveryOutcome({ outcome: { exitCode: 1, item: loggedOut, kind: "spawn-failed" } })).toBe(
      "spawn failed\tworkspace:9 (a doc)\tlogged-out\tclosed, but cmux spawn a-doc exited 1; re-run: slopweaver cmux spawn a-doc --model opus",
    );
  });

  it("names a limit wall on a re-seated line", () => {
    expect(renderSeatRecoveryOutcome({ outcome: { item: limited, kind: "respawned" } })).toBe(
      "respawned\tworkspace:9 (a doc)\tlimit-retrying\ta-doc re-seated on --model opus",
    );
  });

  it("gives an inherited-model row the one hand step that re-seats it", () => {
    const reported = planOne({ over: { bootModel: { kind: "inherited" } }, wall: LIMIT_WALL })[0] as NonRespawnableSeat;
    expect(renderSeatRecoveryOutcome({ outcome: { item: reported, kind: "reported" } })).toBe(
      "reported\tworkspace:9 (a doc)\tlimit-retrying\ta-doc recorded no pinned model — re-seat by hand: slopweaver cmux close workspace:9, then slopweaver cmux spawn a-doc --model <opus|sonnet>",
    );
  });

  it("gives a Codex seat's row its own hand step, never a Claude spawn on the Codex model", () => {
    const reported = planOne({
      over: { bootModel: { kind: "pinned", model: CODEX_MODEL } },
      wall: LIMIT_WALL,
    })[0] as NonRespawnableSeat;
    expect(renderSeatRecoveryOutcome({ outcome: { item: reported, kind: "reported" } })).toBe(
      `reported\tworkspace:9 (a doc)\tlimit-retrying\ta-doc booted on a model that is no Claude tier (a Codex seat), and this verb re-boots only Claude — re-seat by hand: slopweaver cmux close workspace:9, then slopweaver cmux spawn a-doc --driver codex --model ${CODEX_MODEL}`,
    );
  });

  it("summarises every kind and every wall in one line", () => {
    const refused = planOne({ wall: { kind: "subscription-refused" } })[0] as RespawnableSeat;
    expect(
      renderSeatRecoverySummary({
        dryRun: false,
        outcomes: [
          { item: loggedOut, kind: "respawned" },
          { item: limited, kind: "held" },
          { item: refused, kind: "respawned" },
        ],
        unreadScreens: 0,
      }),
    ).toBe(
      "session re-seat: 3 walled seat(s) — 1 logged-out, 1 limit-retrying, 1 subscription-refused — 2 respawned, 1 held on capacity, 0 failed, 0 reported",
    );
  });

  it("says so plainly when no seat is walled", () => {
    expect(renderSeatRecoverySummary({ dryRun: true, outcomes: [], unreadScreens: 0 })).toBe(
      "session re-seat: no read seat is logged out, limit-retrying or subscription-refused",
    );
  });

  it("never lets an unread screen pass for a clear one", () => {
    expect(renderSeatRecoverySummary({ dryRun: true, outcomes: [], unreadScreens: 2 })).toBe(
      "session re-seat: no read seat is logged out, limit-retrying or subscription-refused; 2 screen(s) could not be read, so a wall there is unknown",
    );
  });
});
