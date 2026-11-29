/**
 * The transient-references gate's span geometry: half-open overlap, the one region holding a span, and the first
 * span of each overlapping run.
 */
import { describe, expect, it } from "vitest";
import { firstOfEachOverlap, overlaps, regionHolding } from "../../../devLint/transientReferenceSpans.js";

describe("overlaps", () => {
  it("is true for spans sharing a character and false for spans that only touch", () => {
    expect(overlaps({ a: { end: 5, start: 0 }, b: { end: 8, start: 4 } })).toBe(true);
    expect(overlaps({ a: { end: 5, start: 0 }, b: { end: 8, start: 5 } })).toBe(false);
    expect(overlaps({ a: { end: 8, start: 5 }, b: { end: 5, start: 0 } })).toBe(false);
  });
});

describe("regionHolding", () => {
  const regions = [
    { end: 10, kind: "prose", start: 0 },
    { end: 30, kind: "fixture", start: 20 },
  ];

  it("finds the region wholly holding a span", () => {
    expect(regionHolding({ regions, span: { end: 25, start: 22 } })).toStrictEqual({
      end: 30,
      kind: "fixture",
      start: 20,
    });
    expect(regionHolding({ regions, span: { end: 10, start: 0 } })).toStrictEqual({ end: 10, kind: "prose", start: 0 });
  });

  it("finds none for a span straddling a region's end, between regions, or with no regions at all", () => {
    expect(regionHolding({ regions, span: { end: 12, start: 8 } })).toBeUndefined();
    expect(regionHolding({ regions, span: { end: 15, start: 12 } })).toBeUndefined();
    expect(regionHolding({ regions: [], span: { end: 1, start: 0 } })).toBeUndefined();
  });
});

describe("firstOfEachOverlap", () => {
  it("keeps each span no earlier one overlaps, in the given order", () => {
    const spans = [
      { end: 6, name: "first", start: 2 },
      { end: 4, name: "inside-first", start: 0 },
      { end: 9, name: "after", start: 6 },
      { end: 7, name: "inside-after", start: 6 },
    ];

    expect(firstOfEachOverlap({ spans }).map((span) => span.name)).toStrictEqual(["first", "after"]);
    expect(firstOfEachOverlap({ spans: [] })).toStrictEqual([]);
  });
});
