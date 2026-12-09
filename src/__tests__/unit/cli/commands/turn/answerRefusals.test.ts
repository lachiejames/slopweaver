/**
 * The refusals `turn answer`'s direct mode owes an ask before it posts — read off a REAL ask-lifecycle fold over the
 * in-memory ask ledger, so every case is the shipped fold rather than a restatement of it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { refusalForBlockedOnHuman, refusalForStaleDecision } from "../../../../../cli/commands/turn/answerRefusals.js";
import { unwrap } from "../../../../../lib/result.js";
import type { AppendableAskLifecycleEvent } from "../../../../../live/ask/lifecycle.js";
import type { AskLifecyclePort } from "../../../../../live/ask/ports.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../../live/ask/store.js";
import type { RespondDecision } from "../../../../../live/turn/tier.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };

const DECISION: RespondDecision = {
  confidence: "high",
  needs: [],
  rationale: "context and judgement alone answer this",
  response: "respond",
  schemaVersion: 1,
  tier: "fresh-visible-session",
  truthMode: "none",
};

const OTHER_DECISION: RespondDecision = { ...DECISION, rationale: "a re-judged rationale" };

/** {@link DECISION} as a `dispatched` row written before `truthMode` existed recorded it. */
const { truthMode: _absentBefore436, ...PRE_TRUTH_MODE_DECISION } = DECISION;

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** One throwaway home and the ask ledger standing in for its store. */
interface World {
  readonly home: string;
  readonly asks: AskLifecyclePort;
}

/** A fresh home whose ledger holds nothing at all. */
function emptyWorld(): World {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-answer-refusals-"));
  fixtureDirs.push(home);
  return { asks: inMemoryAskLedgers().ledgers.asks, home };
}

/** A fresh home holding one captured ask. */
async function capturedWorld(): Promise<World> {
  const world = emptyWorld();
  unwrap(await ensureCapturedAskLifecycle({ ...world, askIdentity: ASK, surface: "channel", userId: "U0OWNER" }));
  return world;
}

/** Append one lifecycle event to the world's ledger. */
async function append({ world, event }: { world: World; event: AppendableAskLifecycleEvent }): Promise<void> {
  unwrap(await appendAskLifecycleEvent({ ...world, event }));
}

/** Append the `dispatched` event a real `turn dispatch` writes, under the decision the caller names. */
async function dispatch({ decision, world }: { decision: RespondDecision; world: World }): Promise<void> {
  await append({
    event: {
      ...ASK,
      decision,
      kind: "dispatched",
      leaseExpiresAt: "2099-01-01T00:00:00.000Z",
      tier: "fresh-visible-session",
      tsIso: "2026-10-02T00:00:00.000Z",
    },
    world,
  });
}

/** The blocked-on-human event a `turn block` records. */
const BLOCKED: AppendableAskLifecycleEvent = {
  ...ASK,
  kind: "blocked-on-human",
  need: "sign-in",
  stepText: "Waiting for sign-in",
  tsIso: "2026-10-02T00:01:00.000Z",
  what: "sign in to Datadog",
};

describe("refusalForBlockedOnHuman", () => {
  it("is absent for an ask nobody blocked", async () => {
    const world = await capturedWorld();

    expect(await refusalForBlockedOnHuman({ ...world, askIdentity: ASK })).toBeUndefined();
  });

  it("is absent for an ask the log has never heard of", async () => {
    const world = emptyWorld();

    expect(await refusalForBlockedOnHuman({ ...world, askIdentity: ASK })).toBeUndefined();
  });

  it("names what the owner still has to do while the ask is blocked on them", async () => {
    const world = await capturedWorld();
    await append({ event: BLOCKED, world });

    const refusal = (await refusalForBlockedOnHuman({ ...world, askIdentity: ASK }))!;

    expect(refusal.code).toBe("ASK_REFUSED");
    expect(refusal.message).toContain('"sign in to Datadog"');
  });

  it("lifts once `turn unblock` has recorded that the owner did the thing", async () => {
    const world = await capturedWorld();
    await append({ event: BLOCKED, world });
    await append({
      event: {
        ...ASK,
        kind: "unblocked",
        lifted: { need: "sign-in", what: "sign in to Datadog" },
        note: "signed in",
        tsIso: "2026-10-02T00:02:00.000Z",
      },
      world,
    });

    expect(await refusalForBlockedOnHuman({ ...world, askIdentity: ASK })).toBeUndefined();
  });
});

describe("refusalForStaleDecision", () => {
  it("trusts any decision for an ask `turn dispatch` never touched — a hand-authored fixture stays a valid entrance", async () => {
    const world = await capturedWorld();

    expect(await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION })).toBeUndefined();
  });

  it("trusts the decision the ask was dispatched under", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });

    expect(await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: { ...DECISION } })).toBeUndefined();
  });

  it("refuses a decision that is not the one the ask was dispatched under", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });

    const refusal = (await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: OTHER_DECISION }))!;

    expect(refusal.code).toBe("ASK_REFUSED");
    expect(refusal.message).toContain("does not match the decision this ask was actually dispatched under");
  });

  it("refuses every decision once the ask has been answered since its dispatch", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });
    await append({
      event: { ...ASK, answerTs: "1785000100.000200", kind: "answered", tsIso: "2026-10-02T00:05:00.000Z" },
      world,
    });

    const refusal = (await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION }))!;

    expect(refusal.message).toContain("already been resolved");
  });

  it("does NOT count a lease expiry as a resolution — it is a re-judgement candidate, not an ending", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });
    await append({ event: { ...ASK, kind: "lease-expired", tsIso: "2026-10-02T03:00:00.000Z" }, world });

    expect(await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION })).toBeUndefined();
  });

  it("does NOT count a posted FIRST answer as a resolution — the same worker is still building", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });
    await append({
      event: {
        ...ASK,
        answerDigest: `sha256:${"a".repeat(64)}`,
        answerTs: "1785000100.000200",
        kind: "first-answered",
        leaseExpiresAt: "2099-01-02T00:00:00.000Z",
        owes: "pull-requests",
        tsIso: "2026-10-02T00:05:00.000Z",
        what: "open the PR",
      },
      world,
    });

    expect(await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION })).toBeUndefined();
  });

  it("reads a pre-truthMode dispatch as a dispatch, and refuses a current decision as not the one it ran under", async () => {
    const world = await capturedWorld();
    // @ts-expect-error — a fresh append must carry truthMode, so an August-shaped row is written past the compiler.
    await dispatch({ decision: PRE_TRUTH_MODE_DECISION, world });

    const refusal = (await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION }))!;

    expect(refusal.code).toBe("ASK_REFUSED");
    expect(refusal.message).toContain("does not match the decision this ask was actually dispatched under");
  });

  it("judges against the LATEST dispatch generation, and a re-dispatch after an answer reopens the ask", async () => {
    const world = await capturedWorld();
    await dispatch({ decision: DECISION, world });
    await append({
      event: { ...ASK, answerTs: "1785000100.000200", kind: "answered", tsIso: "2026-10-02T00:05:00.000Z" },
      world,
    });
    await dispatch({ decision: OTHER_DECISION, world });

    expect(await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: OTHER_DECISION })).toBeUndefined();
    expect((await refusalForStaleDecision({ ...world, askIdentity: ASK, supplied: DECISION }))!.message).toContain(
      "does not match the decision",
    );
  });
});
