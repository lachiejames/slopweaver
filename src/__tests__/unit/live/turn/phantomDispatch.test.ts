/**
 * phantomDispatch — a `dispatched` ask with nothing behind it, from both ends.
 *
 * The defect these cover, measured: `turn dispatch --poll` answered `{"kind":"working"}` and
 * `--sweep` counted the same ask among "still working", for a dispatch whose liveness NOTHING had checked.
 * `working` is the screen's default arm and says only "no completion marker rendered"; it was being read as
 * "a session is alive". Two sessions then spent an hour proving a negative with the wrong oracle — a per-ask
 * worktree and a handover run journal, neither of which a `fresh-visible-session` dispatch ever creates.
 *
 * Every case here is pure or a real temp-home round trip: the liveness check, the surface reader and the
 * sweep's own effects are all injected plain fakes, so nothing is mocked and nothing touches a live cmux.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { recordDispatchNeverLanded } from "../../../../cli/commands/turn/dispatch.js";
import { type DispatchSweepDeps, sweepDispatchedAsks } from "../../../../cli/commands/turn/dispatchSweep.js";
import { liveScreenRead } from "../../../../cli/commands/turn/liveScreenRead.js";
import { CmuxErrors } from "../../../../cmux/errors.js";
import { classifyWorkspaceLiveness, isWorkspaceNotFound, workspaceGone } from "../../../../cmux/liveness.js";
import { ok, unwrap } from "../../../../lib/result.js";
import { activeAsks } from "../../../../live/ask/burst.js";
import type { AskIdentity } from "../../../../live/ask/identity.js";
import type { AppendableDispatchedEvent } from "../../../../live/ask/lifecycle.js";
import { askLifecycleKey, foldAskLifecycle, parseAskLifecycleLog } from "../../../../live/ask/lifecycle.js";
import { appendAskLifecycleEvent, readAskLifecycleText } from "../../../../live/ask/store.js";
import type { FreshDispatchRecord } from "../../../../live/turn/dispatch.js";
import { dispatchIdOf, sweepDecision, uncarriedAnswerDetail } from "../../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../../live/turn/ports.js";
import { truthOfWorkspaceLiveness, type VisibleSessionTruthCheck } from "../../../../live/turn/sessionTruth.js";
import type { FreshVisibleSessionRef } from "../../../../live/turn/tier.js";
import { quietReviewerSweepDeps } from "../../../reviewerSweepFakes.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

/** The instant every active-ask read in this file is judged at — inside the fixtures' own window. */
const NOW_ISO = "2026-08-24T03:25:30.000Z";

const ASK: AskIdentity = { channel: "C1", messageTs: "1787541790.572479", threadTs: "1783755021.356589" };
const DISPATCH_ID = dispatchIdOf({ askIdentity: ASK });
const WORKSPACE_ID = "a0000011-0000-4000-8000-000000000012";
const SURFACE_ID = "44444444-4444-4444-8444-444444444444";
const LEASE = "2099-01-01T00:00:00.000Z";

/** The recorded worker: cmux workspace 136, its surface 145. */
const SESSION: FreshVisibleSessionRef = {
  endpointHandle: "surface:145",
  endpointId: SURFACE_ID,
  handle: "workspace:136",
  harness: "cmux",
  host: "claude-code",
  sessionId: WORKSPACE_ID,
};

/** The same worker had it been opened in the desktop app, which exposes no screen to read. */
const APP_SESSION: FreshVisibleSessionRef = {
  endpointHandle: "app:abc-1",
  endpointId: "abc-1",
  handle: "app:abc-1",
  harness: "app",
  host: "claude-code",
  sessionId: "abc-1",
};

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const DECISION = {
  confidence: "high",
  needs: [],
  rationale: "an open-ended live investigation",
  response: "respond",
  schemaVersion: 1,
  tier: "fresh-visible-session",
  truthMode: "current",
} as const;

