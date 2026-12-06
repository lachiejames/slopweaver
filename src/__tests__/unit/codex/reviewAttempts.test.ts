/*
 * The two attempts a ledger-contracted review gets over one diff and property: an initial, and one retry admitted
 * only after an INCOMPLETE and only when it names it.
 */
import { describe, expect, it } from "vitest";

import {
  attemptOutcomeOf,
  concludedReviewAttemptOf,
  decideReviewAttemptAdmission,
  type ReviewAttemptClaim,
  type ReviewAttemptOutcome,
  type ReviewAttemptSlot,
  type ReviewAttemptSlotState,
} from "../../../codex/reviewAttempts.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const EMPTY: ReviewAttemptSlotState = { kind: "empty" };

/** A claim on one slot, settled when an outcome is named. */
function claim({
  attemptId,
  outcome,
  slot,
}: {
  attemptId: string;
  outcome?: ReviewAttemptOutcome;
  slot: ReviewAttemptSlot;
}): ReviewAttemptClaim {
  const base = {
    claimantPid: 41,
    claimantStart: "Mon Nov 30 00:00:00 2026",
    claimedAtIso: "2026-11-30T00:00:00.000Z",
    key: { diffSha256: "d".repeat(64), propertyId: "description-review" },
    reviewer: "codex" as const,
    schemaVersion: 1 as const,
    slot,
  };
  return outcome === undefined ? base : { ...base, settled: { atIso: "2026-11-30T00:05:00.000Z", attemptId, outcome } };
}

const settled = (over: { attemptId: string; outcome: ReviewAttemptOutcome; slot: ReviewAttemptSlot }) =>
  ({ claim: claim(over), kind: "settled" }) as const;
const INCOMPLETE = settled({ attemptId: "A_1", outcome: "incomplete", slot: "initial" });

describe("decideReviewAttemptAdmission", () => {
  it("admits a first attempt into an empty initial slot, and over an abandoned one", () => {
    expect(
      unwrap(decideReviewAttemptAdmission({ initial: EMPTY, requestedRetryOf: undefined, retry: EMPTY })),
    ).toStrictEqual({ slot: "initial" });
    const abandoned = { claim: claim({ attemptId: "A_0", slot: "initial" }), kind: "abandoned" } as const;
    expect(
      unwrap(decideReviewAttemptAdmission({ initial: abandoned, requestedRetryOf: undefined, retry: EMPTY })),
    ).toStrictEqual({ slot: "initial" });
  });

  it("refuses a retry flag when there is nothing to retry", () => {
    expect(
      unwrapErr(decideReviewAttemptAdmission({ initial: EMPTY, requestedRetryOf: "A_1", retry: EMPTY })).code,
    ).toBe("NOTHING_TO_RETRY");
  });

  it("refuses while the initial attempt runs", () => {
    const running = { claim: claim({ attemptId: "A_1", slot: "initial" }), kind: "running" } as const;
    const failure = unwrapErr(
      decideReviewAttemptAdmission({ initial: running, requestedRetryOf: undefined, retry: EMPTY }),
    );
    expect(failure.code).toBe("ATTEMPT_RUNNING");
    expect(failure.message).toBe(
      "the initial attempt over this diff and property is still running under a live process; wait for it to settle",
    );
  });

  it("treats a verdict as final, retry flag or not", () => {
    const clean = settled({ attemptId: "A_1", outcome: "conclusive", slot: "initial" });
    for (const requestedRetryOf of [undefined, "A_1"]) {
      expect(unwrapErr(decideReviewAttemptAdmission({ initial: clean, requestedRetryOf, retry: EMPTY })).code).toBe(
        "ATTEMPT_CONCLUDED",
      );
    }
  });

  it("admits the one retry after an INCOMPLETE only when it names that attempt", () => {
    const unnamed = unwrapErr(
      decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: undefined, retry: EMPTY }),
    );
    expect(unnamed.message).toBe(
      "attempt A_1 came back without a verdict; its one retry runs over the same packet with --retry-after-incomplete A_1",
    );
    expect(
      unwrapErr(decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: "A_9", retry: EMPTY })).code,
    ).toBe("RETRY_NOT_NAMED");
    expect(
      unwrap(decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: "A_1", retry: EMPTY })),
    ).toStrictEqual({ slot: "incomplete-retry" });
  });

  it("refuses a concurrent retry, re-admits over an abandoned one, and refuses a third attempt", () => {
    const running = { claim: claim({ attemptId: "A_2", slot: "incomplete-retry" }), kind: "running" } as const;
    expect(
      unwrapErr(decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: "A_1", retry: running })).code,
    ).toBe("ATTEMPT_RUNNING");
    const abandoned = { ...running, kind: "abandoned" } as const;
    expect(
      unwrap(decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: "A_1", retry: abandoned })),
    ).toStrictEqual({ slot: "incomplete-retry" });
    const spent = settled({ attemptId: "A_2", outcome: "incomplete", slot: "incomplete-retry" });
    const failure = unwrapErr(
      decideReviewAttemptAdmission({ initial: INCOMPLETE, requestedRetryOf: "A_1", retry: spent }),
    );
    expect(failure.code).toBe("ATTEMPTS_SPENT");
    expect(failure.message).toBe(
      "both attempts over this diff and property are spent (A_1, A_2); a changed description is a new packet",
    );
  });
});

describe("attemptOutcomeOf", () => {
  it("settles a verdict conclusive, a ledger shortfall incomplete, and releases every other ending", () => {
    expect(attemptOutcomeOf({ outcome: { kind: "answered" } })).toBe("conclusive");
    expect(attemptOutcomeOf({ outcome: { kind: "no-verdict", reason: "incomplete-evidence-ledger" } })).toBe(
      "incomplete",
    );
    expect(attemptOutcomeOf({ outcome: { kind: "no-verdict", reason: "no-conclusion-in-bound" } })).toBe("release");
    expect(attemptOutcomeOf({ outcome: { kind: "fatal" } })).toBe("release");
  });
});

describe("concludedReviewAttemptOf", () => {
  it("answers the retry's conclusive attempt over the initial's, and the initial's when no retry concluded", () => {
    const retried = settled({ attemptId: "A_2", outcome: "conclusive", slot: "incomplete-retry" });
    const first = settled({ attemptId: "A_1", outcome: "conclusive", slot: "initial" });
    expect([
      concludedReviewAttemptOf({ initial: INCOMPLETE, retry: retried }),
      concludedReviewAttemptOf({ initial: first, retry: EMPTY }),
    ]).toStrictEqual([
      { attemptId: "A_2", reviewer: "codex" },
      { attemptId: "A_1", reviewer: "codex" },
    ]);
  });

  it("answers nothing while no slot settled conclusive", () => {
    const running = { claim: claim({ attemptId: "A_1", slot: "initial" }), kind: "running" } as const;
    const abandoned = { ...running, kind: "abandoned" } as const;
    expect([
      concludedReviewAttemptOf({ initial: EMPTY, retry: EMPTY }),
      concludedReviewAttemptOf({ initial: running, retry: EMPTY }),
      concludedReviewAttemptOf({ initial: abandoned, retry: EMPTY }),
      concludedReviewAttemptOf({
        initial: INCOMPLETE,
        retry: settled({ attemptId: "A_2", outcome: "incomplete", slot: "incomplete-retry" }),
      }),
    ]).toStrictEqual([undefined, undefined, undefined, undefined]);
  });
});
