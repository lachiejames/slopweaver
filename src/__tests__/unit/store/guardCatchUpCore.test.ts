/**
 * The door's guard-phase catch-up decision and its lines: re-apply only for a local store, outside a dry run, when
 * the landed fingerprint equals this code's; otherwise one line naming `slopweaver store push`, and never a refusal.
 */
import { describe, expect, it } from "vitest";

import {
  guardAppliedLine,
  guardCatchUpDecision,
  guardFailedLine,
  guardJournalMovedLine,
  guardOwedLine,
  guardUnreadLine,
  type LandedFingerprintRead,
  stillBehindReason,
} from "../../../store/guardCatchUpCore.js";
import type { VerifyFinding } from "../../../store/lifecycleCore.js";

const CODE = `sha256:${"a".repeat(64)}`;
const OTHER = `sha256:${"b".repeat(64)}`;

/** A landed read that records whether it was asked, so a test can prove a dry run or remote store read no git. */
function landedRead({ read }: { read: LandedFingerprintRead }): {
  landed: () => LandedFingerprintRead;
  asked: () => number;
} {
  let count = 0;
  return {
    asked: () => count,
    landed: () => {
      count += 1;
      return read;
    },
  };
}

const FINDINGS: readonly VerifyFinding[] = [
  { kind: "guard", message: "the guard phase has no receipt" },
  { kind: "trigger", message: 'trigger "trg_x" on "t" is declared and absent' },
];

describe("guardCatchUpDecision", () => {
  it("re-applies a local store's guard phase when the landed fingerprint is this code's", () => {
    const read = landedRead({ read: { baseRef: "origin/main", fingerprint: CODE } });
    expect(
      guardCatchUpDecision({ catchUp: true, expected: CODE, held: false, landed: read.landed, local: true }),
    ).toEqual({ apply: true });
    expect(read.asked()).toBe(1);
  });

  it("declines a dry run, an open stale-store hatch, and a store off this machine, before reading any git", () => {
    const read = landedRead({ read: { baseRef: "origin/main", fingerprint: CODE } });
    expect(
      guardCatchUpDecision({ catchUp: false, expected: CODE, held: false, landed: read.landed, local: true }),
    ).toEqual({ apply: false, why: "this is a dry run, which changes nothing" });
    expect(
      guardCatchUpDecision({ catchUp: true, expected: CODE, held: true, landed: read.landed, local: true }),
    ).toEqual({ apply: false, why: "the stale-store hatch is open, which opens the store unchanged" });
    expect(
      guardCatchUpDecision({ catchUp: true, expected: CODE, held: false, landed: read.landed, local: false }),
    ).toEqual({ apply: false, why: "the store is not on this machine" });
    expect(read.asked()).toBe(0);
  });

  it("declines a guard phase that is not the landed one — a branch's own, or an installed tree behind the ref", () => {
    const read = landedRead({ read: { baseRef: "origin/main", fingerprint: OTHER } });
    expect(
      guardCatchUpDecision({ catchUp: true, expected: CODE, held: false, landed: read.landed, local: true }),
    ).toEqual({
      apply: false,
      why: "this code's guard phase (sha256:aaaaaaaaaaaa…) is not the one on origin/main (sha256:bbbbbbbbbbbb…)",
    });
  });

  it("declines when the landed ref cannot be read, which is the case with no origin/main at all", () => {
    const read = landedRead({ read: { baseRef: "origin/main", unreadable: "fatal: Needed a single revision" } });
    expect(
      guardCatchUpDecision({ catchUp: true, expected: CODE, held: false, landed: read.landed, local: true }),
    ).toEqual({
      apply: false,
      why: "the guard-phase fingerprint on origin/main could not be read (fatal: Needed a single revision), so this code's has not been seen to land",
    });
  });
});

describe("the door's guard lines", () => {
  it("names store push when the phase is owed, with the count and the first finding", () => {
    expect(guardOwedLine({ findings: FINDINGS, why: "the store is not on this machine" })).toBe(
      "store: the guard phase is behind this code (2 finding(s), first: the guard phase has no receipt) and was not re-applied, because the store is not on this machine; run `slopweaver store push`",
    );
  });

  it("says what a re-apply ran, and names store push when one failed or read back behind", () => {
    expect(guardAppliedLine({ findings: FINDINGS, guards: 40 })).toBe(
      "store: re-applied the guard phase (40 statement(s)), which was behind this code with 2 finding(s)",
    );
    expect(guardFailedLine({ reason: stillBehindReason({ findings: FINDINGS.slice(1) }) })).toBe(
      'store: re-applying the guard phase did not bring it current (read back with 1 finding(s), first: trigger "trg_x" on "t" is declared and absent); run `slopweaver store push`',
    );
  });

  it("says a raced re-apply and an unreadable guard phase plainly", () => {
    expect(guardJournalMovedLine({ recorded: 49 })).toBe(
      "store: the guard phase was not re-applied, because the store recorded a migration while this verb waited (49 now recorded); the next verb reads it again",
    );
    expect(guardUnreadLine({ reason: "could not read the guard phase: boom" })).toBe(
      "store: could not read the guard phase: boom, so whether the guard phase is behind this code is unknown; `slopweaver store verify` reads it",
    );
  });
});
