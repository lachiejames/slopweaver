/**
 * The host-neutral takeover decision: which predecessor holds the seat — the session the supervisor pin record
 * names, never whatever cmux's `pinned` flag shows. Plain values in, plain values out. The app caller's sweep witness
 * and its predecessor's ledger row are `takeoverSeatApp.test.ts`'s.
 */
import { describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import {
  resolveAppPredecessorPastUnreadableCmux,
  resolveTakeoverPredecessor,
  TakeoverResolutionErrors,
} from "../../../supervisor/takeoverSeat.js";

const APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f61";
/** The session the record names: the predecessor, wherever it is hosted. */
const SESSION = { host: "claude-code", id: "a0000013-0000-4000-8000-000000000014" } as const;
/** The session taking the seat, never the one recorded unless a case says so. */
const CALLER_SESSION = { host: "claude-code", id: "a0000013-0000-4000-8000-000000000099" } as const;
const AT = "2026-11-09T01:00:00.000Z";
const ABSENT: SupervisorPinDisposition = { kind: "absent" };
const UNREADABLE: SupervisorPinDisposition = { kind: "unreadable", named: [], why: "it does not parse" };
const APP_RECORD: SupervisorPinDisposition = {
  kind: "pin",
  record: { appSessionId: APP_ID, pinnedAtIso: AT, session: SESSION },
};
const CMUX_CALLER = { kind: "cmux", workspaceId: "own" } as const;
const APP_CALLER = { appSessionId: OTHER_APP_ID, kind: "app" } as const;

/** A readable cmux record naming `session` in the workspace given. */
function cmuxRecord({
  workspaceId,
  workspaceRef,
  session = SESSION,
}: {
  workspaceId: string;
  workspaceRef: string;
  session?: { readonly host: "claude-code" | "codex"; readonly id: string };
}): SupervisorPinDisposition {
  return { kind: "pin", record: { pinnedAtIso: AT, session, workspaceId, workspaceRef } };
}

/** One workspace row with just the fields these decisions read. */
function workspace(
  over: Partial<CmuxWorkspaceSummary> & { workspaceId: string; workspaceRef: string },
): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/repo",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: undefined,
    windowId: "window:1",
    ...over,
  };
}

