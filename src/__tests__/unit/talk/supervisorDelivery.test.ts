/**
 * A relay typed into the supervisor's chat — the target the pin record locates, the recorded session seen in it, the
 * composer refusal, the line, and the whole delivery driven against a hand-built fake client with no socket and no
 * clock. cmux's pin flag and title never pick a target: a flagged, titled workspace with no record behind it is typed
 * nothing, and the record's workspace running another session is typed nothing.
 *
 * The composer grids are the REAL frozen `terminal.replay` captures under `src/__tests__/fixtures/composer/`,
 * for the reason `unit/cmux/reach.test.ts` gives: the typed/placeholder distinction is a drawing attribute,
 * and a hand-built grid would test the refusal against a shape the terminal never produced.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { CmuxClient, CmuxProcess, CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { CmuxErrors } from "../../../cmux/errors.js";
import { type CmuxRenderGrid, parseRenderGrid } from "../../../cmux/renderGrid.js";
import { err, ok, unwrap } from "../../../lib/result.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { chairHostOf } from "../../../talk/chairHost.js";
import { composerRefusal, deliveryOfDisposition, listRefusalOf, sendFailureOf } from "../../../talk/deliveryOutcome.js";
import { relayTurnLine } from "../../../talk/relayTurnLine.js";
import {
  type ClaudeSessionsOn,
  deliverRelayToSupervisor,
  deliveryWithoutCmux,
  recordedSessionRefusal,
  supervisorTargetOf,
} from "../../../talk/supervisorDelivery.js";

import { hostOverFake, INSTANT_WAITS } from "../sessionHarness/fakeCmux.js";
import { TURN } from "./relayLineFixture.js";

const FIXTURES = join(import.meta.dirname, "../../fixtures/composer");
const AT = "2026-09-23T13:10:00.000Z";
const IDLE_SCREEN = ["❯ ", "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 3 agents"].join("\n");

/** One frozen capture, parsed by the real parser. */
function grid({ shape }: { shape: string }): CmuxRenderGrid {
  const value: unknown = JSON.parse(readFileSync(join(FIXTURES, `${shape}.json`), "utf8"));
  return unwrap(parseRenderGrid({ value }));
}

/** A workspace summary with only the fields the target cares about set. */
function workspace({ ref, pinned, title }: { ref: string; pinned: boolean; title: string }): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/tmp",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned,
    selected: false,
    title,
    windowId: "window-1",
    workspaceId: `id-${ref}`,
    workspaceRef: ref,
  };
}

const CHAIR = workspace({ pinned: true, ref: "workspace:1", title: "/slopweaver:supervisor" });
const WORKER = workspace({ pinned: false, ref: "workspace:7", title: "a worker" });

/** The session the pin record names, and another one a reused workspace could be running instead. */
const CHAIR_SESSION = "a0000107-0000-4000-8000-0000000000c1";
const OTHER_SESSION = "a0000107-0000-4000-8000-0000000000c2";
/** The pid cmux reports for the located workspace's tab. */
const CHAIR_PID = 4242;

/** The pin record's fields for a session in the CHAIR workspace, its holder left to each case. */
const CHAIR_LOCATION = { pinnedAtIso: AT, workspaceId: CHAIR.workspaceId, workspaceRef: CHAIR.workspaceRef } as const;

/** A strict pin record naming a Claude session in the CHAIR workspace. */
const CMUX_RECORD: SupervisorPinDisposition = {
  kind: "pin",
  record: { ...CHAIR_LOCATION, session: { host: "claude-code", id: CHAIR_SESSION } },
};

const NO_RECORD: SupervisorPinDisposition = { kind: "absent" };

/** A strict pin record naming a Codex thread in the CHAIR workspace. */
const CODEX_RECORD: SupervisorPinDisposition = {
  kind: "pin",
  record: { ...CHAIR_LOCATION, session: { host: "codex", id: CHAIR_SESSION } },
};

/** One process in a workspace's tree, as cmux reports it; its pid matters to no case here. */
function proc({ name, children = [] }: { name: string; children?: readonly CmuxProcess[] }): CmuxProcess {
  return { children, name, pid: 1 };
}

