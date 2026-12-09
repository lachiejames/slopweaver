/**
 * Which skipped register lines a retirement still holds over: a retirement holds only while both lines it names still
 * hash as it recorded, and every other skipped line stays reported.
 */
import { describe, expect, it } from "vitest";

import { HandStepErrors } from "../../../hand/errors.js";
import { LINE_RETIREMENT_KIND, type LineRetirement } from "../../../hand/lineRetirement.js";
import { RETIREMENT_SIDECAR_FILE, splitRetiredLines } from "../../../hand/lineRetirementSidecar.js";

const RETIRED_SHA = "a".repeat(64);
const SETTLER_SHA = "b".repeat(64);

/** A retirement of line 2, settled by line 3. */
const RETIREMENT: LineRetirement = {
  bySession: null,
  kind: LINE_RETIREMENT_KIND,
  lineNumber: 2,
  lineSha256: RETIRED_SHA,
  reason: "settled by a later line",
  retiredIso: "2026-12-09T00:00:00.000Z",
  settledByLine: 3,
  settledByLineSha256: SETTLER_SHA,
  sourceSha256: "c".repeat(64),
  stepId: "gcloud-signin",
};

const SKIPPED_TWO = HandStepErrors.corruptRow({ lineNumber: 2, why: "it is not JSON" });
const SKIPPED_FIVE = HandStepErrors.corruptRow({ lineNumber: 5, why: "it is not JSON" });

describe("splitRetiredLines", () => {
  it("retires a skipped line whose retirement still matches both lines, and reports every other one", () => {
    const split = splitRetiredLines({
      retirements: [RETIREMENT],
      shaOf: new Map([
        [2, RETIRED_SHA],
        [3, SETTLER_SHA],
      ]),
      skipped: [SKIPPED_TWO, SKIPPED_FIVE],
    });

    expect(split.retired).toEqual([{ lineNumber: 2, reason: "settled by a later line", stepId: "gcloud-signin" }]);
    expect(split.unparsed).toEqual([SKIPPED_FIVE]);
  });

  it("keeps the line reported once its bytes no longer hash as the retirement recorded", () => {
    const split = splitRetiredLines({
      retirements: [RETIREMENT],
      shaOf: new Map([
        [2, "d".repeat(64)],
        [3, SETTLER_SHA],
      ]),
      skipped: [SKIPPED_TWO],
    });

    expect(split.retired).toEqual([]);
    expect(split.unparsed).toEqual([SKIPPED_TWO]);
  });

  it("keeps the line reported once the line that settled its step no longer hashes the same", () => {
    const split = splitRetiredLines({
      retirements: [RETIREMENT],
      shaOf: new Map([
        [2, RETIRED_SHA],
        [3, "e".repeat(64)],
      ]),
      skipped: [SKIPPED_TWO],
    });

    expect(split.retired).toEqual([]);
    expect(split.unparsed).toEqual([SKIPPED_TWO]);
  });

  it("reports every skipped line when there are no retirements", () => {
    const split = splitRetiredLines({ retirements: [], shaOf: new Map(), skipped: [SKIPPED_TWO] });

    expect(split.retired).toEqual([]);
    expect(split.unparsed).toEqual([SKIPPED_TWO]);
  });
});

describe("RETIREMENT_SIDECAR_FILE", () => {
  it("names the old sidecar the one-time import reads", () => {
    expect(RETIREMENT_SIDECAR_FILE).toBe("unreadable-retirements.jsonl");
  });
});
