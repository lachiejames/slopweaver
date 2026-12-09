/*
 * The attempt register in the store: a claim is the insert of the next generation, a dead claimant's claim is
 * stacked over and never removed, two claimers racing over one abandoned claim admit exactly one, a settled
 * INCOMPLETE admits its one named retry, and a fallback claim is settled by a later process.
 */
import { describe, expect, it } from "vitest";

import { storeReviewAttemptPort } from "../../../codex/reviewAttemptStorePort.js";
import type { ProcessIdentity } from "../../../lib/processIdentity.js";
import { ok, unwrap, unwrapErr } from "../../../lib/result.js";
import {
  memoryReviewAttemptPort,
  memoryReviewAttemptRows,
  memoryReviewAttemptStore,
  unavailableReviewAttemptPort,
} from "../../codexPassFixture.js";

const HOME = "/fixture-home";
const KEY = { diffSha256: "d".repeat(64), propertyId: "description-review" };
const NOW = "2026-11-30T00:00:00.000Z";
const DEAD = (): ProcessIdentity => ({ running: false, start: undefined, zombie: false });

/** The generations a slot holds, read straight off the in-memory rows. */
function generationsOf({ store }: { store: ReturnType<typeof memoryReviewAttemptStore> }): readonly string[] {
  return [...store.claims.keys()].map((key) => key.split("\u0000").slice(2).join(".")).toSorted();
}

