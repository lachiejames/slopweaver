/*
 * The attempt register on disk: a claim is an exclusive create of the next numbered file, a dead claimant's claim is
 * stacked over and never removed, two claimers racing over one abandoned claim admit exactly one, a settled
 * INCOMPLETE admits its one named retry, and a fallback claim is settled by a later process.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  claimReviewAttempt,
  readConcludedReviewAttempt,
  settleClaimedReviewAttempt,
} from "../../../codex/reviewAttemptStore.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const KEY = { diffSha256: "d".repeat(64), propertyId: "description-review" };
const NOW = "2026-11-30T00:00:00.000Z";
const DEAD = (): { running: boolean; start: string | undefined; zombie: boolean } => ({
  running: false,
  start: undefined,
  zombie: false,
});

describe("claimReviewAttempt", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sw-attempts-"));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  const claim = (over: { requestedRetryOf?: string; identityOf?: typeof DEAD; beforeCreate?: () => void } = {}) =>
    claimReviewAttempt({
      key: KEY,
      nowIso: NOW,
      orchestrationRoot: root,
      requestedRetryOf: over.requestedRetryOf,
      reviewer: "codex",
      ...(over.identityOf === undefined ? {} : { identityOf: over.identityOf }),
      ...(over.beforeCreate === undefined ? {} : { beforeCreate: over.beforeCreate }),
    });
  const claimFiles = (): readonly string[] => {
    const [directory] = readdirSync(join(root, "review-attempts"));
    return readdirSync(join(root, "review-attempts", directory!)).toSorted();
  };

  it("refuses a second claim while this live process holds the first", () => {
    expect(unwrap(claim()).slot).toBe("initial");
    expect(unwrapErr(claim()).code).toBe("ATTEMPT_RUNNING");
  });

  it("stacks a claim over one whose claimant is dead, leaving the dead claim in place", () => {
    unwrap(claim());
    expect(unwrap(claim({ identityOf: DEAD })).slot).toBe("initial");
    expect(claimFiles()).toStrictEqual(["initial.0.json", "initial.1.json"]);
  });

  it("admits exactly one of two claimers that both read the same abandoned retry claim", () => {
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" });
    unwrap(claim({ requestedRetryOf: "A_1" }));
    let competitor: ReturnType<typeof claim> | undefined;
    const raced = claim({
      beforeCreate: () => {
        competitor = claim({ identityOf: DEAD, requestedRetryOf: "A_1" });
      },
      identityOf: DEAD,
      requestedRetryOf: "A_1",
    });
    expect(unwrap(competitor!).slot).toBe("incomplete-retry");
    expect(unwrapErr(raced).code).toBe("ATTEMPT_RUNNING");
    expect(claimFiles()).toStrictEqual(["incomplete-retry.0.json", "incomplete-retry.1.json", "initial.0.json"]);
    expect(unwrapErr(claim({ requestedRetryOf: "A_1" })).code).toBe("ATTEMPT_RUNNING");
  });

  it("re-opens a released slot, and holds a conclusive one final", () => {
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_0", outcome: "release" });
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_1", outcome: "conclusive" });
    expect(unwrapErr(claim()).code).toBe("ATTEMPT_CONCLUDED");
  });

  it("admits one named retry after an INCOMPLETE, then refuses a third", () => {
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" });
    expect(unwrapErr(claim()).code).toBe("RETRY_NOT_NAMED");
    const second = unwrap(claim({ requestedRetryOf: "A_1" }));
    expect(second.slot).toBe("incomplete-retry");
    second.settle({ atIso: NOW, attemptId: "A_2", outcome: "incomplete" });
    expect(unwrapErr(claim({ requestedRetryOf: "A_1" })).code).toBe("ATTEMPTS_SPENT");
  });

  it("refuses rather than admits over a slot file it cannot read", () => {
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_0", outcome: "release" });
    const [directory] = readdirSync(join(root, "review-attempts"));
    writeFileSync(join(root, "review-attempts", directory!, "initial.0.json"), "{ not json");
    expect(unwrapErr(claim()).code).toBe("ATTEMPT_STATE_UNREADABLE");
  });

  it("lets a later process settle a pending fallback claim, and nothing else", () => {
    const held = unwrap(
      claimReviewAttempt({
        key: KEY,
        nowIso: NOW,
        orchestrationRoot: root,
        requestedRetryOf: undefined,
        reviewer: "claude-fallback",
      }),
    );
    const settle = { atIso: NOW, attemptId: "R_1", key: KEY, orchestrationRoot: root, slot: held.slot };
    expect(unwrap(settleClaimedReviewAttempt({ ...settle, outcome: "incomplete" }))).toBe(true);
    expect(unwrapErr(settleClaimedReviewAttempt({ ...settle, outcome: "conclusive" })).message).toContain(
      "the initial slot holds no pending fallback claim to settle",
    );
    expect(unwrapErr(claim()).code).toBe("RETRY_NOT_NAMED");
  });

  it("reads back the attempt that concluded, through an incomplete initial to its retry", () => {
    const concluded = (): ReturnType<typeof readConcludedReviewAttempt> =>
      readConcludedReviewAttempt({ identityOf: DEAD, key: KEY, orchestrationRoot: root });
    const before = unwrap(concluded());
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_1", outcome: "incomplete" });
    const afterIncomplete = unwrap(concluded());
    unwrap(claim({ requestedRetryOf: "A_1" })).settle({ atIso: NOW, attemptId: "A_2", outcome: "conclusive" });
    expect([before, afterIncomplete, unwrap(concluded())]).toStrictEqual([
      undefined,
      undefined,
      { attemptId: "A_2", reviewer: "codex" },
    ]);
  });

  it("refuses a slot file it cannot read rather than answering nothing concluded", () => {
    unwrap(claim()).settle({ atIso: NOW, attemptId: "A_1", outcome: "conclusive" });
    const [directory] = readdirSync(join(root, "review-attempts"));
    writeFileSync(join(root, "review-attempts", directory!, "initial.0.json"), "{ not json");
    expect(unwrapErr(readConcludedReviewAttempt({ key: KEY, orchestrationRoot: root })).code).toBe(
      "ATTEMPT_STATE_UNREADABLE",
    );
  });
});
