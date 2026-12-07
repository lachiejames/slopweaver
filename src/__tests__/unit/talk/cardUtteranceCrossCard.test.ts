/**
 * `transcriptCardUtterances` over a relay that heard the owner's words over two cards.
 *
 * MEASURED: the owner typed "yes to all three as leaned" over one ask, the voice's relay of it timed out twice, the
 * Queue moved on, and the owner typed "yeah had some heavy load for a minute there" over the next ask. The third
 * attempt heard both, named the open ask and judged it answered; its post failed, and the transcript landed the
 * passing remark as the owner's ruling on an ask whose three options they had not picked between.
 */
import { describe, expect, it } from "vitest";

import type { CallEntry } from "../../../talk/callRecord.js";
import { closedCardUtterances, transcriptCardUtterances } from "../../../talk/cardUtterance.js";
import { relayCarriesOtherCard, relayMarks } from "../../../talk/cardUtteranceRelay.js";
import { CLOSED, said } from "./cardUtteranceFixture.js";

const CALL = "a0000041-0000-4000-8000-000000000044";
const TURN = "a0000071-0000-4000-8000-000000000077";
const EARLIER_TURN = "a0000077-0000-4000-8000-000000000084";
const SETTINGS = "ask:github-settings-for-the-public-repo";
const CAPACITY = "ask:fill-capacity-or-run-lean";
const YES = "yes to all three as leaned";
const REMARK = "yeah had some heavy load for a minute there";

/** One relay line the voice judged an answer to `about`. */
const judged = ({
  about,
  at,
  heard,
  turnId = TURN,
}: {
  about: string;
  at: string;
  heard: string;
  turnId?: string;
}): CallEntry => ({
  about,
  answersCard: true,
  atIso: `2026-09-25T15:${at}.000Z`,
  detail: "",
  heard,
  kind: "relay",
  outcome: "unknown",
  say: heard,
  turnId,
});

describe("relayMarks and relayCarriesOtherCard", () => {
  const entries = [
    judged({ about: SETTINGS, at: "40:05", heard: "yes", turnId: EARLIER_TURN }),
    judged({ about: CAPACITY, at: "49:02", heard: `${YES} ${REMARK}` }),
    // A later line of the same turn never moves where the turn began.
    judged({ about: CAPACITY, at: "49:30", heard: `${YES} ${REMARK}` }),
  ];

  it("places each turn at its first line and opens its window at the turn before it", () => {
    expect(relayMarks({ entries }).map((mark) => [mark.turnId, mark.afterMs, mark.atMs])).toEqual([
      [EARLIER_TURN, undefined, Date.parse("2026-09-25T15:40:05.000Z")],
      [TURN, Date.parse("2026-09-25T15:40:05.000Z"), Date.parse("2026-09-25T15:49:02.000Z")],
    ]);
  });

  it("says a relay heard another card only for words begun inside its window that it heard", () => {
    const relay = relayMarks({ entries })[1]!;
    const at = ({ mmss }: { mmss: string }): number => Date.parse(`2026-09-25T15:${mmss}.000Z`);
    const carries = ({ cardKey, startMs, words }: { cardKey: string; startMs: number; words: string }): boolean =>
      relayCarriesOtherCard({ cardKey: CAPACITY, groups: [{ cardKey, startMs, words }], relay });
    expect([
      carries({ cardKey: SETTINGS, startMs: at({ mmss: "47:19" }), words: YES }),
      carries({ cardKey: CAPACITY, startMs: at({ mmss: "47:19" }), words: YES }),
      carries({ cardKey: SETTINGS, startMs: at({ mmss: "40:00" }), words: YES }),
      carries({ cardKey: SETTINGS, startMs: at({ mmss: "49:10" }), words: YES }),
      carries({ cardKey: SETTINGS, startMs: at({ mmss: "47:19" }), words: "ship it" }),
    ]).toEqual([true, false, false, false, false]);
  });
});

