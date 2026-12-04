/**
 * The cmux arm of `cmux pin`, and `cmux unpin`, over plain fakes journalling every effect in order: the
 * supervisor-pin lock is the first effect each takes, a held one refuses before anything is read, and it is released
 * on every path. `cmux pin` pins only the caller's own workspace, the record decides, a cmux flag elsewhere neither
 * refuses nor names a holder, and a record that would not write rolls the flag back. No socket, no cmux, no file.
 */
import { describe, expect, it } from "vitest";

import {
  type CmuxWorkspacePinDeps,
  PinWorkspaceErrors,
  pinCmuxWorkspace,
} from "../../../../../cli/commands/cmux/pinWorkspace.js";
import type { StaleRecordOutcome } from "../../../../../cli/commands/cmux/recordPin.js";
import { type CmuxWorkspaceUnpinDeps, unpinCmuxWorkspace } from "../../../../../cli/commands/cmux/unpinWorkspace.js";
import type { CmuxWorkspaceSummary } from "../../../../../cmux/client.js";
import { CmuxErrors } from "../../../../../cmux/errors.js";
import { err, ok, type Result, unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { SessionRecord } from "../../../../../sessions/liveSessions.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import { recordedSessionLivenessOf, reRecordLine } from "../../../../../supervisor/reRecord.js";
import type { SupervisorSessionDetection, VisibleSupervisorSession } from "../../../../../supervisor/session.js";
import { fakePinLock, HELD_LOCK_MESSAGE } from "./pinLockFake.js";

const NOW = "2026-11-27T10:00:00.000Z";
const APP_ID = "a0000120-0000-4000-8000-0000000000a1";
const CALLER: VisibleSupervisorSession = { host: "claude-code", id: "a0000120-0000-4000-8000-0000000000c1" };
const FORMER: VisibleSupervisorSession = { host: "claude-code", id: "a0000120-0000-4000-8000-0000000000c2" };
const CODEX_FORMER: VisibleSupervisorSession = { host: "codex", id: "a0000120-0000-4000-8000-0000000000d1" };
const ACTIVE: SupervisorSessionDetection = { kind: "active", session: CALLER };
/** Every effect that writes to cmux or the record, so a refusal can be shown to have made none of them. */
const WRITE_EVENT = /^(pin|unpin|record-write) /u;

/** One listed workspace. */
function workspace({ id, pinned = false }: { id: string; pinned?: boolean }): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/work/acme",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned,
    selected: false,
    title: undefined,
    windowId: "window-1",
    workspaceId: id,
    workspaceRef: `workspace:${id}`,
  };
}

/** A readable cmux record naming `session` in `workspaceId`. */
function cmuxRecord({
  session,
  workspaceId,
}: {
  session: VisibleSupervisorSession;
  workspaceId: string;
}): SupervisorPinDisposition {
  return { kind: "pin", record: { pinnedAtIso: NOW, session, workspaceId, workspaceRef: `workspace:${workspaceId}` } };
}

/** One registry record bound to its running process. */
function registry({ sessionId, pid }: { sessionId: string; pid: number }): SessionRecord {
  return {
    cwd: "/work/acme",
    entrypoint: "cli",
    kind: "interactive",
    name: "acme",
    pid,
    sessionId,
    startedAtMs: 0,
    status: "idle",
  };
}

