/**
 * `reviewOpenAdmission` — whether `turn review --answer` may open a round, judged on the outgoing round's stored
 * records over the in-memory fakes, and the per-ask lock that keeps two opens from judging one absence.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { turnCommandErrorLines } from "../../../../../cli/commands/turn/errors.js";
import {
  claimReviewOpen,
  outgoingRoundRefusal,
  readOutgoingRound,
} from "../../../../../cli/commands/turn/reviewOpenAdmission.js";
import { inheritedRound } from "../../../../../cli/commands/turn/reviewPacket.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { TurnStores } from "../../../../../live/turn/ports.js";
import type { ReviewRecord } from "../../../../../live/turn/review.js";
import { reviewPaths } from "../../../../../live/turn/reviewDrop.js";
import { writeReview } from "../../../../../live/turn/reviewStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const ASK_KEY = "C1-1785000000.000100";
const DISPATCH = '\'["C1","1785000000.000100","1785000000.000100"]\'';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh home and fresh in-memory stores. */
function fresh(): { home: string } & ReturnType<typeof inMemoryTurnStores> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-review-admission-"));
  dirs.push(home);
  return { home, ...inMemoryTurnStores({ now: () => new Date("2026-12-01T00:00:00.000Z") }) };
}

function recordIn({ home, over = {} }: { home: string; over?: Partial<ReviewRecord> }): ReviewRecord {
  const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
  return {
    ...ASK,
    answerDigest: "sha256:" + "a".repeat(64),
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
    },
    reviewerSession: "reviewer workspace workspace:9 (id-workspace:9)",
    round: 2,
    schemaVersion: 3,
    spawnedAt: "2026-08-25T00:00:00.000Z",
    verdictPath: paths.verdict,
    ...over,
  };
}

function writeVerdict({ record, over = {} }: { record: ReviewRecord; over?: Record<string, unknown> }): void {
  const verdict = {
    answerDigest: record.answerDigest,
    authorSession: record.authorSession,
    claims: [{ evidence: "the thread", impact: "high", support: "unsupported", text: "a claim" }],
    outcome: "broken",
    reviewerSession: record.reviewerSession,
    schemaVersion: 1,
    ...over,
  };
  writeFileSync(record.verdictPath, JSON.stringify(verdict), "utf8");
}

/** Store a record, and optionally drop a verdict for it. */
async function storedWith({
  over = {},
  verdict,
}: {
  over?: Partial<ReviewRecord>;
  verdict?: "own" | "superseded" | "invalid";
}): Promise<{ home: string; stores: TurnStores }> {
  const { home, stores } = fresh();
  const record = recordIn({ home, over });
  unwrap(await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords }));
  if (verdict === "own") {
    writeVerdict({ record });
  }
  if (verdict === "superseded") {
    writeVerdict({ over: { reviewerSession: "reviewer workspace workspace:3 (id-workspace:3)" }, record });
  }
  if (verdict === "invalid") {
    writeFileSync(record.verdictPath, "{ half a verdict", "utf8");
  }
  return { home, stores };
}

async function outgoingOf({
  home,
  stores,
}: {
  home: string;
  stores: TurnStores;
}): ReturnType<typeof readOutgoingRound> {
  return readOutgoingRound({ askIdentity: ASK, home, turnRecords: stores.turnRecords });
}

async function refusalFor({
  home,
  stores,
}: {
  home: string;
  stores: TurnStores;
}): Promise<readonly string[] | undefined> {
  const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: await outgoingOf({ home, stores }) });
  return refusal === undefined ? undefined : turnCommandErrorLines({ error: refusal });
}

