/**
 * `reviewOpenAdmission` — whether `turn review --answer` may open a round, judged on the outgoing round's own
 * files read back from a temp home, and the per-ask lock that keeps two opens from judging one absence.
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
import type { ReviewRecord } from "../../../../../live/turn/review.js";
import { reviewPaths, writeReview } from "../../../../../live/turn/reviewStore.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const DISPATCH = '\'["C1","1785000000.000100","1785000000.000100"]\'';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-review-admission-"));
  dirs.push(home);
  return home;
}

function recordIn({ home, over = {} }: { home: string; over?: Partial<ReviewRecord> }): ReviewRecord {
  const paths = reviewPaths({ askIdentity: ASK, home });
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

/** Lay a record down in a fresh home, and optionally a verdict beside it. */
function homeWith({
  over = {},
  verdict,
}: {
  over?: Partial<ReviewRecord>;
  verdict?: "own" | "superseded" | "invalid";
}): string {
  const home = freshHome();
  const record = recordIn({ home, over });
  writeReview({ home, packet: "# packet", record });
  if (verdict === "own") {
    writeVerdict({ record });
  }
  if (verdict === "superseded") {
    writeVerdict({ over: { reviewerSession: "reviewer workspace workspace:3 (id-workspace:3)" }, record });
  }
  if (verdict === "invalid") {
    writeFileSync(record.verdictPath, "{ half a verdict", "utf8");
  }
  return home;
}

function refusalFor({ home }: { home: string }): readonly string[] | undefined {
  const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: readOutgoingRound({ askIdentity: ASK, home }) });
  return refusal === undefined ? undefined : turnCommandErrorLines({ error: refusal });
}

describe("outgoingRoundRefusal", () => {
  it("opens round 1 when no review was ever opened", () => {
    const home = freshHome();
    const outgoing = readOutgoingRound({ askIdentity: ASK, home });

    expect(outgoing.kind).toBe("absent");
    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBeUndefined();
    expect(inheritedRound({ outgoing }).round).toBe(1);
  });

  it("REFUSES a truncated record rather than reading it as no review — the Codex counterexample", () => {
    const home = homeWith({});
    const path = reviewPaths({ askIdentity: ASK, home }).record;
    writeFileSync(path, '{"channel":"C1","messageTs":"17', "utf8");

    const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: readOutgoingRound({ askIdentity: ASK, home }) });

    expect(refusal!.code).toBe("REVIEW_RECORD_UNREADABLE");
    expect(refusal!.message).toContain(`the review record at ${path} is there but cannot be read (not JSON: `);
    expect(refusal!.message).toContain("it may name a reviewer that is still live, so it is not read as no review");
  });

  it("REFUSES a record that is a directory: an unreadable path is not an absent one", () => {
    const home = freshHome();
    mkdirSync(reviewPaths({ askIdentity: ASK, home }).record, { recursive: true });

    const refusal = outgoingRoundRefusal({ askIdentity: ASK, outgoing: readOutgoingRound({ askIdentity: ASK, home }) });

    expect(refusal!.code).toBe("REVIEW_RECORD_UNREADABLE");
  });

  it("REFUSES while the outgoing reviewer is unreleased and has written nothing, naming poll and close", () => {
    expect(refusalFor({ home: homeWith({}) })).toStrictEqual([
      "round 2's reviewer workspace workspace:9 is still open on this ask and has not written its own verdict " +
        "(verdict file: absent) — another round now would open a second reviewer beside it",
      `wait for its verdict: slopweaver turn review --dispatch ${DISPATCH} --poll --wait`,
      `or release it once it has stopped: slopweaver turn review --dispatch ${DISPATCH} --close — which releases ` +
        "only on proof it stopped (its own verdict, or its session gone) and refuses otherwise",
    ]);
  });

  it("REFUSES over a previous round's verdict: a superseded file is not this reviewer finishing", () => {
    expect(refusalFor({ home: homeWith({ verdict: "superseded" }) })![0]).toContain("(verdict file: superseded)");
  });

  it("REFUSES over a verdict file that will not parse: the reviewer may still be writing it", () => {
    expect(refusalFor({ home: homeWith({ verdict: "invalid" }) })![0]).toContain("(verdict file: invalid)");
  });

  it("names an app reviewer as an app session", () => {
    const home = homeWith({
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

    expect(refusalFor({ home })![0]).toContain("round 2's reviewer app session app:abc-1 is still open");
  });

  it("OPENS the next round once the outgoing reviewer wrote its own verdict, without a --close first", () => {
    const home = homeWith({ verdict: "own" });
    const outgoing = readOutgoingRound({ askIdentity: ASK, home });

    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBeUndefined();
    expect(inheritedRound({ outgoing }).round).toBe(3);
    expect(inheritedRound({ outgoing }).previousOutcome).toBe("broken");
  });

  it("OPENS the next round once the outgoing reviewer was released, verdict or none", () => {
    const home = homeWith({ over: { releasedAt: "2026-08-25T00:30:00.000Z" } });
    const outgoing = readOutgoingRound({ askIdentity: ASK, home });

    expect(outgoingRoundRefusal({ askIdentity: ASK, outgoing })).toBeUndefined();
    expect(inheritedRound({ outgoing }).round).toBe(3);
    expect(inheritedRound({ outgoing }).previousOutcome).toBeUndefined();
  });

  it("carries no verdict forward from a released round whose file a previous round wrote", () => {
    const home = homeWith({ over: { releasedAt: "2026-08-25T00:30:00.000Z" }, verdict: "superseded" });

    expect(inheritedRound({ outgoing: readOutgoingRound({ askIdentity: ASK, home }) }).previousOutcome).toBeUndefined();
  });
});

describe("claimReviewOpen", () => {
  it("lets one open hold an ask at a time, and the next in once it releases", () => {
    const home = freshHome();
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
    const home = freshHome();
    const held = unwrap(claimReviewOpen({ askIdentity: ASK, home, nowIso: "2026-12-02T10:00:00.000Z" }));

    const late = claimReviewOpen({ askIdentity: ASK, home, nowIso: "2026-12-02T10:20:00.000Z" });

    expect(unwrapErr(late).code).toBe("REVIEW_OPEN_LOCKED");
    expect(unwrapErr(late).message).toContain("it was ALIVE when checked at 2026-12-02T10:20:00.000Z");
    held.release();
  });

  it("does not hold a different ask", () => {
    const home = freshHome();
    const nowIso = "2026-12-02T10:00:00.000Z";
    const held = unwrap(claimReviewOpen({ askIdentity: ASK, home, nowIso }));
    const other = claimReviewOpen({ askIdentity: { ...ASK, messageTs: "1785000000.000200" }, home, nowIso });

    expect(other.isOk()).toBe(true);
    unwrap(other).release();
    held.release();
  });
});
