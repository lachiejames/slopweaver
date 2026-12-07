/**
 * `session standing`'s chair read: the supervisor pin record alone names the chair, its workspace's pids reach the
 * reader exactly as the one listing reported them, only the recorded session is judged, and nobody recorded never
 * reaches the reader at all.
 */
import { describe, expect, it } from "vitest";

import {
  type StandingChairReader,
  standingChairNeedsHostRead,
  standingChairRead,
} from "../../../../../cli/commands/session/standingChair.js";
import {
  recordedCmuxWorkspaceId,
  recordedSupervisorWorkspace,
} from "../../../../../cli/commands/session/standingWorkspaces.js";
import type { CmuxWorkspaceSummary } from "../../../../../cmux/client.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../../../cmux/supervisorWorkspace.js";
import type { CmuxSupervisorPinRecord } from "../../../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import type { ChairRead, ChairSessionReading } from "../../../../../supervisor/chairGate.js";
import { UNMEASURED_CHAIR_HOST, UNRESOLVED_CHAIR_RECORD } from "../../../../../supervisor/recordedChairHost.js";
import { CODEX_PIN_HAS_NO_CLAUDE_CHAIR } from "../../../../../supervisor/recordedChairTarget.js";

const CHAIR_ID = "a0000075-0000-4000-8000-000000000081";

const CHAIR_SESSION: ChairSessionReading = {
  pid: 19_207,
  sessionId: CHAIR_ID,
  verdict: { atIso: "2026-11-04T10:10:00.000Z", kind: "on-fable", model: "claude-fable-5-1" },
};

/** Another Claude session live in the same workspace — the chair after a `/clear`, say. */
const OTHER_SESSION: ChairSessionReading = {
  pid: 19_300,
  sessionId: "b0000075-0000-4000-8000-000000000082",
  verdict: { atIso: "2026-11-04T10:11:00.000Z", kind: "on-fable", model: "claude-fable-5-1" },
};

/** A cmux record naming the chair in workspace:1. */
const RECORD: CmuxSupervisorPinRecord = {
  pinnedAtIso: "2026-11-04T09:00:00.000Z",
  session: { host: "claude-code", id: CHAIR_ID },
  workspaceId: "WS-1",
  workspaceRef: "workspace:1",
};
const RECORDED: SupervisorPinDisposition = { kind: "pin", record: RECORD };

const OPEN = { supervisorCwd: "/work/chair", supervisorPids: [19_207, 19_300], supervisorWorkspaceId: "WS-1" };

/** An app record naming the chair as app session s1. */
const APP_RECORDED: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    appSessionId: "s1",
    pinnedAtIso: "2026-11-04T09:00:00.000Z",
    session: { host: "claude-code", id: CHAIR_ID },
  },
};

/** What the app's own read answers for the chair it hosts. */
const APP_CHAIR: ChairRead = {
  directory: "/work/chair",
  kind: "resolved",
  location: { appSessionId: "s1", kind: "app" },
  sessions: [CHAIR_SESSION],
};

/** What cmux's strict inventory answers once cmux no longer lists the recorded workspace. */
const GONE_CHAIR: ChairRead = {
  cause: "gone-chair",
  chairLabel: "workspace:1",
  kind: "unresolved",
  why: "cmux's strict inventory lists no workspace workspace:1",
};

/**
 * A reader that records each pid list it is handed and answers fixed sessions.
 *
 * @param sessions what the reader answers
 * @returns the reader and the pid lists it saw
 */
function recordingReader({ sessions }: { sessions: readonly ChairSessionReading[] }): {
  readChair: StandingChairReader;
  seen: (readonly number[])[];
} {
  const seen: (readonly number[])[] = [];
  return {
    readChair: ({ pids }) => {
      seen.push(pids);
      return { kind: "resolved", sessions };
    },
    seen,
  };
}

/** One cmux workspace, pinned and titled as the supervisor's when the caller says so. */
function workspace({ id, pinned }: { id: string; pinned: boolean }): CmuxWorkspaceSummary {
  return {
    currentDirectory: `/wt/${id}`,
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned,
    selected: false,
    title: SUPERVISOR_WORKSPACE_TITLE,
    windowId: "w1",
    workspaceId: id,
    workspaceRef: `workspace:${id}`,
  };
}

