/**
 * `slopweaver turn dispatch` — `--sweep` and `--poll` with no fresh-session dispatch open, the durable marker
 * `liveScreenRead` checks before cmux, and `sweepDispatchedAsks` surfacing an expired lease.
 *
 * The `fresh-visible-session` tier itself calls the REAL `productionSpawnDeps()`/`readScreen` — hardwired,
 * not injected, deliberately: that lane is proven by the owner's own watched live run, never an automated
 * fixture faking a terminal. See `AGENTS.md`'s own doctrine on this. The store is the one thing swapped: every
 * home's turn records and ask ledgers are in-memory fakes (`./harness.ts`'s `storesFor`).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { sweepDispatchedAsks } from "../../../../../../cli/commands/turn/dispatchSweep.js";
import { liveScreenRead } from "../../../../../../cli/commands/turn/liveScreenRead.js";
import type { DispatchSweepDeps } from "../../../../../../cli/commands/turn/sweepOne.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../../cli/exitCodes.js";
import { ok, unwrap } from "../../../../../../lib/result.js";
import type { AskIdentity } from "../../../../../../live/ask/identity.js";
import { parseAskLifecycleLog } from "../../../../../../live/ask/lifecycle.js";
import {
  appendAskLifecycleEvent,
  ensureCapturedAskLifecycle,
  readAskLifecycleText,
} from "../../../../../../live/ask/store.js";
import { buildTurnRoutingBrief } from "../../../../../../live/turn/brief.js";
import { dispatchIdOf, type FreshDispatchRecord } from "../../../../../../live/turn/dispatch.js";
import type { FreshVisibleSessionRef } from "../../../../../../live/turn/tier.js";
import { writeTurnMarker } from "../../../../../../live/turn/turnMarkerStore.js";
import { stateHomePaths } from "../../../../../../stateHome.js";
import { quietReviewerSweepDeps } from "../../../../../reviewerSweepFakes.js";
import { CAPTURE_CARD, RESPOND_INLINE, RESPOND_SUBAGENT, ROUTING_INPUT } from "./fixtures.js";
import { fixtureDirs, lastLifecycleEvent, removeFixtureDirs, runTurnDispatch, storesFor } from "./harness.js";

afterEach(removeFixtureDirs);

/**
 * Capture an ask and dispatch it to a fresh visible session under `leaseExpiresAt`, in the home's store; write its
 * dispatch record too when one is given.
 *
 * @param askIdentity the ask
 * @param home the throwaway home
 * @param leaseExpiresAt the dispatched event's lease
 * @param tsIso the dispatched event's instant
 * @param record the dispatch record to write, or `undefined` for an orphan with none
 */
async function seedDispatch({
  askIdentity,
  home,
  leaseExpiresAt,
  tsIso,
  record,
}: {
  askIdentity: AskIdentity;
  home: string;
  leaseExpiresAt: string;
  tsIso: string;
  record: FreshDispatchRecord | undefined;
}): Promise<void> {
  const stores = storesFor({ home });
  const asks = stores.askLedgers.asks;
  unwrap(await ensureCapturedAskLifecycle({ askIdentity, asks, home, surface: "channel", userId: "U0OWNER" }));
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: {
        ...askIdentity,
        decision: RESPOND_SUBAGENT,
        kind: "dispatched",
        leaseExpiresAt,
        tier: "fresh-visible-session",
        tsIso,
      },
      home,
    }),
  );
  if (record !== undefined) {
    unwrap(await stores.turnRecords.dispatches.write({ home, record }));
  }
}

/** The kind of the newest lifecycle event the home's store holds. */
async function lastKind({ home }: { home: string }): Promise<string | undefined> {
  const text = unwrap(await readAskLifecycleText({ asks: storesFor({ home }).askLedgers.asks, home }));
  return parseAskLifecycleLog({ text }).events.at(-1)?.kind;
}