/** A registry join answering the given session ids for every pid it is handed, recording what it was asked. */
function sessionsOn({ ids }: { ids: readonly string[] }): {
  readonly registry: ClaudeSessionsOn;
  readonly asked: number[][];
} {
  const asked: number[][] = [];
  const registry: ClaudeSessionsOn = ({ pids }) => {
    asked.push([...pids]);
    return { kind: "resolved", sessions: ids.map((sessionId) => ({ pid: CHAIR_PID, sessionId })) };
  };
  return { asked, registry };
}

/**
 * A fake client over a workspace list and one composer grid, recording every line sent and every list call, as the
 * host surface. The located workspace's tab reports {@link CHAIR_PID}, and the process trees a case hands it.
 */
function fakeClient({
  workspaces,
  composer,
  trees = [],
}: {
  workspaces: readonly CmuxWorkspaceSummary[];
  composer: CmuxRenderGrid;
  trees?: readonly CmuxProcess[];
}): {
  readonly client: ReturnType<typeof hostOverFake>;
  readonly sent: string[];
  readonly listed: number[];
} {
  const sent: string[] = [];
  const listed: number[] = [];
  const client = {
    close: () => undefined,
    closeWorkspace: () => Promise.resolve(ok(undefined)),
    createWorkspace: () =>
      Promise.resolve(ok({ surfaceId: "s", surfaceRef: "surface:1", workspaceId: "w", workspaceRef: "workspace:1" })),
    identify: () =>
      Promise.resolve(
        ok({ surfaceId: undefined, surfaceRef: undefined, workspaceId: undefined, workspaceRef: undefined }),
      ),
    interruptTurn: () => Promise.resolve(ok(undefined)),
    listWorkspaces: () => {
      listed.push(listed.length);
      return Promise.resolve(ok(workspaces));
    },
    pinWorkspace: () => Promise.resolve(ok(undefined)),
    processTree: () => Promise.resolve(ok([])),
    workspaceTop: () => Promise.resolve(ok({ surfaces: 1, trees, ttys: [], unattributedTtyPids: [CHAIR_PID] })),
    readResumeBinding: () => Promise.resolve(ok(undefined)),
    readScreen: () => Promise.resolve(ok(IDLE_SCREEN)),
    readScreenGrid: () => Promise.resolve(ok(composer)),
    renameWorkspace: () => Promise.resolve(ok(undefined)),
    resolveWorkspace: () =>
      Promise.resolve(err(CmuxErrors.callFailed({ cmuxCode: "not_found", message: "n/a", method: "workspace.list" }))),
    sendLine: ({ text }: { text: string }) => {
      sent.push(text);
      return Promise.resolve(ok(undefined));
    },
    submitComposer: () => Promise.resolve(ok(undefined)),
    unpinWorkspace: () => Promise.resolve(ok(undefined)),
    listWorkspacesStrict: () => Promise.resolve(ok([])),
    topologyStrict: () => Promise.resolve(ok({ surfacePids: [], workspaceRefs: [] })),
    workspaceSurface: () =>
      Promise.resolve(err(CmuxErrors.callFailed({ cmuxCode: "not_found", message: "n/a", method: "pane.list" }))),
  } satisfies CmuxClient;
  return { client: hostOverFake({ client }), listed, sent };
}

/** Why no record is nobody, as every refusal of it reads. */
const NOBODY_WHY =
  "no supervisor is recorded — the supervisor pin record is absent, so no workspace is the supervisor whatever cmux flags pinned";