/** The cmux arm's fakes, each journalling into `events`; every record write's options are kept in `written`. */
function pinFakes({
  events,
  written = [],
  held = false,
  detection = ACTIVE,
  workspaces = [workspace({ id: "ws-own" })],
  disposition = { kind: "absent" },
  pins = true,
  writes = true,
  unpinRefused = [],
  live = ok([]),
}: {
  events: string[];
  written?: Parameters<CmuxWorkspacePinDeps["recordPin"]>[0][];
  held?: boolean;
  detection?: SupervisorSessionDetection;
  workspaces?: readonly CmuxWorkspaceSummary[];
  disposition?: SupervisorPinDisposition;
  pins?: boolean;
  writes?: boolean;
  unpinRefused?: readonly string[];
  live?: Result<readonly SessionRecord[], string>;
}): CmuxWorkspacePinDeps {
  return {
    detection,
    holdPinLock: fakePinLock({ events, held }),
    listWorkspaces: async () => {
      events.push("list");
      return ok(workspaces);
    },
    nowIso: () => NOW,
    pinWorkspace: async ({ workspaceId }) => {
      events.push(`pin ${workspaceId}`);
      return pins
        ? ok(undefined)
        : err(CmuxErrors.malformedReply({ detail: "cmux said no", method: "workspace.action" }));
    },
    readDisposition: () => {
      events.push("record-read");
      return disposition;
    },
    recordedSessionLiveness: ({ session }) => {
      events.push(`liveness ${session.host}:${session.id}`);
      // The real pure judgement over a faked registry read: the caller's own process is pid 200.
      return recordedSessionLivenessOf({ live, ownPids: new Set([200, 1]), session });
    },
    recordPin: (options) => {
      events.push(`record-write ${options.workspaceId}`);
      written.push(options);
      return writes ? ok(undefined) : err("the disk is full");
    },
    targetWorkspaceId: async ({ workspaceRef }) => {
      if (workspaceRef === undefined) {
        events.push("own");
        return ok("ws-own");
      }
      events.push(`target ${workspaceRef}`);
      return ok(workspaceRef);
    },
    unpinWorkspace: async ({ workspaceId }) => {
      events.push(`unpin ${workspaceId}`);
      return unpinRefused.includes(workspaceId)
        ? err(CmuxErrors.malformedReply({ detail: "cmux would not unpin", method: "workspace.action" }))
        : ok(undefined);
    },
  };
}