describe("standingChairRead", () => {
  it("hands the reader every pid the listing reported and judges only the recorded session", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION, OTHER_SESSION] });

    const read = standingChairRead({ disposition: RECORDED, readChair, workspaces: OPEN });

    expect(seen).toEqual([[19_207, 19_300]]);
    expect(read).toEqual({
      directory: "/work/chair",
      kind: "resolved",
      location: { kind: "cmux", workspaceId: "WS-1" },
      sessions: [CHAIR_SESSION],
    });
  });

  it("reads nobody, without reading, when cmux shows a pinned, titled chat but no record names a supervisor", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({ disposition: { kind: "absent" }, readChair, workspaces: OPEN });

    expect(seen).toEqual([]);
    expect(read).toEqual({ cause: "no-chair", kind: "unresolved", why: UNMEASURED_CHAIR_HOST });
  });

  it("is not the chair when the record's workspace is found but the live session id there differs", () => {
    const { readChair } = recordingReader({ sessions: [OTHER_SESSION] });

    const read = standingChairRead({ disposition: RECORDED, readChair, workspaces: OPEN });

    expect(read).toEqual({
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why:
        `the supervisor pin record names Claude Code session ${CHAIR_ID} in workspace:1, and that session is not ` +
        `live there (live there: ${OTHER_SESSION.sessionId}), so no session in that workspace is judged as the chair`,
    });
  });

  it("says the record's workspace was not found, without reading, when the listing did not carry it", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({
      disposition: RECORDED,
      readChair,
      workspaces: { supervisorCwd: undefined, supervisorPids: [], supervisorWorkspaceId: undefined },
    });

    expect(seen).toEqual([]);
    expect(read).toEqual({
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why: "the supervisor pin record names workspace workspace:1, which this report could not locate in cmux (its listing failed, or does not hold it)",
    });
  });

  it("passes an unread process table through as the chair read's cause", () => {
    const readChair: StandingChairReader = () => ({
      cause: "process-table-unread",
      kind: "unresolved",
      why: "ps exited 1",
    });

    const read = standingChairRead({ disposition: RECORDED, readChair, workspaces: OPEN });

    expect(read).toEqual({ cause: "process-table-unread", kind: "unresolved", why: "ps exited 1" });
  });

  it("reports an empty workspace id rather than guessing one the listing did not carry", () => {
    const { readChair } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({
      disposition: RECORDED,
      readChair,
      workspaces: { supervisorCwd: "/work/chair", supervisorPids: [19_207], supervisorWorkspaceId: undefined },
    });

    expect(read).toEqual({
      directory: "/work/chair",
      kind: "resolved",
      location: { kind: "cmux", workspaceId: "" },
      sessions: [CHAIR_SESSION],
    });
  });

  it("reads a Codex-held pin as unresolved, never judging a Claude tab beside it", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });
    const codex: SupervisorPinDisposition = {
      kind: "pin",
      record: { ...RECORD, session: { host: "codex", id: "thread-1" } },
    };

    const read = standingChairRead({ disposition: codex, readChair, workspaces: OPEN });

    expect(seen).toEqual([]);
    expect(read).toEqual({ cause: "codex-chair", kind: "unresolved", why: CODEX_PIN_HAS_NO_CLAUDE_CHAIR });
  });

  it("reads a damaged record as unresolved, never judging a Claude tab as the chair", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({
      disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse as one record shape" },
      readChair,
      workspaces: OPEN,
    });

    expect(seen).toEqual([]);
    expect(read).toEqual({
      cause: "chair-record-unread",
      kind: "unresolved",
      why: `${UNRESOLVED_CHAIR_RECORD}: the supervisor pin does not parse as one record shape`,
    });
  });

  it("reads an app-hosted chair as unread when its host read was not taken, never judging a cmux workspace for it", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({ disposition: APP_RECORDED, readChair, workspaces: OPEN });

    expect(seen).toEqual([]);
    expect(read).toEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: "the recorded chair app:s1 is a session the desktop app hosts, and its read was not taken",
    });
  });

  it("takes the app's own read of an app-hosted chair, never a cmux workspace's", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({ disposition: APP_RECORDED, hostChair: APP_CHAIR, readChair, workspaces: OPEN });

    expect(seen).toEqual([]);
    expect(read).toEqual(APP_CHAIR);
  });

  it("takes the host read for a cmux chair the listing did not locate, so a workspace cmux dropped reads it gone", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({
      disposition: RECORDED,
      hostChair: GONE_CHAIR,
      readChair,
      workspaces: { supervisorCwd: undefined, supervisorPids: [], supervisorWorkspaceId: undefined },
    });

    expect(seen).toEqual([]);
    expect(read).toEqual(GONE_CHAIR);
  });

  it("judges a located cmux chair off its own workspace even when a host read was handed in", () => {
    const { readChair, seen } = recordingReader({ sessions: [CHAIR_SESSION] });

    const read = standingChairRead({ disposition: RECORDED, hostChair: GONE_CHAIR, readChair, workspaces: OPEN });

    expect(seen).toEqual([[19_207, 19_300]]);
    expect(read).toEqual({
      directory: "/work/chair",
      kind: "resolved",
      location: { kind: "cmux", workspaceId: "WS-1" },
      sessions: [CHAIR_SESSION],
    });
  });
});