describe("supervisorTargetOf", () => {
  it("locates the record's workspace by its id, with the session it must be running", () => {
    expect(
      supervisorTargetOf({ chair: chairHostOf({ disposition: CMUX_RECORD }), workspaces: [WORKER, CHAIR] }),
    ).toEqual({ kind: "located", session: { host: "claude-code", id: CHAIR_SESSION }, workspace: CHAIR });
  });

  it("locates the record's workspace though cmux shows it neither pinned nor titled — the flag is display", () => {
    const unflagged = { ...CHAIR, pinned: false, title: "anything" };
    expect(supervisorTargetOf({ chair: chairHostOf({ disposition: CMUX_RECORD }), workspaces: [unflagged] })).toEqual({
      kind: "located",
      session: { host: "claude-code", id: CHAIR_SESSION },
      workspace: unflagged,
    });
  });

  it("finds nobody when cmux shows a pinned, titled workspace but no record exists", () => {
    expect(supervisorTargetOf({ chair: chairHostOf({ disposition: NO_RECORD }), workspaces: [CHAIR] })).toEqual({
      kind: "none",
      refusal: "no-pinned-supervisor",
      why: NOBODY_WHY,
    });
  });

  it("never picks a flagged workspace when the record's own workspace is not listed", () => {
    expect(supervisorTargetOf({ chair: chairHostOf({ disposition: CMUX_RECORD }), workspaces: [WORKER] })).toEqual({
      kind: "none",
      refusal: "supervisor-not-located",
      why: "the recorded supervisor's workspace (workspace:1) is not among cmux's live workspaces",
    });
  });

  it("is unresolved, never nobody, for a record that will not read", () => {
    const chair = chairHostOf({ disposition: { kind: "unreadable", named: [], why: "torn" } });
    expect(supervisorTargetOf({ chair, workspaces: [CHAIR] })).toEqual({
      kind: "none",
      refusal: "supervisor-record-unreadable",
      why: "the supervisor pin record will not read (torn), so who the supervisor is is unresolved",
    });
  });

  it("never routes an app chair through cmux", () => {
    const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
    const chair = chairHostOf({
      disposition: {
        kind: "pin",
        record: { appSessionId: APP_ID, pinnedAtIso: AT, session: { host: "claude-code", id: CHAIR_SESSION } },
      },
    });
    expect(supervisorTargetOf({ chair, workspaces: [CHAIR] })).toEqual({
      kind: "none",
      refusal: "supervisor-not-located",
      why: `the recorded supervisor is a desktop app session (app:${APP_ID}), reached only through its own courier, never typed into through cmux`,
    });
  });
});

describe("recordedSessionRefusal", () => {
  const target = { kind: "located", session: { host: "claude-code", id: CHAIR_SESSION }, workspace: CHAIR } as const;

  it("lets the record's own session through", () => {
    const observed = {
      kind: "observed",
      sessions: [
        { host: "claude-code", id: OTHER_SESSION },
        { host: "claude-code", id: CHAIR_SESSION },
      ],
    } as const;
    expect(recordedSessionRefusal({ disposition: CMUX_RECORD, observed, target })).toBe(undefined);
  });

  it("refuses the record's workspace when another session runs in it", () => {
    const observed = { kind: "observed", sessions: [{ host: "claude-code", id: OTHER_SESSION }] } as const;
    expect(recordedSessionRefusal({ disposition: CMUX_RECORD, observed, target })).toEqual({
      refusal: "supervisor-session-unconfirmed",
      why: `workspace:1 is the recorded supervisor's workspace, but it runs ${OTHER_SESSION}, not the recorded supervisor session (${CHAIR_SESSION})`,
    });
  });

  it("refuses the same id under another host", () => {
    const observed = { kind: "observed", sessions: [{ host: "codex", id: CHAIR_SESSION }] } as const;
    expect(recordedSessionRefusal({ disposition: CMUX_RECORD, observed, target })!.refusal).toBe(
      "supervisor-session-unconfirmed",
    );
  });

  it("refuses a workspace running no registered session — a restored shell", () => {
    const observed = { kind: "observed", sessions: [] } as const;
    expect(recordedSessionRefusal({ disposition: CMUX_RECORD, observed, target })).toEqual({
      refusal: "supervisor-session-unconfirmed",
      why: `workspace:1 is the recorded supervisor's workspace, but it runs no registered Claude session, not the recorded supervisor session (${CHAIR_SESSION})`,
    });
  });

  it("refuses when the sessions could not be looked for, never assuming the recorded one is there", () => {
    const observed = { kind: "unobserved", why: "the registry would not read" } as const;
    expect(recordedSessionRefusal({ disposition: CMUX_RECORD, observed, target })).toEqual({
      refusal: "supervisor-session-unconfirmed",
      why: `the recorded supervisor session (${CHAIR_SESSION}) could not be looked for in workspace:1: the registry would not read`,
    });
  });
});

describe("deliveryWithoutCmux", () => {
  it("settles no record as nobody without cmux", () => {
    expect(deliveryWithoutCmux({ disposition: NO_RECORD, nowIso: () => AT, via: "courier" })).toEqual({
      atIso: AT,
      detail: `not typed: ${NOBODY_WHY}`,
      kind: "skipped",
      refusal: "no-pinned-supervisor",
      via: "courier",
    });
  });

  it("leaves a cmux record to the cmux delivery", () => {
    expect(deliveryWithoutCmux({ disposition: CMUX_RECORD, nowIso: () => AT, via: "direct" })).toBe(undefined);
  });
});