describe("outgoingRoundRefusal", () => {
  it("opens round 1 when no review was ever opened", async () => {
    const outgoing = await outgoingOf(fresh());

    expect(outgoing.kind).toBe("absent");
    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBe(undefined);
    expect(inheritedRound({ outgoing }).round).toBe(1);
  });

  it("REFUSES a truncated record rather than reading it as no review — the Codex counterexample", async () => {
    const { home, stores } = fresh();
    const dir = join(stateHomePaths({ home }).live.slack.reviews, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), '{"channel":"C1","messageTs":"17', "utf8");

    const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: await outgoingOf({ home, stores }) });

    expect(refusal!.code).toBe("REVIEW_RECORD_UNREADABLE");
    expect(refusal!.message).toContain(
      `the review record at store:slack-review-records/${ASK_KEY} is there but cannot be read (`,
    );
    expect(refusal!.message).toContain("it may name a reviewer that is still live, so it is not read as no review");
  });

  it("REFUSES when the store cannot be reached: an outage is not an absent record", async () => {
    const { home, stores, fakes } = fresh();
    fakes.reviewRecords.failNext({ code: "storeUnavailable" });

    const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: await outgoingOf({ home, stores }) });

    expect(refusal!.code).toBe("REVIEW_RECORD_UNREADABLE");
  });

  it("REFUSES while the outgoing reviewer is unreleased and has written nothing, naming poll and close", async () => {
    expect(await refusalFor(await storedWith({}))).toStrictEqual([
      "round 2's reviewer workspace workspace:9 is still open on this ask and has not written its own verdict " +
        "(verdict file: absent) — another round now would open a second reviewer beside it",
      `wait for its verdict: slopweaver turn review --dispatch ${DISPATCH} --poll --wait`,
      `or release it once it has stopped: slopweaver turn review --dispatch ${DISPATCH} --close — which releases ` +
        "only on proof it stopped (its own verdict, or its session gone) and refuses otherwise",
    ]);
  });

  it("REFUSES over a previous round's verdict: a superseded file is not this reviewer finishing", async () => {
    expect((await refusalFor(await storedWith({ verdict: "superseded" })))![0]).toContain("(verdict file: superseded)");
  });

  it("REFUSES over a verdict that will not parse: the reviewer may still be writing it", async () => {
    expect((await refusalFor(await storedWith({ verdict: "invalid" })))![0]).toContain("(verdict file: invalid)");
  });

  it("names an app reviewer as an app session", async () => {
    const stored = await storedWith({
      over: {
        reviewer: {
          endpointHandle: "app:abc-1",
          endpointId: "abc-1",
          handle: "app:abc-1",
          harness: "app",
          host: "claude-code",
          sessionId: "abc-1",
        },
      },
    });

    expect((await refusalFor(stored))![0]).toContain("round 2's reviewer app session app:abc-1 is still open");
  });

  it("OPENS the next round once the outgoing reviewer wrote its own verdict, without a --close first", async () => {
    const outgoing = await outgoingOf(await storedWith({ verdict: "own" }));

    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBe(undefined);
    expect(inheritedRound({ outgoing }).round).toBe(3);
    expect(inheritedRound({ outgoing }).previousOutcome).toBe("broken");
  });

  it("OPENS the next round once the outgoing reviewer was released, verdict or none", async () => {
    const outgoing = await outgoingOf(await storedWith({ over: { releasedAt: "2026-08-25T00:30:00.000Z" } }));

    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBe(undefined);
    expect(inheritedRound({ outgoing }).round).toBe(3);
    expect(inheritedRound({ outgoing }).previousOutcome).toBe(undefined);
  });

  it("carries no verdict forward from a released round whose verdict a previous round wrote", async () => {
    const stored = await storedWith({ over: { releasedAt: "2026-08-25T00:30:00.000Z" }, verdict: "superseded" });

    expect(inheritedRound({ outgoing: await outgoingOf(stored) }).previousOutcome).toBe(undefined);
  });
});

describe("claimReviewOpen", () => {
  it("lets one open hold an ask at a time, and the next in once it releases", () => {
    const { home } = fresh();
    const nowIso = "2026-12-02T10:00:00.000Z";
    const first = claimReviewOpen({ askIdentity: ASK, home, nowIso });
    expect(first.isOk()).toBe(true);

    const second = claimReviewOpen({ askIdentity: ASK, home, nowIso });
    expect(second.isErr()).toBe(true);
    expect(unwrapErr(second).code).toBe("REVIEW_OPEN_LOCKED");
    expect(unwrapErr(second).message).toContain("another turn review is opening a reviewer on this ask");

    unwrap(first).release();
    const third = claimReviewOpen({ askIdentity: ASK, home, nowIso });
    expect(third.isOk()).toBe(true);
    unwrap(third).release();
  });

  it("still refuses a second open long past the default stale window while the first holder lives", () => {
    const { home } = fresh();
    const held = unwrap(claimReviewOpen({ askIdentity: ASK, home, nowIso: "2026-12-02T10:00:00.000Z" }));

    const late = claimReviewOpen({ askIdentity: ASK, home, nowIso: "2026-12-02T10:20:00.000Z" });

    expect(unwrapErr(late).code).toBe("REVIEW_OPEN_LOCKED");
    expect(unwrapErr(late).message).toContain("it was ALIVE when checked at 2026-12-02T10:20:00.000Z");
    held.release();
  });

  it("does not hold a different ask", () => {
    const { home } = fresh();
    const nowIso = "2026-12-02T10:00:00.000Z";
    const held = unwrap(claimReviewOpen({ askIdentity: ASK, home, nowIso }));
    const other = claimReviewOpen({ askIdentity: { ...ASK, messageTs: "1785000000.000200" }, home, nowIso });

    expect(other.isOk()).toBe(true);
    unwrap(other).release();
    held.release();
  });
});