describe("resolveTakeoverPredecessor, a cmux caller: the record names the predecessor", () => {
  it("refuses when nothing is recorded and nothing is pinned", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: ABSENT,
        session: CALLER_SESSION,
        workspaces: [workspace({ workspaceId: "own", workspaceRef: "workspace:1" })],
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.none());
    expect(refused.message).toBe(
      "no supervisor pin record names a session, so there is no predecessor to take over from — a cmux pin with no " +
        "record names nobody; record this session with `slopweaver cmux pin`",
    );
  });

  it("refuses a cmux pin with no record behind it: the flag names nobody", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: ABSENT,
        session: CALLER_SESSION,
        workspaces: [
          workspace({ workspaceId: "own", workspaceRef: "workspace:1" }),
          workspace({ pinned: true, workspaceId: "flagged", workspaceRef: "workspace:2" }),
        ],
      }),
    );
    expect(refused.code).toBe("NO_PREDECESSOR");
  });

  it("refuses two cmux pins with no record as no predecessor, never as two supervisors", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: ABSENT,
        session: CALLER_SESSION,
        workspaces: [
          workspace({ pinned: true, workspaceId: "own", workspaceRef: "workspace:1" }),
          workspace({ pinned: true, workspaceId: "other", workspaceRef: "workspace:2" }),
        ],
      }),
    );
    expect(refused.code).toBe("NO_PREDECESSOR");
  });

  it("refuses a record naming this very session, wherever cmux's flag is", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: cmuxRecord({ session: CALLER_SESSION, workspaceId: "own", workspaceRef: "workspace:1" }),
        session: CALLER_SESSION,
        workspaces: [
          workspace({ workspaceId: "own", workspaceRef: "workspace:1" }),
          workspace({ pinned: true, workspaceId: "flagged", workspaceRef: "workspace:2" }),
        ],
      }),
    );
    expect(refused.code).toBe("PREDECESSOR_IS_CALLER");
    expect(refused.message).toBe(
      "the supervisor pin record already names this session, at workspace:1 — nothing to take over",
    );
  });

  it("refuses a record naming another session in this very workspace as a re-record, not a takeover", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: cmuxRecord({ workspaceId: "own", workspaceRef: "workspace:1" }),
        session: CALLER_SESSION,
        workspaces: [workspace({ pinned: true, workspaceId: "own", workspaceRef: "workspace:1" })],
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.atCaller({ label: "workspace:1", session: SESSION }));
    expect(refused.code).toBe("PREDECESSOR_AT_CALLER");
  });

  it("resolves the recorded workspace when cmux lists it pinned", () => {
    const disposition = cmuxRecord({ workspaceId: "predecessor", workspaceRef: "workspace:2" });
    const predecessor = workspace({ pinned: true, workspaceId: "predecessor", workspaceRef: "workspace:2" });
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition,
      session: CALLER_SESSION,
      workspaces: [workspace({ workspaceId: "own", workspaceRef: "workspace:1" }), predecessor],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "cmux",
      pin: { pinnedAtIso: AT, session: SESSION, workspaceId: "predecessor", workspaceRef: "workspace:2" },
      workspace: predecessor,
    });
  });

  it("resolves the recorded workspace cmux lists UNPINNED: a live chair is live, pinned or not", () => {
    const unpinned = workspace({ workspaceId: "predecessor", workspaceRef: "workspace:9" });
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: cmuxRecord({ workspaceId: "predecessor", workspaceRef: "workspace:9" }),
      session: CALLER_SESSION,
      workspaces: [unpinned],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "cmux",
      pin: { pinnedAtIso: AT, session: SESSION, workspaceId: "predecessor", workspaceRef: "workspace:9" },
      workspace: unpinned,
    });
  });

  it("resolves the recorded workspace, never a different one cmux's flag is on", () => {
    const recorded = workspace({ workspaceId: "recorded", workspaceRef: "workspace:3" });
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: cmuxRecord({ workspaceId: "recorded", workspaceRef: "workspace:3" }),
      session: CALLER_SESSION,
      workspaces: [workspace({ pinned: true, workspaceId: "flagged", workspaceRef: "workspace:2" }), recorded],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "cmux",
      pin: { pinnedAtIso: AT, session: SESSION, workspaceId: "recorded", workspaceRef: "workspace:3" },
      workspace: recorded,
    });
  });

  it("matches on host AND id: the caller's id recorded under another host is another session", () => {
    const codexSameId = { host: "codex", id: CALLER_SESSION.id } as const;
    const predecessor = workspace({ workspaceId: "predecessor", workspaceRef: "workspace:2" });
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: cmuxRecord({ session: codexSameId, workspaceId: "predecessor", workspaceRef: "workspace:2" }),
      session: CALLER_SESSION,
      workspaces: [predecessor],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "cmux",
      pin: { pinnedAtIso: AT, session: codexSameId, workspaceId: "predecessor", workspaceRef: "workspace:2" },
      workspace: predecessor,
    });
  });

  it("refuses an unreadable record even beside a cmux pin, since it could name anyone", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: CMUX_CALLER,
        disposition: UNREADABLE,
        session: CALLER_SESSION,
        workspaces: [workspace({ pinned: true, workspaceId: "predecessor", workspaceRef: "workspace:2" })],
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.unreadable({ why: "it does not parse" }));
  });

  it("resolves a cmux record whose workspace cmux no longer lists as a GONE predecessor, never as absent", () => {
    const record = { pinnedAtIso: AT, session: SESSION, workspaceId: "gone", workspaceRef: "workspace:9" };
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: { kind: "pin", record },
      session: CALLER_SESSION,
      workspaces: [workspace({ workspaceId: "own", workspaceRef: "workspace:1" })],
    });
    expect(unwrap(resolved)).toEqual({ kind: "gone-cmux", pin: record });
  });
});