describe("pinCmuxWorkspace", () => {
  it("refuses on a held lock before any target, cmux or record read", async () => {
    const events: string[] = [];
    const refused = unwrapErr(
      await pinCmuxWorkspace({ deps: pinFakes({ events, held: true }), workspaceRef: undefined }),
    );
    expect(refused.code).toBe("LOCK_CONTENDED");
    expect(refused.message).toBe(HELD_LOCK_MESSAGE);
    expect(events).toEqual(["lock"]);
  });

  it("refuses outside a visible session, before any target is resolved, and releases", async () => {
    const events: string[] = [];
    const refused = unwrapErr(
      await pinCmuxWorkspace({ deps: pinFakes({ detection: { kind: "missing" }, events }), workspaceRef: undefined }),
    );
    expect(refused.code).toBe("PIN_NO_SESSION");
    expect(refused.message).toContain("nothing pinned — neither CLAUDE_CODE_SESSION_ID nor CODEX_THREAD_ID is set");
    expect(events).toEqual(["lock", "release"]);
  });

  it("pins and records the caller's own workspace, holding the lock from the first read through the write", async () => {
    const events: string[] = [];
    const written: Parameters<CmuxWorkspacePinDeps["recordPin"]>[0][] = [];
    expect(unwrap(await pinCmuxWorkspace({ deps: pinFakes({ events, written }), workspaceRef: undefined }))).toEqual({
      cleared: [],
      plan: { kind: "record" },
      ref: "workspace:ws-own",
      session: CALLER,
      uncleared: [],
    });
    expect(written).toEqual([
      {
        detection: ACTIVE,
        nowIso: NOW,
        rerecordedFrom: undefined,
        workspaceId: "ws-own",
        workspaceRef: "workspace:ws-own",
      },
    ]);
    expect(events).toEqual(["lock", "own", "list", "record-read", "pin ws-own", "record-write ws-own", "release"]);
  });

  it("accepts `--workspace` naming the caller's own workspace", async () => {
    const events: string[] = [];
    expect(unwrap(await pinCmuxWorkspace({ deps: pinFakes({ events }), workspaceRef: "ws-own" })).ref).toBe(
      "workspace:ws-own",
    );
    expect(events).toEqual([
      "lock",
      "own",
      "target ws-own",
      "list",
      "record-read",
      "pin ws-own",
      "record-write ws-own",
      "release",
    ]);
  });

  it("refuses `--workspace <other>` with no cmux write and no record write at all", async () => {
    const events: string[] = [];
    const refused = unwrapErr(await pinCmuxWorkspace({ deps: pinFakes({ events }), workspaceRef: "ws-other" }));
    expect(refused).toStrictEqual(PinWorkspaceErrors.otherWorkspace({ workspaceRef: "ws-other" }));
    expect(refused.message).toBe(
      "refused to pin ws-other: the supervisor is the vendor session the pin record names, and this process cannot " +
        "prove which session runs in another workspace — run `slopweaver cmux pin` from inside that workspace, or " +
        "move the seat with `slopweaver cmux takeover`",
    );
    expect(events).toEqual(["lock", "own", "target ws-other", "release"]);
    expect(events.filter((event) => WRITE_EVENT.test(event))).toEqual([]);
  });

  it("never lets a restored flag on another workspace block the pin, and takes it down once recorded", async () => {
    const events: string[] = [];
    const written: Parameters<CmuxWorkspacePinDeps["recordPin"]>[0][] = [];
    const deps = pinFakes({
      events,
      workspaces: [workspace({ id: "ws-own" }), workspace({ id: "ws-chair", pinned: true })],
      written,
    });
    expect(unwrap(await pinCmuxWorkspace({ deps, workspaceRef: undefined }))).toEqual({
      cleared: ["workspace:ws-chair"],
      plan: { kind: "record" },
      ref: "workspace:ws-own",
      session: CALLER,
      uncleared: [],
    });
    // The flagged workspace's session is never named: the record the pin writes names the caller.
    expect(written.map((options) => options.detection.session)).toEqual([CALLER]);
    expect(events).toEqual([
      "lock",
      "own",
      "list",
      "record-read",
      "pin ws-own",
      "record-write ws-own",
      "unpin ws-chair",
      "release",
    ]);
  });

  it("never takes a restored flag on the caller's own workspace for a recorded holder: it records afresh", async () => {
    const events: string[] = [];
    const deps = pinFakes({ events, workspaces: [workspace({ id: "ws-own", pinned: true })] });
    expect(unwrap(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).plan).toStrictEqual({ kind: "record" });
    expect(events).toContain("record-write ws-own");
  });

  it("warns rather than fails when a stale flag elsewhere will not come down", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      events,
      unpinRefused: ["ws-chair"],
      workspaces: [workspace({ id: "ws-own" }), workspace({ id: "ws-chair", pinned: true })],
    });
    const outcome = unwrap(await pinCmuxWorkspace({ deps, workspaceRef: undefined }));
    expect(outcome.cleared).toEqual([]);
    expect(outcome.uncleared).toEqual([
      { ref: "workspace:ws-chair", why: "cmux workspace.action replied with an unusable shape: cmux would not unpin" },
    ]);
  });

  it("refuses a record naming another session in another workspace, pinning nothing — that is a takeover", async () => {
    const events: string[] = [];
    const deps = pinFakes({ disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-chair" }), events });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).code).toBe("OTHER_PIN_RECORDED");
    expect(events).toEqual(["lock", "own", "list", "record-read", "release"]);
  });

  it("refuses a record naming another session in an app session, pinning nothing", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      disposition: { kind: "pin", record: { appSessionId: APP_ID, pinnedAtIso: NOW, session: FORMER } },
      events,
    });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).message).toContain(
      `the supervisor pin record names session ${FORMER.id} at app:${APP_ID}`,
    );
    expect(events).toEqual(["lock", "own", "list", "record-read", "release"]);
  });

  it("refuses an unreadable record, pinning nothing", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse" },
      events,
    });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).code).toBe("PIN_RECORD_UNREADABLE");
    expect(events.filter((event) => WRITE_EVENT.test(event))).toEqual([]);
  });

  it("re-pins the caller's own recorded session in place, and relocates it from another workspace", async () => {
    const same: string[] = [];
    expect(
      unwrap(
        await pinCmuxWorkspace({
          deps: pinFakes({ disposition: cmuxRecord({ session: CALLER, workspaceId: "ws-own" }), events: same }),
          workspaceRef: undefined,
        }),
      ).plan,
    ).toStrictEqual({ kind: "already-recorded" });
    const moved: string[] = [];
    expect(
      unwrap(
        await pinCmuxWorkspace({
          deps: pinFakes({ disposition: cmuxRecord({ session: CALLER, workspaceId: "ws-chair" }), events: moved }),
          workspaceRef: undefined,
        }),
      ).plan,
    ).toStrictEqual({ kind: "relocate" });
    expect(moved).toContain("record-write ws-own");
  });

  it("restores only the flag for a re-pin in place, leaving the record and its pinnedAtIso as written", async () => {
    const events: string[] = [];
    const deps = pinFakes({ disposition: cmuxRecord({ session: CALLER, workspaceId: "ws-own" }), events });
    expect(unwrap(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).plan).toStrictEqual({
      kind: "already-recorded",
    });
    expect(events).toEqual(["lock", "own", "list", "record-read", "pin ws-own", "release"]);
  });

  it("re-records from the recorded workspace under a new session id once the old one is gone, naming both kinds", async () => {
    const events: string[] = [];
    const written: Parameters<CmuxWorkspacePinDeps["recordPin"]>[0][] = [];
    const deps = pinFakes({
      disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-own" }),
      events,
      // The old id survives only on the caller's own process (pid 200), as after a `/clear`.
      live: ok([registry({ pid: 200, sessionId: FORMER.id })]),
      written,
    });
    const outcome = unwrap(await pinCmuxWorkspace({ deps, workspaceRef: undefined }));
    expect(outcome.plan).toStrictEqual({ from: FORMER, kind: "re-record" });
    expect(written.map((options) => options.rerecordedFrom)).toEqual([FORMER]);
    expect(reRecordLine({ from: FORMER, to: outcome.session, where: outcome.ref })).toBe(
      `re-recorded the supervisor at workspace:ws-own from Claude Code session ${FORMER.id} to Claude Code session ` +
        `${CALLER.id} — the same seat under a new session id, not a takeover`,
    );
    expect(events).toEqual([
      "lock",
      "own",
      "list",
      "record-read",
      `liveness claude-code:${FORMER.id}`,
      "pin ws-own",
      "record-write ws-own",
      "release",
    ]);
  });

  it("refuses a re-record while the recorded session still runs elsewhere, with no cmux or record write", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-own" }),
      events,
      live: ok([registry({ pid: 300, sessionId: FORMER.id })]),
    });
    const refused = unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined }));
    expect(refused.code).toBe("RECORDED_SESSION_ALIVE");
    expect(refused.message).toContain("still running (pid 300)");
    expect(events).toEqual(["lock", "own", "list", "record-read", `liveness claude-code:${FORMER.id}`, "release"]);
  });

  it("refuses a re-record when the recorded session is a Codex thread, whose liveness cannot be measured", async () => {
    const events: string[] = [];
    const deps = pinFakes({ disposition: cmuxRecord({ session: CODEX_FORMER, workspaceId: "ws-own" }), events });
    const refused = unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined }));
    expect(refused.code).toBe("RECORDED_SESSION_UNMEASURED");
    expect(refused.message).toContain(`names Codex thread ${CODEX_FORMER.id}`);
    expect(events.filter((event) => WRITE_EVENT.test(event))).toEqual([]);
  });

  it("refuses a re-record when the registry read fails, never taking an unread liveness for gone", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-own" }),
      events,
      live: err("ps would not run"),
    });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).message).toContain(
      "could not be measured (ps would not run)",
    );
    expect(events.filter((event) => WRITE_EVENT.test(event))).toEqual([]);
  });

  it("never re-records from another workspace: a gone session recorded elsewhere is still a takeover", async () => {
    const events: string[] = [];
    const deps = pinFakes({ disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-chair" }), events });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).code).toBe("OTHER_PIN_RECORDED");
    expect(events.some((event) => event.startsWith("liveness "))).toBe(false);
    expect(events.filter((event) => WRITE_EVENT.test(event))).toEqual([]);
  });

  it("refuses a re-record through `--workspace <other>` before reading the record", async () => {
    const events: string[] = [];
    const deps = pinFakes({ disposition: cmuxRecord({ session: FORMER, workspaceId: "ws-chair" }), events });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: "ws-chair" })).code).toBe("PIN_OTHER_WORKSPACE");
    expect(events).toEqual(["lock", "own", "target ws-chair", "release"]);
  });

  it("releases when cmux will not pin, writing no record", async () => {
    const events: string[] = [];
    const refused = unwrapErr(
      await pinCmuxWorkspace({ deps: pinFakes({ events, pins: false }), workspaceRef: undefined }),
    );
    expect(refused.message).toContain("cmux said no");
    expect(events).toEqual(["lock", "own", "list", "record-read", "pin ws-own", "release"]);
  });

  it("fails the pin when the record will not write, rolling back the flag it set before releasing", async () => {
    const events: string[] = [];
    const deps = pinFakes({
      events,
      workspaces: [workspace({ id: "ws-own" }), workspace({ id: "ws-chair", pinned: true })],
      writes: false,
    });
    const refused = unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined }));
    expect(refused).toStrictEqual(
      PinWorkspaceErrors.recordWriteFailed({ ref: "workspace:ws-own", rollback: "unpinned", why: "the disk is full" }),
    );
    expect(refused.message).toBe(
      "nothing recorded — the disk is full; the flag this run set on workspace:ws-own was taken down again",
    );
    // No stale flag elsewhere is touched: nothing durable stands behind this pin.
    expect(events).toEqual([
      "lock",
      "own",
      "list",
      "record-read",
      "pin ws-own",
      "record-write ws-own",
      "unpin ws-own",
      "release",
    ]);
  });

  it("leaves a flag that was already up before the run as it was found when the record will not write", async () => {
    const events: string[] = [];
    const deps = pinFakes({ events, workspaces: [workspace({ id: "ws-own", pinned: true })], writes: false });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).message).toBe(
      "nothing recorded — the disk is full; workspace:ws-own was already pinned before this run, so its flag is " +
        "left as it was found",
    );
    expect(events.filter((event) => event.startsWith("unpin "))).toEqual([]);
  });

  it("names the stale flag and how to clear it when the rollback fails too", async () => {
    const events: string[] = [];
    const deps = pinFakes({ events, unpinRefused: ["ws-own"], writes: false });
    expect(unwrapErr(await pinCmuxWorkspace({ deps, workspaceRef: undefined })).message).toBe(
      "nothing recorded — the disk is full; taking the flag this run set on workspace:ws-own down again failed too " +
        "(cmux workspace.action replied with an unusable shape: cmux would not unpin), so that flag is stale and names " +
        "nobody — clear it with `slopweaver cmux unpin --workspace workspace:ws-own`",
    );
    expect(events.at(-1)).toBe("release");
  });
});

