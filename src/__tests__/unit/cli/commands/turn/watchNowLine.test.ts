/**
 * `tickNowLine` — the card says the reviewer round while one is open, and the worker's own line otherwise. "Open"
 * is a fact about the stored review record (an in-memory store here) and the verdict a reviewer writes into its drop.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { tickNowLine } from "../../../../../cli/commands/turn/watchNowLine.js";
import { unwrap } from "../../../../../lib/result.js";
import type { TurnStores } from "../../../../../live/turn/ports.js";
import type { ReviewRecord } from "../../../../../live/turn/review.js";
import { reviewPaths } from "../../../../../live/turn/reviewDrop.js";
import { writeReview } from "../../../../../live/turn/reviewStore.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const ASK = { channel: "C1", messageTs: "1789443736.519609", threadTs: "1789443736.519609" };
const NOW = "2026-09-15T04:40:00.000Z";
const ACTIVITY = {
  callsSoFar: 3,
  latest: { target: "slopweaver turn review --poll", tool: "Bash", tsIso: "2026-09-15T04:39:00.000Z" },
};

/** A throwaway home and the in-memory stores standing in for its store. */
function emptyWorld(): { readonly home: string; readonly stores: TurnStores } {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-watch-now-"));
  dirs.push(home);
  return { home, stores: inMemoryTurnStores({ now: () => new Date(NOW) }).stores };
}

/** A home holding one review record for {@link ASK}, as `turn review` would have written it. */
async function homeWithRecord({ releasedAt }: { releasedAt?: string }): Promise<{
  home: string;
  record: ReviewRecord;
  stores: TurnStores;
}> {
  const { home, stores } = emptyWorld();
  const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
  const record: ReviewRecord = {
    ...ASK,
    answerDigest: "sha256:" + "a".repeat(64),
    answerPath: join(home, "answer.json"),
    authorSession: "author workspace workspace:1 (id-workspace:1)",
    carriedUnresolved: [],
    packetPath: paths.packet,
    ...(releasedAt === undefined ? {} : { releasedAt }),
    reviewStartedAt: "2026-09-15T04:00:00.000Z",
    reviewer: {
      endpointHandle: "surface:9",
      endpointId: "id-surface:9",
      handle: "workspace:9",
      harness: "cmux",
      host: "claude-code",
      sessionId: "id-workspace:9",
    },
    reviewerSession: "reviewer workspace workspace:9 (id-workspace:9)",
    round: 2,
    schemaVersion: 3,
    spawnedAt: "2026-09-15T04:31:00.000Z",
    verdictPath: paths.verdict,
  };
  unwrap(await writeReview({ home, packet: "packet", record, turnRecords: stores.turnRecords }));
  return { home, record, stores };
}

/** The now-line one tick renders. */
async function nowLine({ home, stores }: { home: string; stores: TurnStores }): Promise<string> {
  return unwrap(await tickNowLine({ activity: ACTIVITY, askIdentity: ASK, home, nowIso: NOW, stores }));
}

describe("tickNowLine", () => {
  it("shows the open reviewer round, its age and the whole review phase", async () => {
    const world = await homeWithRecord({});

    expect(await nowLine(world)).toBe(
      "now: still working, 57m · independent review, round 2 · open 9m · 40m in review so far",
    );
  });

  it("falls back to the worker's own line once the round's reviewer was released", async () => {
    const world = await homeWithRecord({ releasedAt: "2026-09-15T04:38:00.000Z" });

    expect(await nowLine(world)).toBe(
      "now: still working, 57m · getting a second opinion (started 1m ago) · 3 tool calls so far",
    );
  });

  it("falls back to the worker's own line once the reviewer's verdict is written", async () => {
    const world = await homeWithRecord({});
    writeFileSync(
      world.record.verdictPath,
      JSON.stringify({
        answerDigest: world.record.answerDigest,
        authorSession: world.record.authorSession,
        claims: [],
        outcome: "clean",
        reviewerSession: world.record.reviewerSession,
        schemaVersion: 1,
      }),
    );

    expect(await nowLine(world)).toBe(
      "now: still working, 57m · getting a second opinion (started 1m ago) · 3 tool calls so far",
    );
  });

  it("uses the worker's own line when no review was ever opened", async () => {
    expect(await nowLine(emptyWorld())).toBe(
      "now: still working, 57m · getting a second opinion (started 1m ago) · 3 tool calls so far",
    );
  });
});
