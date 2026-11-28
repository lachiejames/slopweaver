/*
 * Speech heard after a call began but before its open line went in: the sink refuses it then, so the open line is
 * what lets it through — the stretch still open, and every stretch that closed meanwhile, each keeping the instant it
 * was first heard. Driven through the shared plain fake post.
 */

import { describe, expect, it } from "vitest";

import { CALL, harness, OLD_CALL, OPEN, settle, shape } from "./transcriptSinkHarness";

const HEARD = "2026-09-25T02:30:01.000Z";
const CLOSED = "2026-09-25T02:30:02.000Z";
const OPENED = "2026-09-25T02:30:03.000Z";

describe("TranscriptSink speech heard before the open line", () => {
  it("writes the stretch on the first snapshot after the open line, and counts it unwritten until then", async () => {
    const { posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello from acme", who: "owner" } });
    sink.open({ call: CALL, line: OPEN });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    const heldInMemory = sink.unwritten();
    sink.snapshot();
    expect(posts.map((posted) => shape({ wire: posted.wire }))).toEqual([["open"], ["hello from acme:false"]]);
    expect(heldInMemory).toBe(true);
  });

  it("posts the stretch's latest words behind the open line, saying it began when first heard", async () => {
    let now = HEARD;
    const { posts, sink } = harness({ nowIso: () => now });
    sink.begin({ call: CALL });
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello", who: "owner" } });
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello from acme", who: "owner" } });
    now = OPENED;
    sink.open({ call: CALL, line: { ...OPEN, atIso: OPENED } });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    expect(posts.length).toBe(2);
    expect(posts[1].wire.lines).toEqual([
      {
        atIso: "2026-09-25T02:30:03.001Z",
        beganIso: HEARD,
        final: false,
        id: "s-1",
        kind: "segment",
        text: "hello from acme",
        who: "owner",
        writeId: "w-2",
      },
    ]);
  });

  it("writes a stretch that closed before the open line, which no later snapshot would carry", async () => {
    let now = HEARD;
    const { posts, sink } = harness({ nowIso: () => now });
    sink.begin({ call: CALL });
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello", who: "owner" } });
    now = CLOSED;
    sink.spoke({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello from acme", who: "owner" } });
    const keptInMemory = sink.unwritten();
    now = OPENED;
    sink.open({ call: CALL, line: { ...OPEN, atIso: OPENED } });
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    sink.snapshot();
    expect(posts.map((posted) => shape({ wire: posted.wire }))).toEqual([["open"], ["hello from acme:true"]]);
    expect(posts[1].wire.lines.map((line) => [line.atIso, line.kind === "segment" && line.beganIso])).toEqual([
      ["2026-09-25T02:30:03.001Z", HEARD],
    ]);
    expect(keptInMemory).toBe(true);
  });

  it("keeps no late final of an earlier call for the new call's open line", async () => {
    const { posts, sink } = harness();
    sink.begin({ call: OLD_CALL });
    sink.open({ call: OLD_CALL, line: OPEN });
    sink.end({ leaving: false, why: "rolled over in a pause" });
    sink.begin({ call: CALL });
    sink.spoke({ call: OLD_CALL, open: undefined, speech: { id: "s-1", text: "hello from acme", who: "voice" } });
    const lateCounted = sink.unwritten();
    posts[0].answer({ status: 200, why: undefined });
    await settle();
    posts[1].answer({ status: 200, why: undefined });
    await settle();
    sink.open({ call: CALL, line: OPEN });
    posts[2].answer({ status: 200, why: undefined });
    await settle();
    expect(posts.map((posted) => shape({ wire: posted.wire }))).toEqual([["open"], ["closed"], ["open"]]);
    expect([lateCounted, sink.unwritten()]).toEqual([false, false]);
  });

  it("drops what a call heard when it ends before its open line, and counts nothing unwritten after", () => {
    const { posts, sink } = harness();
    sink.begin({ call: CALL });
    sink.speaking({ call: CALL, open: undefined, speech: { id: "s-1", text: "hello from acme", who: "owner" } });
    sink.spoke({ call: CALL, open: undefined, speech: { id: "s-2", text: "are you there", who: "owner" } });
    const heard = sink.unwritten();
    sink.end({ leaving: false, why: "the mint failed" });
    expect([heard, sink.unwritten(), posts.length]).toEqual([true, false, 0]);
  });
});
