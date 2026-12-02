/*
 * Who records a Fleet reading, said where the reading is drawn: a reading the page takes itself names the page and
 * the tick, one only the tick records says so, and an old supervisor-only reading carries its taker.
 */
import { describe, expect, it } from "vitest";

import {
  isReadingOld,
  notRecordedSentence,
  openingRecorderOf,
  pairedOpeningRecorderOf,
  recorderClause,
  supervisorProvenanceOf,
  supervisorReadingWords,
  wakeProvenanceOf,
} from "../../lib/readingRecorder";

const NOW = Date.parse("2026-11-20T08:00:00.000Z");

describe("isReadingOld", () => {
  it("calls a reading old at exactly ten minutes, and young a millisecond before", () => {
    expect([
      isReadingOld({ nowMs: NOW, observedAtIso: "2026-11-20T07:50:00.000Z" }),
      isReadingOld({ nowMs: NOW, observedAtIso: "2026-11-20T07:50:00.001Z" }),
    ]).toEqual([true, false]);
  });

  it("calls an instant that will not parse old, since the page cannot vouch for it", () => {
    expect(isReadingOld({ nowMs: NOW, observedAtIso: "yesterday" })).toBe(true);
  });
});

describe("notRecordedSentence", () => {
  it("names the page and the tick for a reading the page takes, and the tick alone otherwise", () => {
    expect([
      notRecordedSentence({ recorder: "fleet-opening", subject: "The board reconcile" }),
      notRecordedSentence({ recorder: "supervisor-tick", subject: "The machine capacity" }),
    ]).toEqual([
      "The board reconcile is not recorded yet. Opening this page records it, as the supervisor tick does.",
      "The machine capacity is not recorded yet. Only the supervisor tick records it.",
    ]);
  });

  it("names the seats first for the board the Now view takes only after recording them", () => {
    expect(notRecordedSentence({ recorder: "fleet-opening-after-seats", subject: "The board reconcile" })).toBe(
      "The board reconcile is not recorded yet. Opening this page records it once the page has recorded the seats, as the supervisor tick does.",
    );
  });

  it("keeps the clause lower case for a line that continues a sentence", () => {
    expect(recorderClause({ recorder: "supervisor-tick" })).toBe("only the supervisor tick records it");
  });
});

describe("openingRecorderOf", () => {
  it("names the page's own opening off a fixture page, and the tick alone on one, which takes nothing", () => {
    expect([openingRecorderOf({ fixture: undefined }), openingRecorderOf({ fixture: "2026-09-20" })]).toEqual([
      "fleet-opening",
      "supervisor-tick",
    ]);
  });
});

describe("pairedOpeningRecorderOf", () => {
  it("names the opening after the seats off a fixture page, and the tick alone on one, which takes nothing", () => {
    expect([
      pairedOpeningRecorderOf({ fixture: undefined }),
      pairedOpeningRecorderOf({ fixture: "2026-09-20" }),
    ]).toEqual(["fleet-opening-after-seats", "supervisor-tick"]);
  });
});

describe("supervisorReadingWords", () => {
  it("names who took the reading and that only the tick records it", () => {
    expect(supervisorReadingWords({ by: "tick-12" })).toBe("· by tick-12 · recorded only by the supervisor tick");
  });
});

describe("supervisorProvenanceOf", () => {
  const reading = { by: "tick-12", observedAtIso: "2026-11-20T07:00:00.000Z", readingId: "c-1" };

  it("carries only who took the reading and when", () => {
    expect(supervisorProvenanceOf({ fixture: undefined, reading })).toEqual({
      by: "tick-12",
      observedAtIso: "2026-11-20T07:00:00.000Z",
    });
  });

  it("draws nothing on a fixture page or with no reading in hand", () => {
    expect([
      supervisorProvenanceOf({ fixture: "capture-1", reading }),
      supervisorProvenanceOf({ fixture: undefined, reading: undefined }),
    ]).toEqual([undefined, undefined]);
  });
});

describe("wakeProvenanceOf", () => {
  it("ages the wake by its own report's instant and names the envelope's taker", () => {
    const reading = {
      by: "tick-12",
      observedAtIso: "2026-11-20T07:59:00.000Z",
      value: { observedAtIso: "2026-11-20T07:58:00.000Z" },
    };
    expect([wakeProvenanceOf({ reading }), wakeProvenanceOf({ reading: undefined })]).toEqual([
      { by: "tick-12", observedAtIso: "2026-11-20T07:58:00.000Z" },
      undefined,
    ]);
  });
});