/** The unpin's fakes over a record the caller holds at `ws-chair`, each journalling into `events`. */
function unpinFakes({
  events,
  held = false,
  unpins = true,
  stale = "removed",
}: {
  events: string[];
  held?: boolean;
  unpins?: boolean;
  stale?: StaleRecordOutcome;
}): CmuxWorkspaceUnpinDeps {
  return {
    caller: CALLER,
    forgetRecord: ({ decided }) => {
      events.push(`forget ${decided.session.id}`);
      return stale;
    },
    holdPinLock: fakePinLock({ events, held }),
    readDisposition: () => ({
      kind: "pin",
      record: { pinnedAtIso: NOW, session: CALLER, workspaceId: "ws-chair", workspaceRef: "workspace:1" },
    }),
    recordedSessionLiveness: () => ({ kind: "unmeasured", why: "the caller holds the record" }),
    label: async ({ workspaceId }) => {
      events.push(`label ${workspaceId}`);
      return `cmux:${workspaceId}`;
    },
    targetWorkspaceId: async ({ workspaceRef }) => {
      events.push(`target ${String(workspaceRef)}`);
      return ok("ws-chair");
    },
    unpinWorkspace: async ({ workspaceId }) => {
      events.push(`unpin ${workspaceId}`);
      return unpins
        ? ok(undefined)
        : err(CmuxErrors.malformedReply({ detail: "cmux said no", method: "workspace.action" }));
    },
  };
}

