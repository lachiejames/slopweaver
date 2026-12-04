/**
 * What `cmux unpin` does to a supervisor pin record naming the workspace it just unpinned: the flag is display and the
 * record is the chair, so the record is forgotten only when the caller IS the recorded session or that session is
 * measured gone. A live one, or one whose liveness will not read, keeps its record, and the line printed names it and
 * `cmux takeover`. No record forgets nothing, a record that will not read is kept with the way back named, and the
 * forget is handed exactly the record the strict read decided on. Plain fakes journalling every effect, no socket, no
 * file.
 */
import { describe, expect, it } from "vitest";

import {
  type CmuxWorkspaceUnpinDeps,
  keptRecordLine,
  keptUnreadRecordLine,
  unpinCmuxWorkspace,
} from "../../../../../cli/commands/cmux/unpinWorkspace.js";
import { ok, unwrap } from "../../../../../lib/result.js";
import type { SupervisorPinRecord } from "../../../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import type { RecordedSessionLiveness } from "../../../../../supervisor/reRecord.js";
import type { VisibleSupervisorSession } from "../../../../../supervisor/session.js";
import { fakePinLock } from "./pinLockFake.js";

const HOLDER: VisibleSupervisorSession = { host: "claude-code", id: "a0000121-0000-4000-8000-0000000000c1" };
const OTHER: VisibleSupervisorSession = { host: "claude-code", id: "a0000121-0000-4000-8000-0000000000c2" };
const CODEX_HOLDER: VisibleSupervisorSession = { host: "codex", id: "a0000121-0000-4000-8000-0000000000d1" };

/** A readable cmux record naming `session` in `workspaceId`. */
function recordAt({
  session,
  workspaceId,
}: {
  session: VisibleSupervisorSession;
  workspaceId: string;
}): SupervisorPinDisposition {
  return {
    kind: "pin",
    record: { pinnedAtIso: "2026-12-05T01:00:00.000Z", session, workspaceId, workspaceRef: `workspace:${workspaceId}` },
  };
}

/** The unpin's fakes over one record and one liveness answer, each effect journalled into `events`. */
function fakes({
  caller,
  disposition,
  events,
  liveness,
}: {
  caller: VisibleSupervisorSession | undefined;
  disposition: SupervisorPinDisposition;
  events: string[];
  liveness: RecordedSessionLiveness;
}): CmuxWorkspaceUnpinDeps {
  return {
    caller,
    forgetRecord: ({ decided }) => {
      events.push(`forget ${decided.session.id}`);
      return "removed";
    },
    holdPinLock: fakePinLock({ events, held: false }),
    label: async ({ workspaceId }) => `cmux:${workspaceId}`,
    readDisposition: () => disposition,
    recordedSessionLiveness: ({ session }) => {
      events.push(`liveness ${session.id}`);
      return liveness;
    },
    targetWorkspaceId: async () => ok("ws-chair"),
    unpinWorkspace: async ({ workspaceId }) => {
      events.push(`unpin ${workspaceId}`);
      return ok(undefined);
    },
  };
}