describe("the store-backed review-attempt register", () => {
  const claimOn = ({
    port,
    requestedRetryOf,
  }: {
    port: ReturnType<typeof memoryReviewAttemptPort>;
    requestedRetryOf?: string;
  }) => port.claim({ home: HOME, key: KEY, nowIso: NOW, requestedRetryOf, reviewer: "codex" });

  it("refuses a second claim while this live process holds the first", async () => {
    const port = memoryReviewAttemptPort();
    expect(unwrap(await claimOn({ port })).slot).toBe("initial");
    expect(unwrapErr(await claimOn({ port })).code).toBe("ATTEMPT_RUNNING");
  });

  it("stacks a claim over one whose claimant is dead, leaving the dead claim in place", async () => {
    const store = memoryReviewAttemptStore();
    unwrap(await claimOn({ port: memoryReviewAttemptPort({ store }) }));
    expect(unwrap(await claimOn({ port: memoryReviewAttemptPort({ identityOf: DEAD, store }) })).slot).toBe("initial");
    expect(generationsOf({ store })).toStrictEqual(["initial.0", "initial.1"]);
  });

  it("admits exactly one of two claimers that both read the same abandoned retry claim", async () => {
    const store = memoryReviewAttemptStore();
    const live = memoryReviewAttemptPort({ store });
    unwrap(await unwrap(await claimOn({ port: live })).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" }));
    unwrap(await claimOn({ port: live, requestedRetryOf: "A_1" }));
    const dead = memoryReviewAttemptPort({ identityOf: DEAD, store });
    let competitor: Awaited<ReturnType<typeof claimOn>> | undefined;
    const raced = storeReviewAttemptPort({
      seams: {
        connect: () => {
          const rows = memoryReviewAttemptRows({ store });
          return Promise.resolve(
            ok({
              ...rows,
              insert: async (request) => {
                competitor = await claimOn({ port: dead, requestedRetryOf: "A_1" });
                return rows.insert(request);
              },
            }),
          );
        },
        identityOf: DEAD,
        self: () => ({ pid: 4242, start: "fixture-start" }),
      },
    });
    const lost = await raced.claim({ home: HOME, key: KEY, nowIso: NOW, requestedRetryOf: "A_1", reviewer: "codex" });
    expect(unwrap(competitor!).slot).toBe("incomplete-retry");
    expect(unwrapErr(lost).code).toBe("ATTEMPT_RUNNING");
    expect(generationsOf({ store })).toStrictEqual(["incomplete-retry.0", "incomplete-retry.1", "initial.0"]);
    expect(unwrapErr(await claimOn({ port: live, requestedRetryOf: "A_1" })).code).toBe("ATTEMPT_RUNNING");
  });

  it("re-opens a released slot, and holds a conclusive one final", async () => {
    const port = memoryReviewAttemptPort();
    unwrap(await unwrap(await claimOn({ port })).settle({ atIso: NOW, attemptId: "A_0", outcome: "release" }));
    unwrap(await unwrap(await claimOn({ port })).settle({ atIso: NOW, attemptId: "A_1", outcome: "conclusive" }));
    expect(unwrapErr(await claimOn({ port })).code).toBe("ATTEMPT_CONCLUDED");
  });

  it("refuses a stale release after a later claim reuses the generation, leaving that claim running", async () => {
    const store = memoryReviewAttemptStore();
    const port = memoryReviewAttemptPort({ store });
    const first = unwrap(await claimOn({ port }));
    unwrap(await first.settle({ atIso: NOW, attemptId: "A_0", outcome: "release" }));
    unwrap(await claimOn({ port }));
    const stale = await first.settle({ atIso: NOW, attemptId: "A_0", outcome: "release" });
    expect(unwrapErr(stale).code).toBe("ATTEMPT_CLAIM_LOST");
    expect(generationsOf({ store })).toStrictEqual(["initial.0"]);
    expect(unwrapErr(await claimOn({ port })).code).toBe("ATTEMPT_RUNNING");
  });

  it("refuses settling a claim twice, keeping the first verdict", async () => {
    const port = memoryReviewAttemptPort();
    const held = unwrap(await claimOn({ port }));
    unwrap(await held.settle({ atIso: NOW, attemptId: "A_1", outcome: "conclusive" }));
    const again = await held.settle({ atIso: NOW, attemptId: "A_2", outcome: "incomplete" });
    expect(unwrapErr(again).code).toBe("ATTEMPT_CLAIM_LOST");
    expect(unwrap(await port.readConcluded({ home: HOME, key: KEY }))).toStrictEqual({
      attemptId: "A_1",
      reviewer: "codex",
    });
  });

  it("admits one named retry after an INCOMPLETE, then refuses a third", async () => {
    const port = memoryReviewAttemptPort();
    unwrap(await unwrap(await claimOn({ port })).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" }));
    expect(unwrapErr(await claimOn({ port })).code).toBe("RETRY_NOT_NAMED");
    const second = unwrap(await claimOn({ port, requestedRetryOf: "A_1" }));
    expect(second.slot).toBe("incomplete-retry");
    unwrap(await second.settle({ atIso: NOW, attemptId: "A_2", outcome: "incomplete" }));
    expect(unwrapErr(await claimOn({ port, requestedRetryOf: "A_1" })).code).toBe("ATTEMPTS_SPENT");
  });

  it("refuses rather than admits over a stored claim it cannot read", async () => {
    const store = memoryReviewAttemptStore();
    const port = memoryReviewAttemptPort({ store });
    unwrap(await claimOn({ port }));
    const [address] = [...store.claims.keys()];
    store.claims.set(address!, { not: "a claim" });
    expect(unwrapErr(await claimOn({ port })).code).toBe("ATTEMPT_STATE_UNREADABLE");
  });

  it("lets a later process settle a pending fallback claim, and nothing else", async () => {
    const port = memoryReviewAttemptPort();
    const held = unwrap(
      await port.claim({ home: HOME, key: KEY, nowIso: NOW, requestedRetryOf: undefined, reviewer: "claude-fallback" }),
    );
    const settle = { atIso: NOW, attemptId: "R_1", home: HOME, key: KEY, slot: held.slot };
    expect(unwrap(await port.settleClaimed({ ...settle, outcome: "incomplete" }))).toBe(true);
    expect(unwrapErr(await port.settleClaimed({ ...settle, outcome: "conclusive" })).message).toContain(
      "the initial slot holds no pending fallback claim to settle",
    );
    expect(unwrapErr(await claimOn({ port })).code).toBe("RETRY_NOT_NAMED");
  });

  it("reads back the attempt that concluded, through an incomplete initial to its retry", async () => {
    const store = memoryReviewAttemptStore();
    const port = memoryReviewAttemptPort({ store });
    const concluded = async () =>
      unwrap(await memoryReviewAttemptPort({ identityOf: DEAD, store }).readConcluded({ home: HOME, key: KEY }));
    const before = await concluded();
    unwrap(await unwrap(await claimOn({ port })).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" }));
    const afterIncomplete = await concluded();
    const secondAttempt = unwrap(await claimOn({ port, requestedRetryOf: "A_1" }));
    unwrap(await secondAttempt.settle({ atIso: NOW, attemptId: "A_2", outcome: "conclusive" }));
    expect([before, afterIncomplete, await concluded()]).toStrictEqual([
      undefined,
      undefined,
      { attemptId: "A_2", reviewer: "codex" },
    ]);
  });

  it("refuses a stored claim it cannot read rather than answering nothing concluded", async () => {
    const store = memoryReviewAttemptStore();
    const port = memoryReviewAttemptPort({ store });
    unwrap(await unwrap(await claimOn({ port })).settle({ atIso: NOW, attemptId: "A_1", outcome: "conclusive" }));
    const [address] = [...store.claims.keys()];
    store.claims.set(address!, "{ not json");
    expect(unwrapErr(await port.readConcluded({ home: HOME, key: KEY })).code).toBe("ATTEMPT_STATE_UNREADABLE");
  });

  it("refuses every operation with the outage when the store cannot be opened", async () => {
    const port = unavailableReviewAttemptPort();
    expect(unwrapErr(await port.readConcluded({ home: HOME, key: KEY })).code).toBe("ATTEMPT_STORE_UNAVAILABLE");
    expect(unwrapErr(await claimOn({ port })).code).toBe("ATTEMPT_STORE_UNAVAILABLE");
  });
});
