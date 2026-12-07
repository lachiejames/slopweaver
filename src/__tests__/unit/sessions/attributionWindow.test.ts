/** {@link attributionWindow} — whole UTC days only, today left out, and every flag mistake refused by name. */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { type AttributionError, AttributionErrors } from "../../../sessions/attributionErrors.js";
import { attributionWindow } from "../../../sessions/attributionWindow.js";

const NOW = "2026-12-07T11:30:00.000Z";

describe("attributionWindow", () => {
  it("defaults to the seven whole UTC days before today", () => {
    const window = attributionWindow({ days: undefined, observedAtIso: NOW, since: undefined });
    expect(window.isOk()).toBe(true);
    expect(unwrap(window)).toEqual({
      days: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
      sinceIso: "2026-11-30T00:00:00.000Z",
      untilIso: "2026-12-07T00:00:00.000Z",
    });
  });

  it("reaches back --days whole days", () => {
    const window = unwrap(attributionWindow({ days: 2, observedAtIso: NOW, since: undefined }));
    expect(window).toEqual({
      days: ["2026-12-05", "2026-12-06"],
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-07T00:00:00.000Z",
    });
  });

  it("starts at a --since UTC midnight", () => {
    const window = unwrap(attributionWindow({ days: undefined, observedAtIso: NOW, since: "2026-12-04T00:00:00Z" }));
    expect(window).toEqual({
      days: ["2026-12-04", "2026-12-05", "2026-12-06"],
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-07T00:00:00.000Z",
    });
  });

  it("refuses both flags, a mid-day or unreadable --since, one from today on, and fewer than one day", () => {
    const refusal = ({ days, since }: { days: number | undefined; since: string | undefined }): AttributionError => {
      const window = attributionWindow({ days, observedAtIso: NOW, since });
      expect(window.isErr()).toBe(true);
      return unwrapErr(window);
    };
    expect(refusal({ days: 3, since: "2026-12-04T00:00:00Z" })).toEqual(AttributionErrors.windowFlagsConflict());
    expect(refusal({ days: undefined, since: "2026-12-04T09:00:00Z" })).toEqual(
      AttributionErrors.sinceNotMidnight({ since: "2026-12-04T09:00:00Z" }),
    );
    expect(refusal({ days: undefined, since: "last week" })).toEqual(
      AttributionErrors.sinceUnreadable({ since: "last week" }),
    );
    expect(refusal({ days: undefined, since: "2026-12-07T00:00:00Z" })).toEqual(
      AttributionErrors.sinceNotPast({ since: "2026-12-07T00:00:00Z", untilIso: "2026-12-07T00:00:00.000Z" }),
    );
    expect(refusal({ days: 0, since: undefined }).message).toBe("--days must be a whole number of at least 1, got 0");
  });
});
