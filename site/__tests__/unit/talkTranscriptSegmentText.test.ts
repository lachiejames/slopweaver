/*
 * A stretch's text as its line carries it (`segmentText`): the one projection the line is built of and the hearing
 * compares, so a stretch past the bound is carried once its line carries all a line can.
 */

import { describe, expect, it } from "vitest";

import { segmentText, TRANSCRIPT_TEXT_MAX } from "../../lib/talkTranscript";

describe("segmentText", () => {
  it.each([
    ["text past the bound, cut at it", `${"y".repeat(TRANSCRIPT_TEXT_MAX)}tail`, "y".repeat(TRANSCRIPT_TEXT_MAX)],
    ["text inside the bound, whole", "is the pool healthy", "is the pool healthy"],
    ["a control character JSON escapes in six bytes, as U+FFFD", "a\u0001b", "a�b"],
    ["a lone surrogate, as U+FFFD", "a\uD801b", "a�b"],
    [
      "a pair the bound splits, cut first and then made U+FFFD",
      `${"a".repeat(TRANSCRIPT_TEXT_MAX - 1)}\u{1F600}`,
      `${"a".repeat(TRANSCRIPT_TEXT_MAX - 1)}�`,
    ],
  ])("carries %s", (_label, text, carried) => {
    expect(segmentText({ text })).toBe(carried);
  });
});