describe("composerRefusal", () => {
  it("refuses a box holding the owner's unsent words", () => {
    expect(composerRefusal({ composer: { kind: "typed", text: "half a thought" } })).toEqual({
      refusal: "composer-busy",
      why: "the owner has unsent words in the supervisor's box, and a paste would splice into them",
    });
  });

  it("refuses a box it could not read", () => {
    expect(composerRefusal({ composer: { kind: "unreadable", reason: "no cursor" } })).toEqual({
      refusal: "composer-unreadable",
      why: "the supervisor's box could not be read (no cursor), and an unread box is not an empty one",
    });
  });

  it("types into an empty box, a placeholder or a machine suggestion", () => {
    expect(composerRefusal({ composer: { kind: "empty" } })).toBe(undefined);
    expect(composerRefusal({ composer: { kind: "placeholder", text: 'Try "x"' } })).toBe(undefined);
    expect(composerRefusal({ composer: { kind: "suggestion", text: "run tests" } })).toBe(undefined);
  });
});

describe("deliveryOfDisposition", () => {
  it("never calls a strand typed", () => {
    const kindOf = ({ disposition }: { disposition: "stranded" | "resubmitted" | "queued" | "unknown" }): string =>
      deliveryOfDisposition({ atIso: AT, disposition, targetLabel: "workspace:1", via: "direct" }).kind;
    expect(kindOf({ disposition: "stranded" })).toBe("stranded");
    expect(kindOf({ disposition: "resubmitted" })).toBe("typed");
    expect(kindOf({ disposition: "queued" })).toBe("queued");
    expect(kindOf({ disposition: "unknown" })).toBe("unconfirmed");
  });

  it("names the process that typed it", () => {
    expect(
      deliveryOfDisposition({ atIso: AT, disposition: "submitted", targetLabel: "workspace:1", via: "courier" }),
    ).toEqual({
      atIso: AT,
      detail: "typed into the supervisor's chat (workspace:1) as a turn from the owner",
      kind: "typed",
      via: "courier",
    });
  });
});

describe("listRefusalOf", () => {
  it("classes cmux's refusal of a process it did not start as access denied", () => {
    const error = CmuxErrors.accessDenied({
      refusal: "Access denied - only processes started inside cmux can connect",
      socketPath: "/tmp/cmux.sock",
    });
    expect(listRefusalOf({ error })).toBe("cmux-access-denied");
  });

  it("classes any other socket failure as unreachable", () => {
    const error = CmuxErrors.socketUnavailable({ detail: "connect ENOENT", socketPath: "/tmp/cmux.sock" });
    expect(listRefusalOf({ error })).toBe("cmux-unreachable");
  });
});

describe("sendFailureOf", () => {
  it.each([
    [
      "a connection lost",
      CmuxErrors.socketUnavailable({ detail: "the connection closed", socketPath: "/tmp/cmux.sock" }),
    ],
    ["a call timed out", CmuxErrors.timedOut({ method: "surface.send_key", timeoutMs: 5_000 })],
    [
      "a reply it could not read",
      CmuxErrors.malformedReply({ detail: "a success frame with no result", method: "surface.send_key" }),
    ],
  ])("records %s mid-send as unconfirmed, never as only reaching the board", (_, error) => {
    expect(sendFailureOf({ atIso: AT, error, via: "direct" })).toEqual({
      atIso: AT,
      detail: `cmux lost the line mid-send, so it may or may not be in the supervisor's chat: ${error.message}`,
      kind: "unconfirmed",
      via: "direct",
    });
  });

  it("records cmux answering that it did not take the call as failed", () => {
    const error = CmuxErrors.callFailed({
      cmuxCode: "invalid_params",
      message: "no such surface",
      method: "surface.send_text",
    });
    expect(sendFailureOf({ atIso: AT, error, via: "courier" })).toEqual({
      atIso: AT,
      detail: `cmux refused the line: ${error.message}`,
      kind: "failed",
      refusal: "cmux-send-failed",
      via: "courier",
    });
  });
});