const DISPATCHED: AppendableDispatchedEvent = {
  ...ASK,
  decision: DECISION,
  kind: "dispatched",
  leaseExpiresAt: LEASE,
  tier: "fresh-visible-session",
  tsIso: "2026-08-24T03:24:33.307Z",
};

/** A temp home and in-memory stores holding one ask captured, dispatched, and its dispatch record written. */
async function dispatchedWorld(): Promise<{ home: string; stores: TurnStores }> {
  const home = mkdtempSync(join(tmpdir(), "phantom-dispatch-"));
  fixtureDirs.push(home);
  const { stores } = inMemoryTurnStores({ now: () => new Date(NOW_ISO) });
  const asks = stores.askLedgers.asks;
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: { ...ASK, kind: "captured", surface: "channel", tsIso: "2026-08-24T03:23:11.131Z", userId: "U1" },
      home,
    }),
  );
  unwrap(await appendAskLifecycleEvent({ asks, event: DISPATCHED, home }));
  const record: FreshDispatchRecord = {
    ...ASK,
    askPermalink: `https://example.slack.com/archives/C1/p1787541790572479?thread_ts=1783755021.356589&cid=C1`,
    briefPath: join(home, "brief.json"),
    decision: DECISION,
    dispatchId: DISPATCH_ID,
    execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
    leaseExpiresAt: LEASE,
    schemaVersion: 4,
    session: { ...SESSION, cwd: "/tmp/checkout" },
  };
  unwrap(await stores.turnRecords.dispatches.write({ home, record }));
  return { home, stores };
}

/** Every lifecycle event the stores hold for a home. */
async function eventsOf({ home, stores }: { home: string; stores: TurnStores }) {
  return parseAskLifecycleLog({ text: unwrap(await readAskLifecycleText({ asks: stores.askLedgers.asks, home })) })
    .events;
}

/**
 * A truth check that always answers the same cmux verdict, whatever it is asked — reduced through the same
 * {@link truthOfWorkspaceLiveness} the real check uses, so each reason is cmux's own word for word.
 */
function fixedTruth({ verdict }: { verdict: "alive" | "gone" | "host-exited" | "unknown" }): VisibleSessionTruthCheck {
  return ({ session }) => {
    const workspaceId = session.sessionId;
    if (verdict === "alive") {
      return Promise.resolve({ kind: "alive" } as const);
    }
    if (verdict === "gone") {
      return Promise.resolve(truthOfWorkspaceLiveness({ liveness: workspaceGone({ workspaceId }) }));
    }
    if (verdict === "host-exited") {
      return Promise.resolve(
        truthOfWorkspaceLiveness({
          liveness: classifyWorkspaceLiveness({ processes: [{ children: [], name: "zsh", pid: 1 }], workspaceId }),
        }),
      );
    }
    return Promise.resolve({ kind: "unknown", reason: "the cmux socket did not answer" } as const);
  };
}

