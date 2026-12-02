/**
 * The line alignment a moved-unchanged claim is judged by (`src/outbound/github/descriptionReviewAlignment.ts`): the
 * most pairs, and among those the fewest keys left unpaired inside the span.
 */
import { describe, expect, it } from "vitest";

import { alignedPairs } from "../../../../outbound/github/descriptionReviewAlignment.js";

describe("alignedPairs", () => {
  it("pairs two identical lists index for index", () => {
    expect(alignedPairs({ added: ["a", "b", "c"], removed: ["a", "b", "c"] })).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
  });

  it("leaves a rewritten middle line unpaired on both sides, keeping the edges paired", () => {
    expect(alignedPairs({ added: ["a", "x", "c"], removed: ["a", "y", "c"] })).toEqual([
      [0, 0],
      [2, 2],
    ]);
  });

  it("skips wrapper ahead of and after the move for free", () => {
    expect(alignedPairs({ added: ["sig", "a", "b", "end"], removed: ["a", "b"] })).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it("pairs a wrapper line repeating the first moved line with nothing, so the move is not split", () => {
    expect(alignedPairs({ added: ["a", "a", "b"], removed: ["a", "b"] })).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it("returns no pairs when the lists share no key", () => {
    expect(alignedPairs({ added: ["a", "b"], removed: ["c", "d"] })).toEqual([]);
  });

  it("returns no pairs when either list is empty", () => {
    expect([alignedPairs({ added: [], removed: ["a"] }), alignedPairs({ added: ["a"], removed: [] })]).toEqual([
      [],
      [],
    ]);
  });
});