describe("unpinCmuxWorkspace", () => {
  it("refuses on a held lock before resolving any target", async () => {
    const events: string[] = [];
    const refused = unwrapErr(
      await unpinCmuxWorkspace({ deps: unpinFakes({ events, held: true }), workspaceRef: "ws-chair" }),
    );
    expect(refused.message).toBe(HELD_LOCK_MESSAGE);
    expect(events).toEqual(["lock"]);
  });

  it("holds the lock through the unpin and the record it forgets", async () => {
    const events: string[] = [];
    expect(unwrap(await unpinCmuxWorkspace({ deps: unpinFakes({ events }), workspaceRef: "ws-chair" }))).toEqual({
      label: "cmux:ws-chair",
      record: { kind: "forgot", stale: "removed" },
    });
    expect(events).toEqual([
      "lock",
      "target ws-chair",
      "label ws-chair",
      "unpin ws-chair",
      `forget ${CALLER.id}`,
      "release",
    ]);
  });

  it("releases when cmux will not unpin, forgetting nothing", async () => {
    const events: string[] = [];
    const refused = unwrapErr(
      await unpinCmuxWorkspace({ deps: unpinFakes({ events, unpins: false }), workspaceRef: "ws-chair" }),
    );
    expect(refused.message).toContain("cmux said no");
    expect(events).toEqual(["lock", "target ws-chair", "label ws-chair", "unpin ws-chair", "release"]);
  });

  it("releases and carries a record that would not go", async () => {
    const events: string[] = [];
    const outcome = unwrap(
      await unpinCmuxWorkspace({ deps: unpinFakes({ events, stale: "failed" }), workspaceRef: "ws-chair" }),
    );
    expect(outcome.record).toStrictEqual({ kind: "forgot", stale: "failed" });
    expect(events.at(-1)).toBe("release");
  });
});