describe("deliverRelayToSupervisor", () => {
  it("types the line into an empty box once the recorded session is seen in the record's workspace", async () => {
    const { client, sent } = fakeClient({ composer: grid({ shape: "placeholder" }), workspaces: [WORKER, CHAIR] });
    const { asked, registry } = sessionsOn({ ids: [CHAIR_SESSION] });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: registry,
      client,
      disposition: CMUX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([relayTurnLine({ turn: TURN })]);
    expect(delivery.kind).toBe("typed");
    expect(asked).toEqual([[CHAIR_PID]]);
  });

  it("types nothing into the record's workspace when another session runs there", async () => {
    const { client, sent } = fakeClient({ composer: grid({ shape: "placeholder" }), workspaces: [CHAIR] });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: sessionsOn({ ids: [OTHER_SESSION] }).registry,
      client,
      disposition: CMUX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `not typed: workspace:1 is the recorded supervisor's workspace, but it runs ${OTHER_SESSION}, not the recorded supervisor session (${CHAIR_SESSION})`,
      kind: "skipped",
      refusal: "supervisor-session-unconfirmed",
      via: "direct",
    });
  });

  it("types a Codex record's line into its workspace when a codex process runs there, never asking Claude's registry", async () => {
    const { client, sent } = fakeClient({
      composer: grid({ shape: "placeholder" }),
      trees: [proc({ children: [proc({ children: [proc({ name: "/opt/bin/codex" })], name: "node" })], name: "-zsh" })],
      workspaces: [CHAIR],
    });
    const { asked, registry } = sessionsOn({ ids: [] });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: registry,
      client,
      disposition: CODEX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([relayTurnLine({ turn: TURN })]);
    expect(delivery.kind).toBe("typed");
    expect(asked).toEqual([]);
  });

  it("types nothing for a Codex record whose workspace holds no codex process — a restored shell", async () => {
    const { client, sent } = fakeClient({
      composer: grid({ shape: "placeholder" }),
      trees: [proc({ name: "-zsh" })],
      workspaces: [CHAIR],
    });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: sessionsOn({ ids: [] }).registry,
      client,
      disposition: CODEX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `not typed: workspace:1 is the recorded supervisor's workspace, but it runs no codex process outside a Claude session, not the recorded supervisor session (codex:${CHAIR_SESSION})`,
      kind: "skipped",
      refusal: "supervisor-session-unconfirmed",
      via: "direct",
    });
  });

  it("types nothing for a Codex record whose workspace runs a Claude session's own codex pass", async () => {
    const review = proc({ children: [proc({ children: [proc({ name: "codex" })], name: "node" })], name: "/bin/zsh" });
    const { client, sent } = fakeClient({
      composer: grid({ shape: "placeholder" }),
      trees: [proc({ children: [proc({ children: [review], name: "/Users/x/.local/bin/claude" })], name: "-zsh" })],
      workspaces: [CHAIR],
    });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: sessionsOn({ ids: [] }).registry,
      client,
      disposition: CODEX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `not typed: workspace:1 is the recorded supervisor's workspace, but it runs no codex process outside a Claude session, not the recorded supervisor session (codex:${CHAIR_SESSION})`,
      kind: "skipped",
      refusal: "supervisor-session-unconfirmed",
      via: "direct",
    });
  });

  it("types nothing into a box holding the owner's unsent words", async () => {
    const { client, sent } = fakeClient({ composer: grid({ shape: "typed" }), workspaces: [CHAIR] });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: sessionsOn({ ids: [CHAIR_SESSION] }).registry,
      client,
      disposition: CMUX_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "courier",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: "not typed: the owner has unsent words in the supervisor's box, and a paste would splice into them",
      kind: "skipped",
      refusal: "composer-busy",
      via: "courier",
    });
  });

  it("types nothing, and asks cmux nothing, when cmux shows a pinned, titled chair but no record exists", async () => {
    const { client, listed, sent } = fakeClient({ composer: grid({ shape: "placeholder" }), workspaces: [CHAIR] });
    const delivery = await deliverRelayToSupervisor({
      claudeSessionsOn: sessionsOn({ ids: [CHAIR_SESSION] }).registry,
      client,
      disposition: NO_RECORD,
      nowIso: () => AT,
      turn: TURN,
      via: "direct",
      waits: INSTANT_WAITS,
    });
    expect(sent).toEqual([]);
    expect(listed).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `not typed: ${NOBODY_WHY}`,
      kind: "skipped",
      refusal: "no-pinned-supervisor",
      via: "direct",
    });
  });
});
