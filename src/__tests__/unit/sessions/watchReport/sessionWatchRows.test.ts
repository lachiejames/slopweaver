/* The supervisor's per-session view: the join against the inventory, the classification, and the order it reports them in. */
import { describe, expect, it } from "vitest";

import type { CmuxEvent } from "../../../../cmux/events.js";
import { foldSessionActivity } from "../../../../cmux/sessionActivity.js";
import type { SupervisorPinRecord } from "../../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../../sessions/supervisorPinStore.js";
import { sessionWatchRows } from "../../../../sessions/watchReport.js";
import { watchRowSession, withSupervisorMarked } from "../../../../sessions/watchSupervisorMark.js";
import { event, NOW, UNMAPPED_ROW, workspace } from "./harness.js";

const CHAIR_ID = "a0000401-0000-4000-8000-0000000000c1";
const OTHER_ID = "a0000401-0000-4000-8000-0000000000c2";
const CHAIR_WORKSPACE_ID = "11111111-2222-4333-8444-555555555555";

/** A cmux pin record naming the chair's Claude session in its workspace. */
const CMUX_RECORD: SupervisorPinRecord = {
  pinnedAtIso: "2026-12-04T10:00:00.000Z",
  session: { host: "claude-code", id: CHAIR_ID },
  workspaceId: CHAIR_WORKSPACE_ID,
  workspaceRef: "workspace:7",
};

describe("sessionWatchRows", () => {
  it("names a session by its cmux title rather than its workspace id", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: NOW, name: "agent.hook.Stop", seq: 1, workspaceId: "W1" })],
    });

    const rows = sessionWatchRows({
      activities,
      idleAfterMs: 600_000,
      nowIso: NOW,
      workspaces: [workspace({ title: "a-doc", workspaceId: "W1" })],
    });

    expect(rows[0]!.title).toBe("a-doc");
    expect(rows[0]!.workspaceRef).toBe("workspace:1");
  });

  it("carries the agent CLI the hooks named as the seat's host, and undefined when none was named", () => {
    const activities = foldSessionActivity({
      events: [
        { ...event({ atIso: NOW, name: "agent.hook.Stop", seq: 1, workspaceId: "W1" }), agentSource: "codex" },
        event({ atIso: NOW, name: "agent.hook.Stop", seq: 2, workspaceId: "W2" }),
      ],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows.map((row) => [row.workspaceId, row.host])).toEqual([
      ["W1", "codex"],
      ["W2", undefined],
    ]);
  });

  it("still reports a session whose workspace has since closed, rather than dropping it", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: NOW, name: "agent.hook.Stop", seq: 1, workspaceId: "W-gone" })],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows.length).toBe(1);
    expect(rows[0]!.title).toBe(undefined);
    expect(rows[0]!.cwd).toBe("/repo/W-gone");
  });

  it("labels a row unmapped when its workspace id is absent from the inventory, rather than reporting a bare id", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: NOW, name: "agent.hook.Notification", seq: 1, workspaceId: "W-orphan" })],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows.length).toBe(1);
    expect(rows[0]!.mapped).toBe(false);
    expect(rows[0]!.workspaceId).toBe("W-orphan");
  });

  it("marks a row mapped when its workspace id is present in the inventory", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: NOW, name: "agent.hook.Stop", seq: 1, workspaceId: "W1" })],
    });

    const rows = sessionWatchRows({
      activities,
      idleAfterMs: 600_000,
      nowIso: NOW,
      workspaces: [workspace({ title: "a-doc", workspaceId: "W1" })],
    });

    expect(rows[0]!.mapped).toBe(true);
  });

  it("puts a session waiting on the owner ahead of one that is merely quiet", () => {
    const activities = foldSessionActivity({
      events: [
        event({ atIso: "2026-08-23T00:00:00.000Z", name: "agent.hook.Stop", seq: 1, workspaceId: "W-quiet" }),
        event({ atIso: "2026-08-23T00:59:00.000Z", name: "agent.hook.Notification", seq: 2, workspaceId: "W-asking" }),
      ],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows.map((row) => row.signal)).toEqual(["needs-input", "idle"]);
  });

  it("reports how long a session has been quiet, in whole minutes", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: "2026-08-23T00:30:00.000Z", name: "agent.hook.Stop", seq: 1, workspaceId: "W1" })],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows[0]!.quietMinutes).toBe(30);
  });

  it("copies the session id, the last activity and the boot instant from the fold", () => {
    const activities = foldSessionActivity({
      events: [
        {
          ...event({ atIso: "2026-08-23T00:10:00.000Z", name: "agent.hook.SessionStart", seq: 1, workspaceId: "W1" }),
          sessionId: "S-1",
        },
        event({ atIso: "2026-08-23T00:40:00.000Z", name: "agent.hook.PreToolUse", seq: 2, workspaceId: "W1" }),
      ],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(rows.map((row) => [row.sessionId, row.lastActivityAtIso, row.openedAtIso])).toEqual([
      ["S-1", "2026-08-23T00:40:00.000Z", "2026-08-23T00:10:00.000Z"],
    ]);
  });

  it("spells an activity instant canonically, and carries none when cmux stamped the event unknown", () => {
    const activities = foldSessionActivity({
      events: [
        event({ atIso: "2026-08-23T00:40:00+10:00", name: "agent.hook.SessionStart", seq: 1, workspaceId: "W1" }),
        event({ atIso: "unknown", name: "agent.hook.SessionStart", seq: 2, workspaceId: "W2" }),
      ],
    });

    const rows = sessionWatchRows({ activities, idleAfterMs: 600_000, nowIso: NOW, workspaces: [] });

    expect(new Map(rows.map((row) => [row.workspaceId, [row.lastActivityAtIso, row.openedAtIso]]))).toEqual(
      new Map([
        ["W1", ["2026-08-22T14:40:00.000Z", "2026-08-22T14:40:00.000Z"]],
        ["W2", [undefined, undefined]],
      ]),
    );
  });

  it("leaves the supervisor mark unjudged, even on a pinned workspace titled /slopweaver:supervisor", () => {
    const activities = foldSessionActivity({
      events: [event({ atIso: NOW, name: "agent.hook.Stop", seq: 1, workspaceId: "W-sup" })],
    });

    const rows = sessionWatchRows({
      activities,
      idleAfterMs: 600_000,
      nowIso: NOW,
      workspaces: [{ ...workspace({ title: "/slopweaver:supervisor", workspaceId: "W-sup" }), pinned: true }],
    });

    expect(rows.map((row) => row.manager)).toEqual([undefined]);
  });
});

