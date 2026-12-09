/**
 * The `live/slack` sub-tree's classification table: whole, in path order, and spread into the `live` declaration at
 * its place, so splitting it out of `liveClassification.ts` changed no row the home is classified by.
 */
import { describe, expect, it } from "vitest";

import { LIVE_CLASSIFICATION } from "../../../../store/fleet/liveClassification.js";
import { LIVE_SLACK_CLASSIFICATION } from "../../../../store/fleet/liveSlackClassification.js";

describe("LIVE_SLACK_CLASSIFICATION", () => {
  it("carries the live/slack sub-tree whole, its own split row first, and nothing outside it", () => {
    expect(LIVE_SLACK_CLASSIFICATION.length).toBeGreaterThan(0);
    const names = LIVE_SLACK_CLASSIFICATION.map((row) => row.name);

    expect(names[0]).toBe("live/slack");
    expect(LIVE_SLACK_CLASSIFICATION[0]!.directoryClass).toBe("split");
    expect(names.filter((name) => name !== "live/slack" && !name.startsWith("live/slack/"))).toEqual([]);
    expect(names).toEqual(names.toSorted());
  });

  it("is spread into the live declaration as one contiguous run, so the live table stays in path order", () => {
    const start = LIVE_CLASSIFICATION.findIndex((row) => row.name === "live/slack");

    expect(start).toBeGreaterThan(0);
    expect(LIVE_CLASSIFICATION.slice(start, start + LIVE_SLACK_CLASSIFICATION.length)).toEqual(
      LIVE_SLACK_CLASSIFICATION,
    );
    expect(LIVE_CLASSIFICATION.filter((row) => row.name.startsWith("live/slack"))).toHaveLength(
      LIVE_SLACK_CLASSIFICATION.length,
    );
  });
});
