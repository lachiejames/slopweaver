/*
 * A stretch of speech longer than a line can carry (`TRANSCRIPT_TEXT_MAX`, the verb's own bound): its line holds the
 * first 16,000 characters, so the words past them are in no file. The sink says that once per stretch of a call
 * (`onCut`), and words past the bound neither queue a copy of the same line nor read as unwritten. Driven through the
 * shared plain fake post.
 */

import { describe, expect, it } from "vitest";

import { type TalkTranscriptWire, TRANSCRIPT_TEXT_MAX } from "../../lib/talkTranscript";
import { cutDetail } from "../../lib/transcriptLoss";
import { CALL, harness, OLD_CALL, OPEN, settle } from "./transcriptSinkHarness";

/** A stretch one sentence past the bound. */
const OVER = `${"a".repeat(TRANSCRIPT_TEXT_MAX)} the words past the cap`;

/**
 * Each line of a post, a segment as its id, its text's length, its finality and whether it ends in the tail past the bound.
 *
 * @returns one entry per line, the kind for any line but a segment
 */
const lines = ({ wire }: { wire: TalkTranscriptWire }): string[] =>
  wire.lines.map((line) =>
    line.kind === "segment"
      ? `${line.id}:${String(line.text.length)}:${String(line.final)}:${String(line.text.endsWith("cap"))}`
      : line.kind,
  );

describe("a stretch over the text cap", () => {
  it("is said cut once its line is queued, the line carrying the first 16,000 characters, and holds nothing after", async () => {
    const { cuts, posts, refused, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    const saidBeforePosted = [...cuts];
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    expect(lines({ wire: posts[1].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:false:false`]);
    expect(saidBeforePosted).toEqual([`${CALL}:s-1`]);
    expect([cuts, refused.length, sink.unwritten()]).toEqual([[`${CALL}:s-1`], 0, false]);
  });

  it("queues no copy of the same line as the stretch grows past the bound, and says it cut no second time", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: `${OVER} and more`, who: "owner" } });
    const grown = sink.unwritten();
    sink.snapshot();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: `${OVER} and more again`, who: "owner" } });
    sink.snapshot();
    expect([posts.length, cuts, grown, sink.unwritten()]).toEqual([2, [`${CALL}:s-1`], false, false]);
  });

  // The line queued at the bound carried every word then; growing past it queues that line once more, so it is said.
  it("says a stretch queued whole at the bound cut once it grows past it, and queues no third copy", async () => {
    const { cuts, posts, sink } = harness();
    const atBound = "a".repeat(TRANSCRIPT_TEXT_MAX);
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: atBound, who: "owner" } });
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    const atBoundCuts = [...cuts];
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: `${atBound}b`, who: "owner" } });
    const grown = sink.unwritten();
    sink.snapshot();
    posts[2].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: `${atBound}bb`, who: "owner" } });
    sink.snapshot();
    expect(lines({ wire: posts[2].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:false:false`]);
    expect([atBoundCuts, grown, cuts, posts.length, sink.unwritten()]).toEqual([[], true, [`${CALL}:s-1`], 3, false]);
  });

  it("still queues the stretch's final when the grouper closes it, and says the cut only once", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    sink.spoke({ call: CALL, open: undefined, speech: { id: "s-1", text: `${OVER} at last`, who: "owner" } });
    expect(lines({ wire: posts[2].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:true:false`]);
    expect(cuts).toEqual([`${CALL}:s-1`]);
  });

  // A final kept before the open line is not queued yet, so nothing is said until the open line lets it through.
  it("says a final heard before the open line cut only once the open line lets it through", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.spoke({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    const beforeOpen = [...cuts];
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    expect(lines({ wire: posts[1].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:true:false`]);
    expect([beforeOpen, cuts]).toEqual([[], [`${CALL}:s-1`]]);
  });

  it("says no second cut for the last partial the call's end writes", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    sink.end({ leaving: false, why: undefined });
    expect(lines({ wire: posts[2].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:false:false`, "closed"]);
    expect(cuts).toEqual([`${CALL}:s-1`]);
  });

  it("says a stretch of the voice's own cut the same way", () => {
    const { cuts, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    sink.spoke({ call: CALL, open: undefined, speech: { id: "v-1", text: OVER, who: "voice" } });
    expect(cuts).toEqual([`${CALL}:v-1`]);
  });

  // Two losses: the cut says the words past the bound, the refusal says the line carrying the rest.
  it("says the cut and, when the route then refuses the line, that refusal too", async () => {
    const { cuts, posts, refused, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    posts[1].answer({ status: 422, why: "refused" });
    await settle();
    expect(cuts).toEqual([`${CALL}:s-1`]);
    expect(refused.map((loss) => [loss.lines, loss.turns, loss.why])).toEqual([[1, [`${CALL}:s-1`], "refused"]]);
  });

  // The cut splits the pair, so the line ends in U+FFFD; the stretch's next words change nothing the line carries.
  it("says a stretch whose surrogate pair the bound splits cut, and queues no copy as it grows", async () => {
    const { cuts, posts, sink } = harness();
    const split = `${"a".repeat(TRANSCRIPT_TEXT_MAX - 1)}\u{1F600}`;
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: split, who: "owner" } });
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: `${split} more`, who: "owner" } });
    sink.snapshot();
    const [line] = posts[1].wire.lines;
    expect(line).toMatchObject({ kind: "segment", text: `${"a".repeat(TRANSCRIPT_TEXT_MAX - 1)}�` });
    expect([posts.length, cuts]).toEqual([2, [`${CALL}:s-1`]]);
  });

  // The witness that nothing is said is the line itself, queued and carrying every character.
  it("says nothing of a stretch exactly at the bound, which its line carries whole", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    sink.spoke({
      call: CALL,
      open: undefined,
      speech: { id: "s-1", text: "a".repeat(TRANSCRIPT_TEXT_MAX), who: "owner" },
    });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    expect(lines({ wire: posts[1].wire })).toEqual([`s-1:${String(TRANSCRIPT_TEXT_MAX)}:true:false`]);
    expect(cuts).toEqual([]);
  });

  // Segment ids repeat across calls, so a cut said on one call never silences the same id on the next.
  it("says the same segment id cut once on each call", async () => {
    const { cuts, posts, sink } = harness();
    sink.begin({ call: OLD_CALL });
    sink.open({ call: OLD_CALL, line: OPEN });
    sink.spoke({ call: OLD_CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    sink.end({ leaving: false, why: undefined });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.begin({ call: CALL });
    sink.open({ call: CALL, line: OPEN });
    sink.spoke({ call: CALL, open: undefined, speech: { id: "s-1", text: OVER, who: "owner" } });
    expect(cuts).toEqual([`${OLD_CALL}:s-1`, `${CALL}:s-1`]);
  });
});

describe("cutDetail", () => {
  // The line went in, so the tool log never says it was not written: only the words past the bound.
  it("says the words past the bound were not written, never the line", () => {
    expect(cutDetail()).toBe(
      "one stretch of speech ran past 16,000 characters: the words after them were not written to the call file, and this page keeps the stretch as it heard it",
    );
  });
});
