/*
 * `read_card` reads the card the owner has open off the Queue on screen when the fresh record read missed a register
 * its rows are built from — and says so, every time — while `open_card` never acts on a row only the screen holds.
 * Synthetic cards only: the orb hand step and the bare one from `./openCardFixture.ts`.
 */
import { describe, expect, it } from "vitest";

import { TOOL_OUTPUT_MAX, toolOutputOf } from "../../components/live/talkSession";
import { openQueueKeyOf, READ_FROM_SCREEN } from "../../components/voice/drawnCard";
import { runOpenCard, runReadCard } from "../../components/voice/openCardRun";
import { NOT_CARRIED, withCardsUnread, withRecordUnread } from "../../lib/voiceRecordQueue";
import { BARE, handRows, ROWS, recording } from "./openCardFixture";

const ORB = "hand:react-to-the-orb-mockup";
const BARE_KEY = "hand:a-bare-step";
const BARE_OPEN = `/queue?open=${encodeURIComponent(BARE_KEY)}&context=slopweaver`;
const BOARD_TIMED_OUT = { source: "the board", why: "slopweaver handover list --json did not answer within 15 s" };
const ORB_OPEN = `/queue?open=${encodeURIComponent(ORB)}&context=slopweaver`;
const NOT_LOADED = `${ORB} is not among what has loaded; still unread: the board (${BOARD_TIMED_OUT.why})`;

/**
 * The seams of a call whose record read held no rows, every one of the three conditions holding unless overridden.
 *
 * @param recordRowsPartial whether the record read missed a register a Queue row is built from
 * @param fromPath the console's address
 * @param screenRows the Queue rows the screen drew
 * @returns the recording seams
 */
function emptyRecord({
  recordRowsPartial = true,
  fromPath = ORB_OPEN,
  screenRows = ROWS,
}: {
  recordRowsPartial?: boolean;
  fromPath?: string;
  screenRows?: typeof ROWS;
} = {}): ReturnType<typeof recording> {
  return recording({
    fromPath,
    moved: { kind: "opened" },
    on: true,
    recordRowsPartial,
    rows: [],
    screenRows,
    unread: [BOARD_TIMED_OUT],
  });
}

