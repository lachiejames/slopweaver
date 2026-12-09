/**
 * `turn freeze`'s two pure readings of a cut: the instant a replay judges the fixture at, and the words its summary
 * line names the cut in. Pure — no record set is staged and nothing is written.
 */
import { describe, expect, it } from "vitest";

import { cutDescription, replayClock } from "../../../../../cli/commands/turn/freezeWrite.js";

describe("replayClock", () => {
  it("takes --not-after over the last kept line's own instant, because it is the stated moment the defect fired", () => {
    expect(
      replayClock({ lastKept: '{"tsIso":"2026-08-24T03:24:33.307Z"}', notAfter: "2026-08-24T03:30:00.000Z" }),
    ).toBe("2026-08-24T03:30:00.000Z");
  });

  it("falls to the last kept line's own tsIso when no --not-after was given", () => {
    expect(
      replayClock({ lastKept: '{"kind":"captured","tsIso":"2026-08-24T03:24:33.307Z"}', notAfter: undefined }),
    ).toBe("2026-08-24T03:24:33.307Z");
  });
});

describe("cutDescription", () => {
  it("says there was no cut when neither flag was given", () => {
    expect(cutDescription({ notAfter: undefined, through: undefined })).toBe("(no cut)");
  });

  it("names the --through kind before the --not-after instant when both were given", () => {
    expect(cutDescription({ notAfter: "2026-08-24T03:30:00.000Z", through: "dispatched" })).toBe(
      "dispatched and 2026-08-24T03:30:00.000Z",
    );
  });
});