describe("unpinCmuxWorkspace — the record it may forget", () => {
  it("forgets the record when the caller is the recorded session, never measuring its liveness", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: HOLDER,
          disposition: recordAt({ session: HOLDER, workspaceId: "ws-chair" }),
          events,
          liveness: { kind: "alive", pid: 4242 },
        }),
        workspaceRef: undefined,
      }),
    );

    expect(outcome.record).toStrictEqual({ kind: "forgot", stale: "removed" });
    expect(events).toEqual(["lock", "unpin ws-chair", `forget ${HOLDER.id}`, "release"]);
  });

  it("forgets the record from another session once the recorded one is measured gone", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: OTHER,
          disposition: recordAt({ session: HOLDER, workspaceId: "ws-chair" }),
          events,
          liveness: { kind: "gone" },
        }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({ kind: "forgot", stale: "removed" });
    expect(events).toEqual(["lock", "unpin ws-chair", `liveness ${HOLDER.id}`, `forget ${HOLDER.id}`, "release"]);
  });

  it("takes the flag down but keeps the record of a recorded session still running elsewhere", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: OTHER,
          disposition: recordAt({ session: HOLDER, workspaceId: "ws-chair" }),
          events,
          liveness: { kind: "alive", pid: 4242 },
        }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({
      kind: "kept",
      recorded: HOLDER,
      why: "it is still running (pid 4242) outside this session",
    });
    expect(events).toEqual(["lock", "unpin ws-chair", `liveness ${HOLDER.id}`, "release"]);
    expect(keptRecordLine({ recorded: HOLDER, why: "it is still running (pid 4242) outside this session" })).toBe(
      `cmux unpin: the flag is down but the supervisor pin record stays, still naming Claude Code session ${HOLDER.id} ` +
        "as the supervisor — it is still running (pid 4242) outside this session, and an unpin forgets the record " +
        "only from that session or once it is measured gone; the seat moves to another session only by " +
        "`slopweaver cmux takeover`",
    );
  });

  it("keeps the record when the recorded session's liveness will not read, as a Codex holder's never does", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: undefined,
          disposition: recordAt({ session: CODEX_HOLDER, workspaceId: "ws-chair" }),
          events,
          liveness: { kind: "unmeasured", why: "a Codex thread has no registry to read" },
        }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({
      kind: "kept",
      recorded: CODEX_HOLDER,
      why: "whether it still runs is unmeasured (a Codex thread has no registry to read)",
    });
    expect(events.filter((event) => event.startsWith("forget"))).toStrictEqual([]);
    expect(events).toContain(`liveness ${CODEX_HOLDER.id}`);
  });

  it("leaves a record naming another workspace, calling no forget and measuring nobody's liveness", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: OTHER,
          disposition: recordAt({ session: HOLDER, workspaceId: "ws-elsewhere" }),
          events,
          liveness: { kind: "alive", pid: 4242 },
        }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({ kind: "forgot", stale: "absent" });
    expect(events).toEqual(["lock", "unpin ws-chair", "release"]);
  });

  it("forgets nothing when there is no record, calling no forget at all", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({ caller: HOLDER, disposition: { kind: "absent" }, events, liveness: { kind: "gone" } }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({ kind: "forgot", stale: "absent" });
    expect(events).toEqual(["lock", "unpin ws-chair", "release"]);
  });

  it("takes the flag down but keeps a record that will not read, naming the way back", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({
        deps: fakes({
          caller: HOLDER,
          disposition: {
            kind: "unreadable",
            named: [HOLDER],
            why: "the supervisor pin does not parse as one record shape",
          },
          events,
          liveness: { kind: "gone" },
        }),
        workspaceRef: "ws-chair",
      }),
    );

    expect(outcome.record).toStrictEqual({
      kind: "kept-unread",
      why: "the supervisor pin does not parse as one record shape",
    });
    expect(events).toEqual(["lock", "unpin ws-chair", "release"]);
    expect(keptUnreadRecordLine({ why: "the supervisor pin does not parse as one record shape" })).toBe(
      "cmux unpin: the flag is down but the supervisor pin record stays: it would not read, so an unpin cannot tell " +
        "whose it is and forgets nothing (the supervisor pin does not parse as one record shape); the way back: " +
        "the session that believes it is the chair, from its own tab, repairs or removes the record " +
        "(`$SLOPWEAVER_HOME/sessions/supervisor-pin.json`)",
    );
  });

  it("hands the forget exactly the record the strict read decided on", async () => {
    const decided: SupervisorPinRecord[] = [];
    const disposition = recordAt({ session: HOLDER, workspaceId: "ws-chair" });
    const deps = fakes({ caller: HOLDER, disposition, events: [], liveness: { kind: "gone" } });
    unwrap(
      await unpinCmuxWorkspace({
        deps: {
          ...deps,
          forgetRecord: (options) => {
            decided.push(options.decided);
            return "removed";
          },
        },
        workspaceRef: "ws-chair",
      }),
    );

    expect(decided).toStrictEqual([
      {
        pinnedAtIso: "2026-12-05T01:00:00.000Z",
        session: HOLDER,
        workspaceId: "ws-chair",
        workspaceRef: "workspace:ws-chair",
      },
    ]);
  });
});