describe("withSupervisorMarked", () => {
  /** One hook event carrying a session id and the agent CLI that named it. */
  const named = ({
    workspaceId,
    sessionId,
    agentSource,
    seq,
  }: {
    workspaceId: string;
    sessionId: string | undefined;
    agentSource: string | undefined;
    seq: number;
  }): CmuxEvent => ({ ...event({ atIso: NOW, name: "agent.hook.Stop", seq, workspaceId }), agentSource, sessionId });

  /** Every row of a fleet whose recorded chair's workspace now runs a fresh session, keyed by workspace id. */
  const marked = ({ disposition }: { disposition: SupervisorPinDisposition }): Map<string, boolean | undefined> => {
    const activities = foldSessionActivity({
      events: [
        named({ agentSource: "claude", seq: 1, sessionId: `claude-${OTHER_ID}`, workspaceId: CHAIR_WORKSPACE_ID }),
        named({ agentSource: "claude", seq: 2, sessionId: `claude-${CHAIR_ID}`, workspaceId: "W-moved" }),
        named({ agentSource: undefined, seq: 3, sessionId: undefined, workspaceId: "W-silent" }),
      ],
    });
    const rows = sessionWatchRows({
      activities,
      idleAfterMs: 600_000,
      nowIso: NOW,
      workspaces: [
        { ...workspace({ title: "/slopweaver:supervisor", workspaceId: CHAIR_WORKSPACE_ID }), pinned: true },
        workspace({ title: "a-doc", workspaceId: "W-moved" }),
        workspace({ title: "another-doc", workspaceId: "W-silent" }),
      ],
    });
    return new Map(withSupervisorMarked({ disposition, rows }).map((row) => [row.workspaceId, row.manager]));
  };

  it("marks only the row whose session the record names — the recorded workspace's fresh session is ordinary", () => {
    expect(marked({ disposition: { kind: "pin", record: CMUX_RECORD } })).toEqual(
      new Map([
        [CHAIR_WORKSPACE_ID, false],
        ["W-moved", true],
        ["W-silent", undefined],
      ]),
    );
  });

  it("marks nobody when no record exists, whatever cmux's pin and title show", () => {
    expect(marked({ disposition: { kind: "absent" } })).toEqual(
      new Map([
        [CHAIR_WORKSPACE_ID, false],
        ["W-moved", false],
        ["W-silent", false],
      ]),
    );
  });

  it("marks nothing either way when the record will not read", () => {
    expect(marked({ disposition: { kind: "unreadable", named: [], why: "not JSON" } })).toEqual(
      new Map([
        [CHAIR_WORKSPACE_ID, undefined],
        ["W-moved", undefined],
        ["W-silent", undefined],
      ]),
    );
  });

  it("marks an app-held chair's row by its session, with no workspace to compare", () => {
    const app: SupervisorPinDisposition = {
      kind: "pin",
      record: {
        appSessionId: "a0000401-0000-4000-8000-0000000000a1",
        pinnedAtIso: "2026-12-04T10:00:00.000Z",
        session: { host: "claude-code", id: CHAIR_ID },
      },
    };
    expect(marked({ disposition: app }).get("W-moved")).toBe(true);
  });

  it("never matches the same id under another host", () => {
    const codex: SupervisorPinDisposition = {
      kind: "pin",
      record: { ...CMUX_RECORD, session: { host: "codex", id: CHAIR_ID } },
    };
    expect(marked({ disposition: codex }).get("W-moved")).toBe(false);
  });
});

describe("watchRowSession", () => {
  it("reads the host off cmux's prefix and strips it, and off the row's host for a bare id", () => {
    expect(
      [
        { host: undefined, sessionId: `codex-${CHAIR_ID}` },
        { host: "claude", sessionId: CHAIR_ID },
        { host: undefined, sessionId: CHAIR_ID },
        { host: "claude", sessionId: undefined },
      ].map(({ host, sessionId }) => watchRowSession({ row: { ...UNMAPPED_ROW, host, sessionId } })),
    ).toEqual([{ host: "codex", id: CHAIR_ID }, { host: "claude-code", id: CHAIR_ID }, undefined, undefined]);
  });
});
