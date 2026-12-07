/*
 * What a close does to the typed box: a message it leaves unanswered is said under the box before the call's own handler
 * lets the box go idle, and a close that owes nothing says nothing. Plain fakes record each callback; nothing is mocked.
 */
import { describe, expect, it } from "vitest";

import { typedTurnFollower } from "../../components/voice/typedTurnNotice";
import type { PlanCallEvent } from "../../lib/planCallContract";
import { LIFETIME_REASON, TYPED_CEILING_ANSWER_GRACE_REASON } from "../../lib/planCallContract";

/**
 * A follower over fresh cells, recording what reached the box and the call's handler, in order.
 *
 * @param answerOutstanding whether the owner's last message is owed an answer
 * @param current whether the conversation still holds the seat
 * @returns the follower and the record
 */
function follower({ answerOutstanding, current = true }: { answerOutstanding: boolean; current?: boolean }): {
  follow: (event: PlanCallEvent) => void;
  record: string[];
} {
  const record: string[] = [];
  const follow = typedTurnFollower({
    cells: {
      answerOutstanding: { current: answerOutstanding },
      answerSeen: { current: { completed: new Set(), written: new Set() } },
      awaiting: { current: false },
      heardDuring: { current: new Set() },
      owed: { current: undefined },
      turnHeard: { current: false },
      turns: { current: { completed: new Set(), running: new Set() } },
      unsureUntilMs: { current: undefined },
    },
    current: () => current,
    heard: () => undefined,
    onEvent: (event) => {
      record.push(`handled ${event.kind}`);
    },
    setFailure: (failure) => {
      record.push(`failure ${String(failure)}`);
    },
    setPhase: () => undefined,
    show: () => undefined,
    typedLook: { get: () => undefined, set: () => undefined },
  });
  return { follow, record };
}

describe("typedTurnFollower on a close", () => {
  it("says the ceiling left the last message unanswered, before the box goes idle", () => {
    const { follow, record } = follower({ answerOutstanding: true });
    follow({ kind: "closed", reason: LIFETIME_REASON });
    expect(record).toEqual([`failure ${TYPED_CEILING_ANSWER_GRACE_REASON}`, "handled closed"]);
  });

  it("says nothing on a close that owes no answer, or on one this conversation no longer holds the seat for", () => {
    const idle = follower({ answerOutstanding: false });
    idle.follow({ kind: "closed", reason: LIFETIME_REASON });
    const gone = follower({ answerOutstanding: true, current: false });
    gone.follow({ kind: "closed", reason: LIFETIME_REASON });
    expect([idle.record, gone.record]).toEqual([["handled closed"], ["handled closed"]]);
  });
});