describe("turn dispatch — sweep and poll, with no fresh-session dispatch open", () => {
  it("--sweep reports zero when nothing is currently dispatched", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-sweep-"));
    fixtureDirs.push(home);
    expect(await runTurnDispatch(["node", "slopweaver", "turn", "dispatch", "--sweep", "--home", home])).toBe(EXIT_OK);
  });

  it("--poll refuses a dispatch id no record exists for, before touching cmux", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-poll-"));
    fixtureDirs.push(home);
    const code = await runTurnDispatch([
      "node",
      "slopweaver",
      "turn",
      "dispatch",
      "--poll",
      JSON.stringify(["C1", "1.1", "1.1"]),
      "--home",
      home,
    ]);
    expect(code).toBe(EXIT_ERROR);
  });

  it("--poll refuses (never touching cmux) when the durable record belongs to a PRIOR dispatch generation", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-poll-stale-generation-"));
    fixtureDirs.push(home);
    const askIdentity = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
    const dispatchId = dispatchIdOf({ askIdentity });

    // The CURRENT generation's lease is what a live re-dispatch would have just appended; the record is a STALE one
    // left over from a PRIOR generation — a different lease, an unreachable fake surface/workspace. If the
    // generation check ever regresses, this would fall through to a real `readScreen` against that fake locator.
    await seedDispatch({
      askIdentity,
      home,
      leaseExpiresAt: "2099-01-01T00:00:00.000Z",
      record: {
        ...askIdentity,
        askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
        briefPath: "/tmp/brief.json",
        decision: RESPOND_SUBAGENT,
        dispatchId,
        execution: { mode: "single-turn", supervisorHost: "claude-code" },
        leaseExpiresAt: "2020-01-01T00:00:00.000Z",
        schemaVersion: 4,
        session: {
          endpointHandle: "prior-generation-surface",
          endpointId: "id-prior-generation-surface",
          handle: "prior-generation-workspace",
          harness: "cmux",
          host: "claude-code",
          sessionId: "id-prior-generation-workspace",
        },
      },
      tsIso: "2026-08-13T00:00:00.000Z",
    });

    const code = await runTurnDispatch([
      "node",
      "slopweaver",
      "turn",
      "dispatch",
      "--poll",
      dispatchId,
      "--home",
      home,
    ]);
    expect(code).toBe(EXIT_ERROR);
  });
});

/**
 * The durable-marker fallback `liveScreenRead` checks BEFORE ever touching cmux — the fix for a host TUI
 * (Claude Code's own) collapsing a successful bash tool call's stdout into a summary line that never shows
 * the `SLOPWEAVER_TURN_READY`/`SLOPWEAVER_TURN_FAILED` marker `freshScreenTruth` needs. Both cases here use a
 * deliberately UNREACHABLE fake `surfaceRef`/`workspaceRef` — the same trick as the stale-generation poll
 * test above — so any accidental fallthrough to a real `readScreen` call is caught immediately rather than
 * masked by a coincidentally-reachable fixture.
 */
describe("liveScreenRead — durable marker checked before cmux", () => {
  const ASK_IDENTITY = { channel: "C1", messageTs: "1785000000.000200", threadTs: "1785000000.000200" };
  const DISPATCH_ID = dispatchIdOf({ askIdentity: ASK_IDENTITY });
  const CURRENT_LEASE = "2099-01-01T00:00:00.000Z";
  const UNREACHABLE_SESSION: FreshVisibleSessionRef = {
    endpointHandle: "unreachable-surface",
    endpointId: "id-unreachable-surface",
    handle: "unreachable-workspace",
    harness: "cmux",
    host: "claude-code",
    sessionId: "id-unreachable-workspace",
  };

  /** Seed a CURRENT-generation dispatched ask + dispatch record, pointed at an unreachable fake surface. */
  async function seedCurrentGeneration({ home }: { home: string }): Promise<void> {
    await seedDispatch({
      askIdentity: ASK_IDENTITY,
      home,
      leaseExpiresAt: CURRENT_LEASE,
      record: {
        ...ASK_IDENTITY,
        askPermalink: "https://example.slack.com/archives/C1/p1785000000000200",
        briefPath: "/tmp/brief.json",
        decision: RESPOND_SUBAGENT,
        dispatchId: DISPATCH_ID,
        execution: { mode: "single-turn", supervisorHost: "claude-code" },
        leaseExpiresAt: CURRENT_LEASE,
        schemaVersion: 4,
        session: UNREACHABLE_SESSION,
      },
      tsIso: "2026-08-17T00:00:00.000Z",
    });
  }

  it("resolves ready from a current-generation durable marker, without ever reaching cmux", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-marker-ready-"));
    fixtureDirs.push(home);
    await seedCurrentGeneration({ home });
    unwrap(
      await writeTurnMarker({
        askIdentity: ASK_IDENTITY,
        home,
        marker: {
          answerPath: "/tmp/answer.json",
          dispatchId: DISPATCH_ID,
          kind: "ready",
          leaseExpiresAt: CURRENT_LEASE,
        },
        turnRecords: storesFor({ home }).turnRecords,
      }),
    );

    const read = await liveScreenRead({
      askIdentity: ASK_IDENTITY,
      dispatchId: DISPATCH_ID,
      home,
      readSurface: () => Promise.resolve({ unreachable: "no cmux in a unit test" }),
      session: UNREACHABLE_SESSION,
      stores: storesFor({ home }),
    });

    expect(unwrap(read).truth).toEqual({ answerPath: "/tmp/answer.json", dispatchId: DISPATCH_ID, kind: "ready" });
  });

  it("ignores a marker left over from a PRIOR generation, falling through to the (unreachable) screen scrape", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-marker-stale-"));
    fixtureDirs.push(home);
    await seedCurrentGeneration({ home });
    unwrap(
      await writeTurnMarker({
        askIdentity: ASK_IDENTITY,
        home,
        marker: {
          answerPath: "/tmp/answer.json",
          dispatchId: DISPATCH_ID,
          kind: "ready",
          leaseExpiresAt: "2020-01-01T00:00:00.000Z",
        },
        turnRecords: storesFor({ home }).turnRecords,
      }),
    );

    const read = await liveScreenRead({
      askIdentity: ASK_IDENTITY,
      // An unreadable surface now asks cmux whether the workspace holds a session at all. Injected as an
      // unanswerable oracle here, which is what a unit test genuinely has: `unknown` must leave the screen's
      // own verdict alone rather than manufacture a phantom out of a check that could not run.
      checkTruth: () => Promise.resolve({ kind: "unknown", reason: "no cmux in a unit test" }),
      dispatchId: DISPATCH_ID,
      home,
      readSurface: () => Promise.resolve({ unreachable: "no cmux in a unit test" }),
      session: UNREACHABLE_SESSION,
      stores: storesFor({ home }),
    });

    expect(unwrap(read).truth.kind).toBe("unreachable");
  });
});