describe("phantomDispatch — classifyWorkspaceLiveness", () => {
  it("calls a workspace running the host alive, naming the process that proves it", () => {
    const liveness = classifyWorkspaceLiveness({
      // Measured live: cmux reports a Claude Code process by its VERSION, never as `claude`.
      processes: [
        { children: [{ children: [], name: "caffeinate", pid: 2 }], name: "2.1.241", pid: 75199 },
        { children: [], name: "sleep", pid: 3 },
        { children: [{ children: [], name: "zsh", pid: 5 }], name: "zsh", pid: 4 },
      ],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("alive");
    expect(liveness).toStrictEqual({ kind: "alive", pid: 75199, process: "2.1.241", workspaceId: WORKSPACE_ID });
  });

  it("calls a workspace holding only an idle shell a host-exited phantom", () => {
    const liveness = classifyWorkspaceLiveness({
      processes: [
        { children: [], name: "sleep", pid: 3 },
        { children: [{ children: [], name: "zsh", pid: 5 }], name: "-zsh", pid: 4 },
      ],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("phantom");
    expect(liveness).toStrictEqual({
      kind: "phantom",
      reason: `cmux still lists workspace ${WORKSPACE_ID}, but nothing is running in it beyond an idle shell — the host exited`,
      why: "host-exited",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("calls an empty tree a host-exited phantom too", () => {
    expect(classifyWorkspaceLiveness({ processes: [], workspaceId: WORKSPACE_ID }).kind).toBe("phantom");
  });

  it("finds a host nested under the surface's own shell rather than calling it a phantom", () => {
    const liveness = classifyWorkspaceLiveness({
      processes: [{ children: [{ children: [], name: "2.1.240", pid: 99 }], name: "zsh", pid: 4 }],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("alive");
  });

  it("names a workspace cmux no longer lists a workspace-gone phantom", () => {
    expect(workspaceGone({ workspaceId: WORKSPACE_ID })).toStrictEqual({
      kind: "phantom",
      reason: `cmux has no workspace ${WORKSPACE_ID} — the workspace this dispatch recorded is gone`,
      why: "workspace-gone",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("reads a not_found by its code, and every other cmux failure as a broken oracle", () => {
    const notFound = CmuxErrors.callFailed({
      cmuxCode: "not_found",
      message: `no live cmux workspace answers to ${WORKSPACE_ID}`,
      method: "workspace.list",
    });
    expect(isWorkspaceNotFound({ error: notFound })).toBe(true);
    expect(
      isWorkspaceNotFound({
        error: CmuxErrors.callFailed({ cmuxCode: "internal_error", message: "boom", method: "workspace.list" }),
      }),
    ).toBe(false);
  });
});

describe("liveScreenRead — a recorded-dispatched ask with no live session", () => {
  it("reports phantom rather than working when the workspace is gone", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: fixedTruth({ verdict: "gone" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: () => Promise.resolve({ screen: "some shell prompt, no marker\n$ " }),
      session: SESSION,
    });
    expect(unwrap(read).truth.kind).toBe("phantom");
    expect(unwrap(read).truth).toStrictEqual({
      kind: "phantom",
      reason: `cmux has no workspace ${WORKSPACE_ID} — the workspace this dispatch recorded is gone`,
      sessionId: WORKSPACE_ID,
    });
  });

  it("reports phantom when an unreadable surface turns out to hold no session either", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: fixedTruth({ verdict: "host-exited" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: () => Promise.resolve({ unreachable: "Failed to read terminal text" }),
      session: SESSION,
    });
    expect(unwrap(read).truth.kind).toBe("phantom");
  });

  it("keeps working when the session IS alive", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: fixedTruth({ verdict: "alive" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: () => Promise.resolve({ screen: "esc to interrupt\n" }),
      session: SESSION,
    });
    expect(unwrap(read).truth).toStrictEqual({ kind: "working" });
  });

  it("never manufactures a phantom out of a broken oracle", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: fixedTruth({ verdict: "unknown" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: () => Promise.resolve({ unreachable: "Failed to read terminal text" }),
      session: SESSION,
    });
    expect(unwrap(read).truth).toStrictEqual({ kind: "unreachable", reason: "Failed to read terminal text" });
  });

  it("lets a session's own ready marker outrank a later phantom — a finished turn is done, not missing", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: fixedTruth({ verdict: "gone" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: () =>
        Promise.resolve({
          screen: `SLOPWEAVER_TURN_READY {"dispatchId":${JSON.stringify(DISPATCH_ID)},"answerPath":"/tmp/a.json"}`,
        }),
      session: SESSION,
    });
    expect(unwrap(read).truth).toStrictEqual({ answerPath: "/tmp/a.json", dispatchId: DISPATCH_ID, kind: "ready" });
  });

  it("keeps an app worker with no marker working, and never reads a screen the app does not have", async () => {
    const screensRead: string[] = [];
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: () => Promise.resolve({ kind: "alive" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      readSurface: ({ workspaceId }) => {
        screensRead.push(workspaceId);
        return Promise.resolve({ screen: "" });
      },
      session: APP_SESSION,
    });
    expect(unwrap(read)).toStrictEqual({ screen: "", truth: { kind: "working" } });
    expect(screensRead).toStrictEqual([]);
  });

  it("reports an app worker the app holds no session for as a phantom, in the app's own words", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: () =>
        Promise.resolve({
          kind: "phantom",
          reason: "the desktop app holds no session app:abc-1",
          why: "workspace-gone",
        }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      session: APP_SESSION,
    });
    expect(unwrap(read).truth).toStrictEqual({
      kind: "phantom",
      reason: "the desktop app holds no session app:abc-1",
      sessionId: "abc-1",
    });
  });

  it("never manufactures a phantom for an app worker whose app could not be read", async () => {
    const read = await liveScreenRead({
      askIdentity: ASK,
      checkTruth: () => Promise.resolve({ kind: "unknown", reason: "the desktop app could not be read for app:abc-1" }),
      dispatchId: DISPATCH_ID,
      ...(await dispatchedWorld()),
      session: APP_SESSION,
    });
    expect(unwrap(read).truth).toStrictEqual({ kind: "working" });
  });
});

describe("sweepDecision", () => {
  it("reports phantom for a dispatch inside its lease whose workspace holds nothing", () => {
    expect(
      sweepDecision({
        ask: ASK,
        dispatched: DISPATCHED,
        nowIso: "2026-08-24T04:00:00.000Z",
        review: { hasUsableVerdict: false, inFlight: false, recordOpen: false, spawnedAt: undefined },
        screenTruth: { kind: "phantom", reason: "the workspace is gone", sessionId: WORKSPACE_ID },
      }),
    ).toStrictEqual({ ask: ASK, kind: "phantom", reason: "the workspace is gone" });
  });

  it("still reports lease-expired for a phantom that is ALSO past its lease", () => {
    expect(
      sweepDecision({
        ask: ASK,
        dispatched: { ...DISPATCHED, leaseExpiresAt: "2026-08-24T05:24:24.490Z" },
        nowIso: "2026-08-24T06:00:00.000Z",
        review: { hasUsableVerdict: false, inFlight: false, recordOpen: false, spawnedAt: undefined },
        screenTruth: { kind: "phantom", reason: "the workspace is gone", sessionId: WORKSPACE_ID },
      }),
    ).toStrictEqual({ ask: ASK, kind: "lease-expired" });
  });
});

describe("turn dispatch --sweep", () => {
  it("finalises a worker's own FAILED report as a terminal `failed`, never as still working or abandoned", async () => {
    const { home, stores } = await dispatchedWorld();
    const lines: string[] = [];
    const deps: DispatchSweepDeps = {
      latestSubmittedMessage: () => Promise.resolve(undefined),
      reviewer: quietReviewerSweepDeps(),
      workerTruth: () => Promise.resolve({ kind: "unknown", reason: "no cmux in a unit test" }),
      freshScreenRead: async ({ entry }) =>
        ok({
          record: {
            ...ASK,
            askPermalink: "https://example.slack.com/archives/C1/p1787541790572479",
            briefPath: join(home, "brief.json"),
            decision: DECISION,
            dispatchId: dispatchIdOf({ askIdentity: entry }),
            execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
            leaseExpiresAt: LEASE,
            schemaVersion: 4,
            session: SESSION,
          },
          screen: "",
          truth: { dispatchId: DISPATCH_ID, kind: "failed", reason: "the vendor portal needs a login I do not have" },
        }),
      // No reaction assertion in this case: the sweep is being driven for a different finding, and an
      // `undefined` here is exactly what a home with no Slack bot token supplies.
      reaction: undefined,
      processSnapshot: () => ({ kind: "rows", rows: [] }) as const,
      nowIso: () => "2026-08-24T04:00:00.000Z",
      writeLine: ({ line }) => lines.push(line),
    };
    await sweepDispatchedAsks({ deps, home, stores });
    expect(lines).toStrictEqual([
      "worker-failed (finalised, stranded — one re-dispatch pending): C1/1787541790.572479 — the vendor portal needs a login I do not have",
      "sweep: 0 ready, 0 still working, 0 in-review, 1 worker-failed, 0 phantom, 0 lease-expired, 0 never-dispatched, 0 checklist-update-failed, 0 ignored",
    ]);
    const folded = foldAskLifecycle({ events: await eventsOf({ home, stores }) });
    const entry = folded.get(askLifecycleKey({ askIdentity: ASK }))!;
    expect(entry.state).toBe("failed");
    expect(entry.lastEvent).toStrictEqual({
      ...ASK,
      kind: "failed",
      reason: "the vendor portal needs a login I do not have",
      tsIso: "2026-08-24T04:00:00.000Z",
    });
  });

  it("counts a phantom separately from still working, and records dispatch-failed", async () => {
    const { home, stores } = await dispatchedWorld();
    const lines: string[] = [];
    const deps: DispatchSweepDeps = {
      latestSubmittedMessage: () => Promise.resolve(undefined),
      reviewer: quietReviewerSweepDeps(),
      workerTruth: () => Promise.resolve({ kind: "unknown", reason: "no cmux in a unit test" }),
      freshScreenRead: async ({ entry }) =>
        ok({
          record: {
            ...ASK,
            askPermalink: "https://example.slack.com/archives/C1/p1787541790572479",
            briefPath: join(home, "brief.json"),
            decision: DECISION,
            dispatchId: dispatchIdOf({ askIdentity: entry }),
            execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
            leaseExpiresAt: LEASE,
            schemaVersion: 4,
            session: SESSION,
          },
          screen: "",
          truth: { kind: "phantom", reason: "the workspace this dispatch recorded is gone", sessionId: WORKSPACE_ID },
        }),
      // No reaction assertion in this case: the sweep is being driven for a different finding, and an
      // `undefined` here is exactly what a home with no Slack bot token supplies.
      reaction: undefined,
      processSnapshot: () => ({ kind: "rows", rows: [] }) as const,
      nowIso: () => "2026-08-24T04:00:00.000Z",
      writeLine: ({ line }) => lines.push(line),
    };
    await sweepDispatchedAsks({ deps, home, stores });
    expect(lines).toStrictEqual([
      "phantom (nothing running, re-dispatch candidate): C1/1787541790.572479 — the workspace this dispatch recorded is gone",
      "sweep: 0 ready, 0 still working, 0 in-review, 0 worker-failed, 1 phantom, 0 lease-expired, 0 never-dispatched, 0 checklist-update-failed, 0 ignored",
    ]);
    const folded = foldAskLifecycle({ events: await eventsOf({ home, stores }) });
    expect(folded.get(askLifecycleKey({ askIdentity: ASK }))!.state).toBe("dispatch-failed");
  });
});

describe("a dispatch-failed ask resurfaces", () => {
  it("stops being active, so a later tag from the same asker no longer queues behind it", async () => {
    const { home, stores } = await dispatchedWorld();
    const dispatchedOnly = await eventsOf({ home, stores });
    expect(activeAsks({ nowIso: NOW_ISO, events: dispatchedOnly }).map((ask) => ask.messageTs)).toStrictEqual([
      ASK.messageTs,
    ]);
    unwrap(
      await appendAskLifecycleEvent({
        asks: stores.askLedgers.asks,
        event: {
          ...ASK,
          kind: "dispatch-failed",
          reason: "the pickup command was never witnessed arriving in workspace workspace:136",
          tsIso: "2026-08-24T03:25:00.000Z",
        },
        home,
      }),
    );
    const afterFailure = await eventsOf({ home, stores });
    expect(activeAsks({ nowIso: NOW_ISO, events: afterFailure })).toStrictEqual([]);
    const folded = foldAskLifecycle({ events: afterFailure });
    const entry = folded.get(askLifecycleKey({ askIdentity: ASK }))!;
    expect(entry.state).toBe("dispatch-failed");
    expect(entry.lastEvent).toStrictEqual({
      ...ASK,
      kind: "dispatch-failed",
      reason: "the pickup command was never witnessed arriving in workspace workspace:136",
      tsIso: "2026-08-24T03:25:00.000Z",
    });
  });

  it("round-trips through the log's own parser rather than only through the fold", () => {
    const parsed = parseAskLifecycleLog({
      text: `${JSON.stringify({ ...ASK, kind: "dispatch-failed", reason: "nothing landed", schemaVersion: 1, tsIso: "2026-08-24T03:25:00.000Z" })}\n`,
    });
    expect(parsed.unreadable).toStrictEqual([]);
    expect(parsed.events).toStrictEqual([
      { ...ASK, kind: "dispatch-failed", reason: "nothing landed", tsIso: "2026-08-24T03:25:00.000Z" },
    ]);
  });

  it("refuses a dispatch-failed line carrying no reason — an unexplained one is not recoverable", () => {
    const parsed = parseAskLifecycleLog({
      text: `${JSON.stringify({ ...ASK, kind: "dispatch-failed", schemaVersion: 1, tsIso: "2026-08-24T03:25:00.000Z" })}\n`,
    });
    expect(parsed.events).toStrictEqual([]);
    expect(parsed.unreadable).toStrictEqual([1]);
  });
});

describe("uncarriedAnswerDetail — the same stall from the other end", () => {
  it("says nothing while a fresh completion is still ordinary", () => {
    expect(
      uncarriedAnswerDetail({ nowIso: "2026-08-24T04:43:40.000Z", recordedAtIso: "2026-08-24T04:42:40.000Z" }),
    ).toBeUndefined();
  });

  it("names how long an answer has been waiting once the silence is worth reporting", () => {
    expect(
      uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: "2026-08-24T04:42:40.000Z" }),
    ).toBe(
      "ready and unposted for 40m — the worker validated this answer but has not taken it through the door; check its workspace and its reviewer",
    );
  });

  it("says nothing for a marker written before the field existed, rather than guessing", () => {
    expect(uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: undefined })).toBeUndefined();
  });

  it("says nothing for an unparseable instant", () => {
    expect(uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: "not-a-time" })).toBeUndefined();
  });
});

describe("recordDispatchNeverLanded — the dispatch side of the same defect", () => {
  it("turns a dispatch whose pickup never landed into dispatch-failed, and frees the burst queue", async () => {
    const { home, stores } = await dispatchedWorld();
    unwrap(
      await recordDispatchNeverLanded({
        askIdentity: ASK,
        home,
        reason: "the pickup command was never witnessed arriving in workspace workspace:136",
        stores,
      }),
    );
    const events = await eventsOf({ home, stores });
    const entry = foldAskLifecycle({ events }).get(askLifecycleKey({ askIdentity: ASK }))!;
    expect(entry.state).toBe("dispatch-failed");
    expect(entry.lastEvent).toStrictEqual({
      ...ASK,
      kind: "dispatch-failed",
      reason: "the pickup command was never witnessed arriving in workspace workspace:136",
      tsIso: entry.lastEvent.tsIso,
    });
    expect(activeAsks({ nowIso: NOW_ISO, events })).toStrictEqual([]);
  });

  it("still records the durable event for an ask whose fold carries no dispatched event at all", async () => {
    const home = mkdtempSync(join(tmpdir(), "phantom-dispatch-bare-"));
    fixtureDirs.push(home);
    const { stores } = inMemoryTurnStores({ now: () => new Date(NOW_ISO) });
    unwrap(
      await appendAskLifecycleEvent({
        asks: stores.askLedgers.asks,
        event: { ...ASK, kind: "captured", surface: "channel", tsIso: "2026-08-24T03:23:11.131Z", userId: "U1" },
        home,
      }),
    );
    unwrap(
      await recordDispatchNeverLanded({ askIdentity: ASK, home, reason: "the workspace was never opened", stores }),
    );
    const events = await eventsOf({ home, stores });
    expect(foldAskLifecycle({ events }).get(askLifecycleKey({ askIdentity: ASK }))!.state).toBe("dispatch-failed");
  });
});
