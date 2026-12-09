/**
 * The sweep's recording half — the durable lifecycle event each swept ask earns, appended to the ask ledger (an
 * in-memory fake behind the real port). The Slack half (finalising the card, the status and the reaction) needs a
 * bot token, which these cases deliberately do not have: the ledger must still be written when the thread cannot be
 * reached.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  recordFollowThroughStopped,
  recordLeaseExpiry,
  recordPhantomDispatch,
  recordUndispatchedAsk,
  recordWorkerFailure,
} from "../../../../../cli/commands/turn/sweptRecords.js";
import { unwrap } from "../../../../../lib/result.js";
import {
  type AppendableDispatchedEvent,
  type AskLifecycle,
  parseAskLifecycleLog,
} from "../../../../../live/ask/lifecycle.js";
import type { AskLifecyclePort } from "../../../../../live/ask/ports.js";
import {
  appendAskLifecycleEvent,
  capturedAskFor,
  ensureCapturedAskLifecycle,
  readAskLifecycleText,
} from "../../../../../live/ask/store.js";
import type { RespondDecision } from "../../../../../live/turn/tier.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const NOW = "2026-10-02T03:00:00.000Z";
const FIRST_ANSWER_ISO = "2026-10-02T00:30:00.000Z";

const DECISION: RespondDecision = {
  confidence: "high",
  needs: [],
  rationale: "context and judgement alone answer this",
  response: "respond",
  schemaVersion: 1,
  tier: "fresh-visible-session",
  truthMode: "none",
};

const DISPATCHED: AppendableDispatchedEvent = {
  ...ASK,
  decision: DECISION,
  kind: "dispatched",
  leaseExpiresAt: "2026-10-02T02:00:00.000Z",
  tier: "fresh-visible-session",
  tsIso: "2026-10-02T00:00:00.000Z",
};

const fixtureDirs: string[] = [];
let exportedToken: string | undefined;

beforeEach(() => {
  // The resolver reads SLACK_BOT_TOKEN before the home's secret file, so a machine with the token exported would
  // send these cases to Slack. Absent has to hold for the environment too, not just the temp home.
  exportedToken = process.env["SLACK_BOT_TOKEN"];
  delete process.env["SLACK_BOT_TOKEN"];
});

afterEach(() => {
  if (exportedToken !== undefined) {
    process.env["SLACK_BOT_TOKEN"] = exportedToken;
  }
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** One captured ask: its home, the ledger it lives in, and the folded entry the sweep would hold for it. */
interface World {
  readonly asks: AskLifecyclePort;
  readonly entry: AskLifecycle;
  readonly home: string;
}

/** The folded ask the ledger holds now. */
async function foldedAsk({ asks, home }: { asks: AskLifecyclePort; home: string }): Promise<AskLifecycle> {
  return unwrap(await capturedAskFor({ asks, channel: ASK.channel, home, messageTs: ASK.messageTs }))!;
}

/** A home holding one captured ask — dispatched when asked, and with a first answer standing when asked. */
async function askIn({ dispatched, firstAnswered }: { dispatched: boolean; firstAnswered: boolean }): Promise<World> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-swept-records-"));
  fixtureDirs.push(home);
  const asks = inMemoryAskLedgers().ledgers.asks;
  unwrap(await ensureCapturedAskLifecycle({ askIdentity: ASK, asks, home, surface: "channel", userId: "U0OWNER" }));
  if (dispatched) {
    unwrap(await appendAskLifecycleEvent({ asks, event: DISPATCHED, home }));
  }
  if (firstAnswered) {
    unwrap(
      await appendAskLifecycleEvent({
        asks,
        event: {
          ...ASK,
          answerDigest: `sha256:${"a".repeat(64)}`,
          answerTs: "1785000100.000200",
          kind: "first-answered",
          leaseExpiresAt: "2026-10-02T04:30:00.000Z",
          owes: "pull-requests",
          tsIso: FIRST_ANSWER_ISO,
          what: "open the PR",
        },
        home,
      }),
    );
  }
  return { asks, entry: await foldedAsk({ asks, home }), home };
}

/** The last event the ledger holds. */
async function lastEvent({
  asks,
  home,
}: World): Promise<ReturnType<typeof parseAskLifecycleLog>["events"][number]> {
  return parseAskLifecycleLog({ text: unwrap(await readAskLifecycleText({ asks, home })) }).events.at(-1)!;
}

describe("recordLeaseExpiry", () => {
  it("appends a lease-expired event stamped with the sweep's instant, even with no bot token to finalise the card", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: false });

    await recordLeaseExpiry({ ...world, dispatched: DISPATCHED, nowIso: NOW });

    expect(await lastEvent(world)).toEqual({ ...ASK, kind: "lease-expired", tsIso: NOW });
  });

  it("appends the same lease-expired event when a first answer stands — the plan does not change what the ledger holds", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: true });

    await recordLeaseExpiry({ ...world, dispatched: DISPATCHED, nowIso: NOW });

    expect(await lastEvent(world)).toEqual({ ...ASK, kind: "lease-expired", tsIso: NOW });
  });

  it("keeps the first answer on the folded ask — a lease expiry is not an ending", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: true });

    await recordLeaseExpiry({ ...world, dispatched: DISPATCHED, nowIso: NOW });

    expect((await foldedAsk(world)).firstAnswer!.tsIso).toBe(FIRST_ANSWER_ISO);
  });
});

describe("recordFollowThroughStopped", () => {
  it("appends a `failed` event, never `dispatch-failed`, naming the first answer's instant", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: true });

    await recordFollowThroughStopped({
      ...world,
      dispatched: DISPATCHED,
      firstAnswerIso: FIRST_ANSWER_ISO,
      nowIso: NOW,
    });

    expect(await lastEvent(world)).toEqual({
      ...ASK,
      kind: "failed",
      reason: `the worker's workspace is gone after it posted its first answer at ${FIRST_ANSWER_ISO}`,
      tsIso: NOW,
    });
  });
});

describe("recordPhantomDispatch", () => {
  it("appends a dispatch-failed event carrying the liveness check's own finding verbatim", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: false });

    await recordPhantomDispatch({
      ...world,
      dispatched: DISPATCHED,
      nowIso: NOW,
      reason: "workspace:1 no longer exists",
    });

    expect(await lastEvent(world)).toEqual({
      ...ASK,
      kind: "dispatch-failed",
      reason: "workspace:1 no longer exists",
      tsIso: NOW,
    });
  });
});

describe("recordUndispatchedAsk", () => {
  it("appends a dispatch-failed event for an ask nothing ever routed", async () => {
    const world = await askIn({ dispatched: false, firstAnswered: false });

    await recordUndispatchedAsk({ ...world, nowIso: NOW, reason: "no session ever picked this up" });

    expect(await lastEvent(world)).toEqual({
      ...ASK,
      kind: "dispatch-failed",
      reason: "no session ever picked this up",
      tsIso: NOW,
    });
  });
});

describe("recordWorkerFailure", () => {
  it("appends a terminal failed event carrying the worker's own words, not the card's colleague-safe sentence", async () => {
    const world = await askIn({ dispatched: true, firstAnswered: false });

    await recordWorkerFailure({
      ...world,
      dispatched: DISPATCHED,
      nowIso: NOW,
      reason: "the Datadog token is expired",
    });

    expect(await lastEvent(world)).toEqual({
      ...ASK,
      kind: "failed",
      reason: "the Datadog token is expired",
      tsIso: NOW,
    });
  });
});
