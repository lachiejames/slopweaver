/*
 * `queueRowsPartial` (`lib/queueRowsPartial.ts`): whether a record read missed a register a Queue row is built from —
 * the one condition of the three that lets `read_card` fall back to the screen's rows.
 */
import { describe, expect, it } from "vitest";

import { queueRowsPartial } from "../../lib/queueRowsPartial";
import { allReady } from "./ownerPlateFixture";

/** Every register a Queue row is built from. */
const ROW_SOURCES = [
  "hands",
  "board",
  "drafts",
  "posts",
  "reviews",
  "imports",
  "landing",
  "reviewers",
  "standing",
  "spoken",
] as const;

/** Registers a row's membership never rests on: they rank, defer or tag a row, or are no row at all. */
const NON_ROW_SOURCES = ["acts", "currency", "deferrals", "workstreams"] as const;

describe("queueRowsPartial", () => {
  it("is false when every register arrived", () => {
    expect(queueRowsPartial({ readings: allReady() })).toBe(false);
  });

  it("is true when any one register a row is built from did not arrive", () => {
    expect(ROW_SOURCES.length).toBeGreaterThan(0);
    const each = ROW_SOURCES.map((key) => [
      key,
      queueRowsPartial({ readings: { ...allReady(), [key]: { phase: "loading" } } }),
    ]);
    expect(each).toEqual(ROW_SOURCES.map((key) => [key, true]));
  });

  it("is true when the steers a held card was judged against went unread", () => {
    const readings = allReady();
    const steers = { ...readings.steers, unread: { source: "your held steers", why: "did not answer within 15 s" } };
    expect(queueRowsPartial({ readings: { ...readings, steers } })).toBe(true);
  });

  it("is false when only a register no row is built from did not arrive", () => {
    expect(NON_ROW_SOURCES.length).toBeGreaterThan(0);
    const each = NON_ROW_SOURCES.map((key) => [
      key,
      queueRowsPartial({ readings: { ...allReady(), [key]: { phase: "loading" } } }),
    ]);
    expect(each).toEqual(NON_ROW_SOURCES.map((key) => [key, false]));
  });
});
