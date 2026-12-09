/*
 * One slot read off the store and judged: empty reads as generation -1, a claim's claimant decides running against
 * abandoned by pid AND start stamp, a settled claim reads settled, and a row that is not this slot's claim refuses.
 */
import { describe, expect, it } from "vitest";

import { readSlot } from "../../../codex/reviewAttemptSlots.js";
import type { ReviewAttemptClaim } from "../../../codex/reviewAttempts.js";
import type { ProcessIdentity } from "../../../lib/processIdentity.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { memoryReviewAttemptRows, memoryReviewAttemptStore } from "../../codexPassFixture.js";

const KEY = { diffSha256: "d".repeat(64), propertyId: "slot-01" };
const LIVE = (): ProcessIdentity => ({ running: true, start: "start-1", zombie: false });
const REUSED = (): ProcessIdentity => ({ running: true, start: "start-2", zombie: false });

const CLAIM: ReviewAttemptClaim = {
  claimantPid: 4242,
  claimantStart: "start-1",
  claimedAtIso: "2026-12-09T00:00:00.000Z",
  claimId: "claim-1",
  key: KEY,
  reviewer: "codex",
  schemaVersion: 1,
  slot: "initial",
};

/** The rows over a store holding `stored` at the initial slot's generation 0, or nothing. */
async function rowsHolding({ stored }: { stored?: unknown }): Promise<ReturnType<typeof memoryReviewAttemptRows>> {
  const store = memoryReviewAttemptStore();
  const rows = memoryReviewAttemptRows({ store });
  if (stored !== undefined) {
    unwrap(await rows.insert({ address: { generation: 0, key: KEY, slot: "initial" }, claim: CLAIM }));
    const [address] = [...store.claims.keys()];
    store.claims.set(address!, stored);
  }
  return rows;
}

describe("readSlot", () => {
  it("reads an empty slot as generation -1", async () => {
    const rows = await rowsHolding({});
    expect(unwrap(await readSlot({ identityOf: LIVE, key: KEY, rows, slot: "initial" }))).toStrictEqual({
      generation: -1,
      state: { kind: "empty" },
    });
  });

  it("reads a claim whose claimant is alive at the recorded start stamp as running", async () => {
    const rows = await rowsHolding({ stored: CLAIM });
    const reading = unwrap(await readSlot({ identityOf: LIVE, key: KEY, rows, slot: "initial" }));
    expect([reading.generation, reading.state.kind]).toStrictEqual([0, "running"]);
  });

  it("reads a claim as abandoned when its pid now belongs to another process", async () => {
    const rows = await rowsHolding({ stored: CLAIM });
    expect(unwrap(await readSlot({ identityOf: REUSED, key: KEY, rows, slot: "initial" })).state.kind).toBe(
      "abandoned",
    );
  });

  it("reads a settled claim as settled whatever its claimant is doing", async () => {
    const settled = {
      ...CLAIM,
      settled: { atIso: "2026-12-09T00:01:00.000Z", attemptId: "A_1", outcome: "conclusive" },
    };
    const rows = await rowsHolding({ stored: settled });
    expect(unwrap(await readSlot({ identityOf: REUSED, key: KEY, rows, slot: "initial" })).state.kind).toBe("settled");
  });

  it("refuses a row whose claim id is not a string, naming the table and key", async () => {
    const rows = await rowsHolding({ stored: { ...CLAIM, claimId: 7 } });
    const refused = unwrapErr(await readSlot({ identityOf: LIVE, key: KEY, rows, slot: "initial" }));
    expect(refused.code).toBe("ATTEMPT_STATE_UNREADABLE");
    expect(refused.message).toContain(`codex_review_attempt ${KEY.diffSha256}/slot-01/initial`);
  });
});