/**
 * The PURE decision half of the sweep's live-checklist-detail push — no real screen, no real brief file, no
 * real Slack transport anywhere near it. `readScreen`/`makeSlackWriteTransport` stay hardwired in the
 * effectful shell around this, per this file's own doctrine at the top.
 */
describe("turn dispatch — sweepDispatchedAsks surfaces an expired lease, never relaunching", () => {
  const ASK_IDENTITY = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };

  /** Seed a captured ask with an ALREADY-EXPIRED dispatched(fresh-visible-session) event + current record. */
  async function seedExpiredFreshDispatch({ home }: { home: string }): Promise<void> {
    await seedDispatch({
      askIdentity: ASK_IDENTITY,
      home,
      leaseExpiresAt: "2020-01-01T00:00:00.000Z",
      record: {
        ...ASK_IDENTITY,
        askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
        briefPath: "/tmp/brief.json",
        decision: RESPOND_SUBAGENT,
        dispatchId: dispatchIdOf({ askIdentity: ASK_IDENTITY }),
        execution: { mode: "single-turn", supervisorHost: "claude-code" },
        leaseExpiresAt: "2020-01-01T00:00:00.000Z",
        schemaVersion: 4,
        session: {
          endpointHandle: "surface:1",
          endpointId: "id-surface:1",
          handle: "workspace:1",
          harness: "cmux",
          host: "claude-code",
          sessionId: "id-workspace:1",
        },
      },
      tsIso: "2019-12-31T00:00:00.000Z",
    });
  }

  it("reports lease-expired exactly once, calling the screen reader exactly once, never relaunching anything", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-sweep-expired-"));
    fixtureDirs.push(home);
    await seedExpiredFreshDispatch({ home });
    const lines: string[] = [];
    let screenReaderCalls = 0;
    const deps: DispatchSweepDeps = {
      latestSubmittedMessage: () => Promise.resolve(undefined),
      reviewer: quietReviewerSweepDeps(),
      workerTruth: () => Promise.resolve({ kind: "unknown", reason: "no cmux in a unit test" }),
      freshScreenRead: async () => {
        screenReaderCalls += 1;
        // No current generation found — the SAME outcome the real wiring reports for an unreachable or
        // already-superseded workspace, and it is enough on its own to resolve the already-expired lease
        // below (`sweepDecision` only needs a live "ready" to override it), without needing a full
        // `FreshDispatchRecord` fixture just to satisfy this test's own fake.
        return ok(undefined);
      },
      // No reaction assertion in this case: the sweep is being driven for a different finding, and an
      // `undefined` here is exactly what a home with no Slack bot token supplies.
      reaction: undefined,
      processSnapshot: () => ({ kind: "rows", rows: [] }) as const,
      nowIso: () => "2026-08-14T00:00:00.000Z",
      writeLine: ({ line }) => {
        lines.push(line);
      },
    };

    const code = await sweepDispatchedAsks({ deps, home, stores: storesFor({ home }) });

    expect(code).toBe(EXIT_OK);
    expect(screenReaderCalls).toBe(1);
    expect(lines).toContain(
      `lease-expired (re-judgement candidate): ${ASK_IDENTITY.channel}/${ASK_IDENTITY.messageTs}`,
    );
    expect(lines).toContain(
      "sweep: 0 ready, 0 still working, 0 in-review, 0 worker-failed, 0 phantom, 1 lease-expired, " +
        "0 never-dispatched, 0 checklist-update-failed, 0 ignored",
    );
    expect(await lastKind({ home })).toBe("lease-expired");
  });

  it("re-judging the SAME ask as inline, after the lease-expired sweep, dispatches normally for the exact same identity", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-sweep-expired-rejudge-"));
    fixtureDirs.push(home);
    await seedExpiredFreshDispatch({ home });
    await sweepDispatchedAsks({
      deps: {
        latestSubmittedMessage: () => Promise.resolve(undefined),
        reviewer: quietReviewerSweepDeps(),
        workerTruth: () => Promise.resolve({ kind: "unknown", reason: "no cmux in a unit test" }),
        freshScreenRead: async () => ok(undefined),
        // No reaction assertion in this case: the sweep is being driven for a different finding, and an
        // `undefined` here is exactly what a home with no Slack bot token supplies.
        reaction: undefined,
        processSnapshot: () => ({ kind: "rows", rows: [] }) as const,
        nowIso: () => "2026-08-14T00:00:00.000Z",
        writeLine: () => {},
      },
      home,
      stores: storesFor({ home }),
    });

    // The real initial dispatch path, run again for the exact same ask — a fresh brief the visible
    // supervisor built for its second judgement, never a subagent report or a relaunch.
    writeFileSync(stateHomePaths({ home }).respondersJson, JSON.stringify(["U0OWNER"]), "utf8");
    const briefPath = join(home, "rejudge-brief.json");
    const decisionPath = join(home, "rejudge-decision.json");
    writeFileSync(
      briefPath,
      JSON.stringify(
        buildTurnRoutingBrief({
          ...ASK_IDENTITY,
          question: "what are my open PRs?",
          routingInput: ROUTING_INPUT,
          started: CAPTURE_CARD,
          surface: "channel",
          unavailableCapabilities: [],
          userId: "U0OWNER",
        }),
      ),
      "utf8",
    );
    writeFileSync(decisionPath, JSON.stringify(RESPOND_INLINE), "utf8");

    const code = await runTurnDispatch([
      "node",
      "slopweaver",
      "turn",
      "dispatch",
      "--brief",
      briefPath,
      "--decision",
      decisionPath,
      "--home",
      home,
    ]);

    expect(code).toBe(EXIT_OK);
    const logged = (await lastLifecycleEvent<{ kind: string; tier: string; channel: string; messageTs: string }>({
      home,
    }))!;
    expect(logged.kind).toBe("dispatched");
    expect(logged.tier).toBe("inline");
    expect(logged.channel).toBe(ASK_IDENTITY.channel);
    expect(logged.messageTs).toBe(ASK_IDENTITY.messageTs);
  });

  it("a real `turn dispatch --sweep` over an expired orphan record (no current dispatch record) reaches EXIT_OK, exercising the real argv/manifest wiring", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-dispatch-sweep-orphan-"));
    fixtureDirs.push(home);
    // Deliberately NO dispatch record — an orphan. The real wiring's `freshVisibleSessionScreenRead` finds no
    // current generation and never calls `readScreen` at all, so this reaches EXIT_OK without cmux.
    await seedDispatch({
      askIdentity: ASK_IDENTITY,
      home,
      leaseExpiresAt: "2020-01-01T00:00:00.000Z",
      record: undefined,
      tsIso: "2019-12-31T00:00:00.000Z",
    });

    expect(await runTurnDispatch(["node", "slopweaver", "turn", "dispatch", "--sweep", "--home", home])).toBe(EXIT_OK);
    expect(await lastKind({ home })).toBe("lease-expired");
  });
});
