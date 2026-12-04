/**
 * The second lifetime tripwire's decorator and its caller read: a held arrow never reaches the harness, a sent one
 * does, and who is sending comes from the environment — an app claim only once the app vouches for it.
 */
import { describe, expect, it } from "vitest";
import { err, ok, type Result, unwrapErr } from "../../../lib/result.js";
import { APP_SESSION_ID_ENV, type AppHarnessResponse } from "../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";
import {
  type MessageArrowGuardDeps,
  messageArrowGuardedHarness,
  resolveMessageCaller,
} from "../../../sessionHarness/messageArrowGuard.js";
import type { HarnessSession, SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
const CLAUDE_ID = "a0000107-0000-4000-8000-0000000000c1";

const SEAT: HarnessSession = {
  description: undefined,
  directory: "/work/acme",
  groupId: "window:1",
  handle: "workspace:7",
  id: "ws-seat",
  latestConversationMessage: undefined,
  latestSubmittedAtIso: undefined,
  latestSubmittedMessage: undefined,
  pinned: false,
  selected: false,
  title: "acme-run",
};

const PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    pinnedAtIso: "2026-12-02T00:00:00.000Z",
    session: { host: "claude-code", id: "sess-chair" },
    workspaceId: "ws-chair",
    workspaceRef: "workspace:1",
  },
};

/** A harness whose message always goes through, recording each text that reached it. */
function recordingFake(): { readonly harness: SessionHarness; readonly reached: string[] } {
  const reached: string[] = [];
  const unsupported = () => Promise.resolve(ok(undefined));
  const harness: SessionHarness = {
    close: () => Promise.resolve(ok({ forced: false, kind: "closed" as const })),
    interrupt: unsupported,
    list: () => Promise.resolve(ok([SEAT])),
    message: ({ text }) => {
      reached.push(text);
      return Promise.resolve(ok({ disposition: "submitted" as const, interrupted: false }));
    },
    park: ({ target }) => Promise.resolve(ok({ forced: false, kind: "parked" as const, session: target.session })),
    pressStop: unsupported,
    resolve: () => Promise.resolve(ok({ session: SEAT })),
  };
  return { harness, reached };
}

/** Deps answering one caller, running the recorded chair's session, and the pin above. */
function depsFor({ id }: { id: string }): MessageArrowGuardDeps {
  return {
    caller: async () => ({ host: "cmux", id, kind: "session", vendor: { host: "claude-code", id: "sess-chair" } }),
    pin: () => PIN,
  };
}

/** A transport answering one scripted outcome. */
function scripted({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }): {
  transport: AppTransport;
  asked: string[];
} {
  const asked: string[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request.kind);
    return answer;
  };
  return { asked, transport };
}

const NEVER_ASKED = scripted({ answer: err({ code: "UNREACHED", kind: "refused", message: "never asked" }) });

describe("messageArrowGuardedHarness", () => {
  it("sends the chair's message to a seat through to the harness", async () => {
    const { harness, reached } = recordingFake();
    const guarded = messageArrowGuardedHarness({ deps: depsFor({ id: "ws-chair" }), harness });
    const sent = await guarded.message({ delivery: "turn", target: { session: SEAT }, text: "carry on" });
    expect(sent.isOk()).toBe(true);
    expect(reached).toEqual(["carry on"]);
  });

  it("holds a seat's message to another seat before the harness sees it", async () => {
    const { harness, reached } = recordingFake();
    const guarded = messageArrowGuardedHarness({ deps: depsFor({ id: "ws-other" }), harness });
    const held = unwrapErr(await guarded.message({ delivery: "turn", target: { session: SEAT }, text: "psst" }));
    expect(held.code).toBe("MESSAGE_ARROW_HELD");
    expect(held.message).toContain("a session never messages another session");
    expect(reached).toEqual([]);
  });
});

describe("resolveMessageCaller", () => {
  it("reads a cmux workspace when no app session is claimed, asking the app nothing", async () => {
    expect(
      await resolveMessageCaller({ env: { CMUX_WORKSPACE_ID: " ws-7 " }, transport: NEVER_ASKED.transport }),
    ).toEqual({ host: "cmux", id: "ws-7", kind: "session" });
    expect(NEVER_ASKED.asked).toEqual([]);
  });

  it("carries the vendor session the environment names beside the cmux workspace", async () => {
    const env = { CLAUDE_CODE_SESSION_ID: CLAUDE_ID, CMUX_WORKSPACE_ID: "ws-7" };
    expect(await resolveMessageCaller({ env, transport: NEVER_ASKED.transport })).toStrictEqual({
      host: "cmux",
      id: "ws-7",
      kind: "session",
      vendor: { host: "claude-code", id: CLAUDE_ID },
    });
  });

  it("reads no session from an environment naming neither host", async () => {
    expect(await resolveMessageCaller({ env: { CMUX_WORKSPACE_ID: "" }, transport: NEVER_ASKED.transport })).toEqual({
      kind: "none",
    });
  });

  it("reads an app session only once the app vouches for it", async () => {
    const snapshot = {
      directory: "/work/acme",
      handle: `app:${APP_ID}`,
      ledgerKey: "abc-1",
      openedAtIso: "2026-12-02T01:00:00.000Z",
      sessionId: APP_ID,
      state: "idle",
      title: "abc-1",
      vendor: "claude",
    } as const;
    const { asked, transport } = scripted({ answer: ok({ kind: "session-origin", session: snapshot }) });
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    expect(await resolveMessageCaller({ env, transport })).toEqual({
      host: "app",
      id: APP_ID,
      kind: "session",
      vendor: { host: "claude-code", id: CLAUDE_ID },
    });
    expect(asked).toEqual(["session.origin"]);
  });

  it("reads an app claim the app refuses as unproven, never as no session", async () => {
    const { transport } = scripted({ answer: err({ code: "ORIGIN_REFUSED", kind: "refused", message: "no match" }) });
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    const caller = await resolveMessageCaller({ env, transport });
    expect(caller.kind).toBe("unproven");
  });

  it("reads an app claim beside a cmux workspace as unproven", async () => {
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID, CMUX_WORKSPACE_ID: "ws-7" };
    const caller = await resolveMessageCaller({ env, transport: NEVER_ASKED.transport });
    expect(caller.kind).toBe("unproven");
  });
});