describe("read_card on the card the owner has open, when the record read missed its rows", () => {
  it("reads the card whole off the screen, says it did, and moves nothing", async () => {
    const { seams, moves, presents, reads } = emptyRecord();
    const ran = await runReadCard({ args: { key: ORB }, seams });
    const answer = ran.answer as { card: { key: string }; readFrom: string; briefings: unknown };
    expect([ran.refused, ran.readText, answer.card.key, answer.readFrom]).toEqual([false, true, ORB, READ_FROM_SCREEN]);
    expect(Object.keys(answer)).toEqual(["card", "readFrom", "links", "briefings"]);
    expect(reads).toEqual(["orb-mockup", "orb-notes"]);
    expect([moves, presents]).toEqual([[], []]);
    expect(ran.walk).toEqual({ cardKey: ORB, opened: false });
  });

  it("refuses when the record read missed no register a Queue row is built from", async () => {
    const { seams } = emptyRecord({ recordRowsPartial: false });
    const ran = await runReadCard({ args: { key: ORB }, seams });
    expect([ran.refused, ran.answer]).toEqual([true, { refused: NOT_LOADED }]);
  });

  it("refuses when the console's address has no card open on the Queue", async () => {
    for (const fromPath of ["/queue?context=slopweaver", `/alignment?open=${encodeURIComponent(ORB)}`]) {
      const { seams } = emptyRecord({ fromPath });
      const ran = await runReadCard({ args: { key: ORB }, seams });
      expect([fromPath, ran.refused, ran.answer]).toEqual([fromPath, true, { refused: NOT_LOADED }]);
    }
  });

  it("refuses a screen card the owner does not have open, so the screen's whole Queue is never read this way", async () => {
    const { seams } = emptyRecord({ fromPath: "/queue?open=hand%3Aa-bare-step&context=slopweaver" });
    const ran = await runReadCard({ args: { key: ORB }, seams });
    expect([ran.refused, ran.answer]).toEqual([true, { refused: NOT_LOADED }]);
  });

  it("refuses when the screen does not draw the open card either", async () => {
    const { seams } = emptyRecord({ screenRows: ROWS.filter((row) => row.key !== ORB) });
    const ran = await runReadCard({ args: { key: ORB }, seams });
    expect([ran.refused, ran.answer]).toEqual([true, { refused: NOT_LOADED }]);
  });

  it("answers from the record with no readFrom whenever the record holds the card, partial or not", async () => {
    const { seams } = recording({
      fromPath: ORB_OPEN,
      moved: { kind: "opened" },
      on: true,
      recordRowsPartial: true,
      rows: ROWS,
      screenRows: ROWS,
      unread: [BOARD_TIMED_OUT],
    });
    const ran = await runReadCard({ args: { key: ORB }, seams });
    expect([ran.refused, Object.keys(ran.answer as object)]).toEqual([false, ["card", "links", "briefings"]]);
  });

  it("carries the sources the record missed beside the screen's card, inside the tool cap", async () => {
    const { seams } = emptyRecord();
    const ran = await runReadCard({ args: { key: ORB }, seams });
    const long = [{ source: "the board", why: "e".repeat(30 * 1024) }];
    const told = withCardsUnread({ capBytes: TOOL_OUTPUT_MAX, ran, unreadSeen: () => long });
    const answer = told.answer as { readFrom: string; unread: readonly { source: string }[] };
    expect([answer.readFrom, answer.unread.map((one) => one.source)]).toEqual([READ_FROM_SCREEN, ["the board"]]);
    expect(toolOutputOf({ answer: told.answer, tool: "read_card" })).toBe(JSON.stringify(told.answer));
  });

  it("still says it read off the screen when a card too near the cap is not carried", async () => {
    const huge = handRows({ steps: [{ ...BARE, what: "w".repeat(40 * 1024) }] });
    const { seams } = emptyRecord({ fromPath: BARE_OPEN, screenRows: huge });
    const ran = await runReadCard({ args: { key: BARE_KEY }, seams });
    const told = withCardsUnread({ capBytes: TOOL_OUTPUT_MAX, ran, unreadSeen: () => [BOARD_TIMED_OUT] });
    const answer = told.answer as { readFrom: string };
    expect([ran.refused, answer.readFrom]).toEqual([false, READ_FROM_SCREEN]);
    expect(Object.keys(answer)).toEqual(["notCarried", "readFrom", "unread"]);
    expect(toolOutputOf({ answer: told.answer, tool: "read_card" })).toBe(JSON.stringify(told.answer));
  });
});

describe("withRecordUnread on an answer too near the cap to carry", () => {
  const card = { key: BARE_KEY, what: "w".repeat(4 * 1024) };

  it("keeps readFrom beside the sources it names", () => {
    const answer = withRecordUnread({
      answer: { card, readFrom: READ_FROM_SCREEN },
      capBytes: 1024,
      unread: [BOARD_TIMED_OUT],
    });
    expect(answer).toEqual({ notCarried: NOT_CARRIED, readFrom: READ_FROM_SCREEN, unread: [BOARD_TIMED_OUT] });
  });

  it("adds no readFrom to an answer that carried none", () => {
    const answer = withRecordUnread({ answer: { card }, capBytes: 1024, unread: [BOARD_TIMED_OUT] });
    expect(answer).toEqual({ notCarried: NOT_CARRIED, unread: [BOARD_TIMED_OUT] });
  });
});

describe("open_card never acts on a row only the screen holds", () => {
  it("refuses the open card the record missed, and moves and opens nothing", async () => {
    const { seams, moves, presents, reads } = emptyRecord();
    const ran = await runOpenCard({ args: { key: ORB }, seams });
    expect([ran.refused, ran.answer]).toEqual([true, { refused: NOT_LOADED }]);
    expect([moves, presents, reads]).toEqual([[], [], []]);
  });
});

describe("openQueueKeyOf", () => {
  it("names the one card the Queue's address has open, and none off the Queue or with two", () => {
    expect(openQueueKeyOf({ fromPath: ORB_OPEN })).toBe(ORB);
    expect(openQueueKeyOf({ fromPath: "/queue" })).toBe(undefined);
    expect(openQueueKeyOf({ fromPath: "/queue?open=hand%3Aa&open=hand%3Ab" })).toBe(undefined);
    expect(openQueueKeyOf({ fromPath: "/pull-requests?open=hand%3Aa" })).toBe(undefined);
    expect(openQueueKeyOf({ fromPath: "/queue?open=" })).toBe(undefined);
  });
});