describe("transcriptCardUtterances over a relay that heard two cards", () => {
  it("lands neither utterance when one relay heard an answer over one card and a remark over the next", () => {
    const entries = [
      said({ at: "47:19", id: "s-1", open: SETTINGS, text: YES }),
      said({ at: "48:29", id: "v-1", open: CAPACITY, text: "Your decision is yes.", who: "voice" }),
      said({ at: "48:56", id: "s-2", open: CAPACITY, text: REMARK }),
      judged({ about: CAPACITY, at: "49:02", heard: `${YES} ${REMARK}` }),
      CLOSED,
    ];
    expect(closedCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.answered])).toEqual([
      [SETTINGS, undefined],
      [CAPACITY, undefined],
    ]);
    expect(transcriptCardUtterances({ callId: CALL, entries })).toEqual([]);
  });

  // r1's counterexample: the call is not closed, so the remark over the next card is no finished utterance yet.
  it("lands nothing when the other card's words are the call's last stretch, not yet finished by a close", () => {
    const entries = [
      said({ at: "48:40", id: "s-1", open: SETTINGS, text: "approve the settings" }),
      said({ at: "48:45", id: "v-1", open: SETTINGS, text: "Shall I apply them?", who: "voice" }),
      said({ at: "48:50", id: "s-2", open: CAPACITY, text: REMARK }),
      judged({ about: SETTINGS, at: "49:00", heard: `approve the settings ${REMARK}` }),
    ];
    expect(closedCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.answered])).toEqual([
      [SETTINGS, undefined],
    ]);
    expect(transcriptCardUtterances({ callId: CALL, entries })).toEqual([]);
  });

  // r2's counterexample: the relay heard the other card's stretch before it grew to its final words.
  it("lands nothing when the other card's stretch grew past what the relay heard of it", () => {
    const entries = [
      said({ at: "48:40", id: "s-1", open: SETTINGS, text: "approve the settings" }),
      said({ at: "48:50", final: false, id: "s-2", open: CAPACITY, text: "yeah had some" }),
      judged({ about: SETTINGS, at: "49:00", heard: "approve the settings yeah had some" }),
      said({ at: "49:05", id: "s-2", open: CAPACITY, text: REMARK }),
      CLOSED,
    ];
    expect(closedCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.answered])).toEqual([
      [SETTINGS, undefined],
      [CAPACITY, undefined],
    ]);
    expect(transcriptCardUtterances({ callId: CALL, entries })).toEqual([]);
  });

  it("still lands the answer when the relay heard only that card's words", () => {
    const entries = [
      said({ at: "48:56", id: "s-2", open: CAPACITY, text: "go with option A" }),
      judged({ about: CAPACITY, at: "49:02", heard: "go with option A" }),
      CLOSED,
    ];
    expect(transcriptCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.words])).toEqual([
      [CAPACITY, "go with option A"],
    ]);
  });

  it("still lands both utterances over one card that one relay heard together", () => {
    const entries = [
      said({ at: "48:50", id: "s-1", open: CAPACITY, text: "go with option A" }),
      said({ at: "48:52", id: "v-1", open: CAPACITY, text: "Option A?", who: "voice" }),
      said({ at: "48:56", id: "s-2", open: CAPACITY, text: "yes and keep the rest" }),
      judged({ about: CAPACITY, at: "49:02", heard: "go with option A yes and keep the rest" }),
      CLOSED,
    ];
    expect(transcriptCardUtterances({ callId: CALL, entries }).map((u) => u.words)).toEqual([
      "go with option A",
      "yes and keep the rest",
    ]);
  });

  it("does not let words said over no card compete with the card's answer", () => {
    const entries = [
      said({ at: "48:40", id: "s-0", open: undefined, text: "next card please" }),
      said({ at: "48:56", id: "s-2", open: CAPACITY, text: "go with option A" }),
      judged({ about: CAPACITY, at: "49:02", heard: "next card please go with option A" }),
      CLOSED,
    ];
    expect(transcriptCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.words])).toEqual([
      [CAPACITY, "go with option A"],
    ]);
  });

  it("reads only the relay's own window, so the same words said over another card before an earlier relay do not compete", () => {
    const entries = [
      said({ at: "40:00", id: "s-0", open: SETTINGS, text: "yes" }),
      judged({ about: SETTINGS, at: "40:05", heard: "yes", turnId: EARLIER_TURN }),
      said({ at: "48:56", id: "s-2", open: CAPACITY, text: "yes" }),
      judged({ about: CAPACITY, at: "49:02", heard: "yes" }),
      CLOSED,
    ];
    expect(transcriptCardUtterances({ callId: CALL, entries }).map((u) => [u.cardKey, u.anchor])).toEqual([
      [SETTINGS, `call:${CALL}#s-0`],
      [CAPACITY, `call:${CALL}#s-2`],
    ]);
  });
});
