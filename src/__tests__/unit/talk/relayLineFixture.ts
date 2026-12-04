/**
 * The relay turn `relayTurnLine.test.ts`'s cases start from — the owner's words, the voice turn they answered, no
 * picture — and the frame a relay keeps beside it. Held apart from that file so `supervisorDelivery.test.ts` and any
 * later test of the line import the same turn.
 */
import type { RelayLineInput } from "../../../talk/relayTurnLine.js";

/** The voice turn the TURN fixture's words answered. */
export const VOICE_TURN = "talk-call:a0000026-0000-4000-8000-000000000029#turn_A";

/** What a spoken line says the owner's words answered, with the TURN fixture's answer. */
export const SPOKEN = ` — answering the voice's "Option A or B?" (${VOICE_TURN}); triage verdict: none`;

/** A spoken relay of the owner's steer, answering a voice turn, with no screen shared. */
export const TURN: RelayLineInput = {
  answer: {
    triage: { kind: "none" },
    voice: {
      kind: "found",
      turn: { beganIso: "2026-09-23T13:09:50.000Z", pointer: VOICE_TURN, text: "Option A or B?" },
    },
  },
  callContext: { kind: "none" },
  heard: "okay cool, lets go with B",
  picture: { kind: "none", reason: "screen-not-shared" },
  readsAfter: [],
  slug: "talk-a00000260000",
  words: "The owner picked option B.",
  typed: false,
  wordsAlone: false,
};

/** A frame kept beside its turn, as the verb names it. */
export const SHOT = {
  bytes: 4096,
  kind: "attached",
  path: "/Users/owner/.slopweaver/talk/turns/a0000026-0000-4000-8000-000000000029.webp",
  sha256: "c".repeat(64),
} as const;

/** The voice's question a bare yes answered. */
const QUESTION =
  " Needs more info. Next: a proposed post makes a claim about one account’s access in two systems, " +
  "no links or screenshots, and it guesses at a cause because a setting is on. Needs more info here too?";

/** Where that question sits in its call. */
export const POINTER = "talk-call:a0000044-0000-4000-8000-000000000047#turn_000000000000000000022";

/** The owner's bare yes to {@link QUESTION}, under a stored needs-more-info verdict. */
export const YES: RelayLineInput = {
  ...TURN,
  answer: {
    triage: { kind: "stored", ruling: { feedback: "no-receipts", label: undefined, verdict: "needs-more-info" } },
    voice: { kind: "found", turn: { beganIso: "2026-10-13T23:38:26.835Z", pointer: POINTER, text: QUESTION } },
  },
  heard: "Yes, of course",
  slug: "talk-a00000250000",
};

/** {@link YES} with the longest lead, picture path and read list beside it, leaving the owner's words least room. */
export const CROWDED: RelayLineInput = {
  ...YES,
  lead: "L".repeat(239),
  picture: { ...SHOT, path: `/${"p".repeat(294)}.png` },
  readsAfter: ["r"],
};

/** The longest stored verdict a ruling writes. */
export const LONGEST_RULING = {
  kind: "stored",
  ruling: { feedback: "not-at-a-glance", label: "waiting-on-them", verdict: "needs-more-info" },
} as const;

/** The call a typed steer follows. */
export const CALL_ID = "a0000041-0000-4000-8000-000000000044";

/** A steer the owner typed on the console. */
export const TYPED = { ...TURN, heard: "and bring the deck", typed: true, words: "" };

/** Three stretches of {@link CALL_ID} the chair has not read, and the newest two. */
export const UNREAD = {
  callId: CALL_ID,
  kind: "unread",
  newest: ["meet at the cafe", "at 3pm"],
  stretches: 3,
} as const;