describe("standingChairNeedsHostRead", () => {
  it("asks the host for an app chair, located or not, and for a cmux chair the listing did not locate", () => {
    expect(standingChairNeedsHostRead({ disposition: APP_RECORDED, supervisorCwd: "/work/chair" })).toBe(true);
    expect(standingChairNeedsHostRead({ disposition: RECORDED, supervisorCwd: undefined })).toBe(true);
  });

  it("never asks for a located cmux chair, nobody recorded, or a Codex-held pin", () => {
    const codex: SupervisorPinDisposition = {
      kind: "pin",
      record: { ...RECORD, session: { host: "codex", id: "thread-1" } },
    };

    expect(standingChairNeedsHostRead({ disposition: RECORDED, supervisorCwd: "/work/chair" })).toBe(false);
    expect(standingChairNeedsHostRead({ disposition: { kind: "absent" }, supervisorCwd: undefined })).toBe(false);
    expect(standingChairNeedsHostRead({ disposition: codex, supervisorCwd: undefined })).toBe(false);
  });
});

describe("recordedCmuxWorkspaceId and recordedSupervisorWorkspace", () => {
  it("locates the record's own workspace, unpinned or not, and never a pinned, titled stranger", () => {
    const listed = [workspace({ id: "WS-FLAG", pinned: true }), workspace({ id: "WS-1", pinned: false })];

    const located = recordedSupervisorWorkspace({
      recordedWorkspaceId: recordedCmuxWorkspaceId({ disposition: RECORDED }),
      workspaces: listed,
    });

    expect(located.value!.workspaceId).toBe("WS-1");
    expect(located.problems).toEqual([]);
  });

  it("locates nothing when no record names a supervisor, however pinned and titled a workspace is", () => {
    const located = recordedSupervisorWorkspace({
      recordedWorkspaceId: recordedCmuxWorkspaceId({ disposition: { kind: "absent" } }),
      workspaces: [workspace({ id: "WS-FLAG", pinned: true })],
    });

    expect(located).toEqual({
      problems: [
        "no supervisor pin record names a cmux workspace — the supervisor's plugin-dir is not measured, which is a " +
          "fact about who holds the chair rather than a fault",
      ],
      value: undefined,
    });
  });

  it("says the recorded workspace is missing when cmux does not list it", () => {
    const located = recordedSupervisorWorkspace({
      recordedWorkspaceId: "WS-1",
      workspaces: [workspace({ id: "WS-FLAG", pinned: true })],
    });

    expect(located).toEqual({
      problems: [
        "the supervisor pin record names cmux workspace WS-1, which cmux does not list — the supervisor's " +
          "plugin-dir is not measured",
      ],
      value: undefined,
    });
  });

  it("names no workspace for an unreadable record or an app-hosted chair", () => {
    expect(recordedCmuxWorkspaceId({ disposition: { kind: "unreadable", named: [], why: "x" } })).toBe(undefined);
    expect(
      recordedCmuxWorkspaceId({
        disposition: {
          kind: "pin",
          record: {
            appSessionId: "s1",
            pinnedAtIso: "2026-11-04T09:00:00.000Z",
            session: { host: "claude-code", id: CHAIR_ID },
          },
        },
      }),
    ).toBe(undefined);
  });
});