describe("resolveTakeoverPredecessor, the app arm", () => {
  it("resolves an app record beside a cmux pin elsewhere, which names nobody, never as two supervisors", () => {
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: APP_RECORD,
      session: CALLER_SESSION,
      workspaces: [workspace({ pinned: true, workspaceId: "flagged", workspaceRef: "workspace:2" })],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "app",
      pin: { appSessionId: APP_ID, pinnedAtIso: AT, session: SESSION },
    });
  });

  it("resolves the app record when cmux has nothing pinned", () => {
    const resolved = resolveTakeoverPredecessor({
      caller: CMUX_CALLER,
      disposition: APP_RECORD,
      session: CALLER_SESSION,
      workspaces: [],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "app",
      pin: { appSessionId: APP_ID, pinnedAtIso: AT, session: SESSION },
    });
  });

  it("resolves a cmux record for an app caller", () => {
    const predecessor = workspace({ workspaceId: "predecessor", workspaceRef: "workspace:2" });
    const resolved = resolveTakeoverPredecessor({
      caller: APP_CALLER,
      disposition: cmuxRecord({ workspaceId: "predecessor", workspaceRef: "workspace:2" }),
      session: CALLER_SESSION,
      workspaces: [predecessor],
    });
    expect(unwrap(resolved)).toEqual({
      kind: "cmux",
      pin: { pinnedAtIso: AT, session: SESSION, workspaceId: "predecessor", workspaceRef: "workspace:2" },
      workspace: predecessor,
    });
  });

  it("refuses an app caller over a cmux pin with no record behind it", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: APP_CALLER,
        disposition: ABSENT,
        session: CALLER_SESSION,
        workspaces: [workspace({ pinned: true, workspaceId: "flagged", workspaceRef: "workspace:2" })],
      }),
    );
    expect(refused.code).toBe("NO_PREDECESSOR");
  });

  it("refuses an app caller whose own session is the one recorded", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: { appSessionId: APP_ID, kind: "app" },
        disposition: APP_RECORD,
        session: SESSION,
        workspaces: [],
      }),
    );
    expect(refused.message).toBe(
      `the supervisor pin record already names this session, at app:${APP_ID} — nothing to take over`,
    );
  });

  it("refuses a record naming another session in this very app session as a re-record", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: { appSessionId: APP_ID, kind: "app" },
        disposition: APP_RECORD,
        session: CALLER_SESSION,
        workspaces: [],
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.atCaller({ label: `app:${APP_ID}`, session: SESSION }));
  });

  it("refuses an unreadable record when cmux has nothing pinned, since it could name an app session", () => {
    const refused = unwrapErr(
      resolveTakeoverPredecessor({
        caller: APP_CALLER,
        disposition: UNREADABLE,
        session: CALLER_SESSION,
        workspaces: [],
      }),
    );
    expect(refused.code).toBe("PIN_RECORD_UNREADABLE");
  });
});

describe("resolveAppPredecessorPastUnreadableCmux", () => {
  const WHY = "cmux refused this process its socket";
  const CMUX_RECORD = cmuxRecord({ workspaceId: "id-chair", workspaceRef: "workspace:7" });

  it("resolves the app record for an app caller, the one pairing the record alone decides", () => {
    const resolved = resolveAppPredecessorPastUnreadableCmux({
      caller: APP_CALLER,
      cmuxWhy: WHY,
      disposition: APP_RECORD,
      session: CALLER_SESSION,
    });
    expect(unwrap(resolved)).toEqual({ kind: "app", pin: { appSessionId: APP_ID, pinnedAtIso: AT, session: SESSION } });
  });

  it("refuses an app caller with no record as no predecessor: an unrecorded cmux pin names nobody", () => {
    const refused = unwrapErr(
      resolveAppPredecessorPastUnreadableCmux({
        caller: APP_CALLER,
        cmuxWhy: WHY,
        disposition: ABSENT,
        session: CALLER_SESSION,
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.none());
  });

  it("refuses an app caller over a cmux record, the refusal that stands while cmux cannot be read", () => {
    const refused = unwrapErr(
      resolveAppPredecessorPastUnreadableCmux({
        caller: APP_CALLER,
        cmuxWhy: WHY,
        disposition: CMUX_RECORD,
        session: CALLER_SESSION,
      }),
    );
    expect(refused).toEqual(
      TakeoverResolutionErrors.cmuxUnreadable({ label: "workspace:7", needs: "recorded-workspace", why: WHY }),
    );
    expect(refused.message).toContain("names workspace:7, a cmux workspace, which cannot be located or closed");
  });

  it("refuses an app caller over an unreadable record, naming the record rather than cmux", () => {
    const refused = unwrapErr(
      resolveAppPredecessorPastUnreadableCmux({
        caller: APP_CALLER,
        cmuxWhy: WHY,
        disposition: UNREADABLE,
        session: CALLER_SESSION,
      }),
    );
    expect(refused).toEqual(TakeoverResolutionErrors.unreadable({ why: "it does not parse" }));
  });

  it("refuses a cmux caller over an app record, since it would pin cmux through a cmux that cannot be read", () => {
    const refused = unwrapErr(
      resolveAppPredecessorPastUnreadableCmux({
        caller: CMUX_CALLER,
        cmuxWhy: WHY,
        disposition: APP_RECORD,
        session: CALLER_SESSION,
      }),
    );
    expect(refused).toEqual(
      TakeoverResolutionErrors.cmuxUnreadable({ label: `app:${APP_ID}`, needs: "caller-workspace", why: WHY }),
    );
    // An app session is never called a cmux workspace: it is the caller that needed cmux.
    expect(refused.message).toContain(`names app:${APP_ID}, and this cmux session cannot seat itself without it`);
  });

  it("refuses an app caller whose own session is the one recorded", () => {
    const refused = unwrapErr(
      resolveAppPredecessorPastUnreadableCmux({
        caller: { appSessionId: APP_ID, kind: "app" },
        cmuxWhy: WHY,
        disposition: APP_RECORD,
        session: SESSION,
      }),
    );
    expect(refused.code).toBe("PREDECESSOR_IS_CALLER");
  });
});
