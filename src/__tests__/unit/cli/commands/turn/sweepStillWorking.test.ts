/**
 * What the sweep says about an ask a live worker is still holding — the worker line, the reviewer half of it,
 * and the guarantee that an ask with no progress card never reaches Slack.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { reportStillWorking } from "../../../../../cli/commands/turn/sweepStillWorking.js";
import { unwrap } from "../../../../../lib/result.js";
import type { AskLifecycle } from "../../../../../live/ask/lifecycle.js";
import { appendAskLifecycleEvent, capturedAskFor, ensureCapturedAskLifecycle } from "../../../../../live/ask/store.js";
import { dispatchIdOf, type FreshDispatchRecord } from "../../../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../../../live/turn/ports.js";
import type { ReviewRecord } from "../../../../../live/turn/review.js";
import { reviewPaths } from "../../../../../live/turn/reviewDrop.js";
import { writeReview } from "../../../../../live/turn/reviewStore.js";
import type { RespondDecision } from "../../../../../live/turn/tier.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const NOW = "2026-10-02T01:00:00.000Z";

const DECISION: RespondDecision = {
  confidence: "high",
  needs: [],
  rationale: "context and judgement alone answer this",
  response: "respond",
  schemaVersion: 1,
  tier: "fresh-visible-session",
  truthMode: "none",
};

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A home and its in-memory stores holding one dispatched ask, plus the folded entry the sweep would hold for it. */
async function dispatchedAsk({ firstAnswered = false }: { firstAnswered?: boolean } = {}): Promise<{
  readonly entry: AskLifecycle;
  readonly home: string;
  readonly stores: TurnStores;
}> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-sweep-still-working-"));
  fixtureDirs.push(home);
  const stores = inMemoryTurnStores({ now: () => new Date(NOW) }).stores;
  const asks = stores.askLedgers.asks;
  unwrap(await ensureCapturedAskLifecycle({ askIdentity: ASK, asks, home, surface: "channel", userId: "U0OWNER" }));
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: {
        ...ASK,
        decision: DECISION,
        kind: "dispatched",
        leaseExpiresAt: "2099-01-01T00:00:00.000Z",
        tier: "fresh-visible-session",
        tsIso: "2026-10-02T00:00:00.000Z",
      },
      home,
    }),
  );
  if (firstAnswered) {
    unwrap(
      await appendAskLifecycleEvent({
        asks,
        event: {
          ...ASK,
          answerDigest: `sha256:${"a".repeat(64)}`,
          answerTs: "1785000100.000200",
          kind: "first-answered",
          leaseExpiresAt: "2099-01-02T00:00:00.000Z",
          owes: "pull-requests",
          tsIso: "2026-10-02T00:30:00.000Z",
          what: "open the PR",
        },
        home,
      }),
    );
  }
  const entry = unwrap(await capturedAskFor({ asks, channel: ASK.channel, home, messageTs: ASK.messageTs }))!;
  return { entry, home, stores };
}

/** The live screen read the sweep hands over, over a worker the caller names. */
function liveRead({
  home,
  sessionName,
}: {
  home: string;
  sessionName?: string;
}): Parameters<typeof reportStillWorking>[0]["read"] {
  const record: FreshDispatchRecord = {
    ...ASK,
    askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
    briefPath: join(home, "brief.json"),
    decision: DECISION,
    dispatchId: dispatchIdOf({ askIdentity: ASK }),
    execution: { mode: "single-turn", supervisorHost: "claude-code" },
    leaseExpiresAt: "2099-01-01T00:00:00.000Z",
    schemaVersion: 4,
    session: {
      endpointHandle: "surface:1",
      endpointId: "id-surface:1",
      handle: "workspace:1",
      harness: "cmux",
      host: "claude-code",
      sessionId: "id-workspace:1",
      ...(sessionName === undefined ? {} : { sessionName }),
    },
  };
  return { record, screen: "", truth: { kind: "working" } };
}

/** Run the report and hand back every line it wrote, plus how many courtesy updates failed. */
async function run({
  entry,
  home,
  sessionName,
  stores,
}: {
  entry: AskLifecycle;
  home: string;
  sessionName?: string;
  stores: TurnStores;
}): Promise<{ readonly failedUpdates: number; readonly lines: readonly string[] }> {
  const lines: string[] = [];
  let failedUpdates = 0;
  await reportStillWorking({
    deps: {
      processSnapshot: () => ({ kind: "rows", rows: [] }),
      writeLine: ({ line }) => {
        lines.push(line);
      },
    },
    entry,
    home,
    nowIso: NOW,
    onChecklistUpdateFailed: () => {
      failedUpdates += 1;
    },
    read: liveRead({ home, ...(sessionName === undefined ? {} : { sessionName }) }),
    stores,
  });
  return { failedUpdates, lines };
}

describe("reportStillWorking", () => {
  it("names the worker and says no reviewer is open, saying a record predating named workers is unnamed", async () => {
    const { entry, home, stores } = await dispatchedAsk();

    const { lines } = await run({ entry, home, stores });

    expect(lines[0]).toBe(
      "still working: C1/1785000000.000100 — worker (unnamed — this record predates named workers) (workspace:1); no reviewer open",
    );
  });

  it("addresses a named worker by name", async () => {
    const { entry, home, stores } = await dispatchedAsk();

    const { lines } = await run({ entry, home, sessionName: "answer-c1-1785", stores });

    expect(lines[0]).toBe(
      "still working: C1/1785000000.000100 — worker answer-c1-1785 (workspace:1); no reviewer open",
    );
  });

  it("reports an ask whose FIRST answer stands as still working, exactly like any live worker", async () => {
    const { entry, home, stores } = await dispatchedAsk({ firstAnswered: true });

    const { lines } = await run({ entry, home, sessionName: "answer-c1-1785", stores });

    expect(lines[0]).toBe(
      "still working: C1/1785000000.000100 — worker answer-c1-1785 (workspace:1); no reviewer open",
    );
  });

  it("names an open reviewer and tells the caller never to message it while its verdict is unwritten", async () => {
    const { entry, home, stores } = await dispatchedAsk();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    const record: ReviewRecord = {
      ...ASK,
      answerDigest: `sha256:${"a".repeat(64)}`,
      answerPath: join(home, "answer.json"),
      authorSession: "author workspace workspace:1 (id-workspace:1)",
      carriedUnresolved: [],
      packetPath: paths.packet,
      reviewer: {
        endpointHandle: "surface:9",
        endpointId: "id-surface:9",
        handle: "workspace:9",
        harness: "cmux",
        host: "claude-code",
        sessionId: "id-workspace:9",
        sessionName: "review-c1-1785",
      },
      reviewerSession: "reviewer workspace workspace:9 (id-workspace:9)",
      round: 1,
      schemaVersion: 3,
      spawnedAt: "2026-10-02T00:40:00.000Z",
      verdictPath: paths.verdict,
    };
    unwrap(await writeReview({ home, packet: "packet", record, turnRecords: stores.turnRecords }));

    const { lines } = await run({ entry, home, sessionName: "answer-c1-1785", stores });

    expect(lines[0]).toBe(
      "still working: C1/1785000000.000100 — worker answer-c1-1785 (workspace:1); " +
        "reviewer review-c1-1785 (workspace:9) — mid-verdict, never message it",
    );
  });

  it("pushes nothing to Slack for an ask with no progress card, and counts no failed update", async () => {
    const { entry, home, stores } = await dispatchedAsk();

    const { failedUpdates } = await run({ entry, home, stores });

    expect(failedUpdates).toBe(0);
  });
});
