import { describe, expect, it } from "vitest";

import { landedSaying, utteranceOnFile } from "../../../cli/commands/talk/cardLandUtterance.js";

describe("landedSaying", () => {
  it("lands a session's own words under its own instant when the anchor is not a call's", () => {
    expect(landedSaying({ decidedIso: "2026-01-01T00:00:00.000Z", said: undefined, words: "yes please" })).toEqual({
      decidedIso: "2026-01-01T00:00:00.000Z",
      kind: "land",
      words: "yes please",
      wordsCut: undefined,
    });
  });

  it("lands what the call file holds, with its instant and cut flag, when the words are a run of it", () => {
    const said = { decidedIso: "2026-01-02T00:00:00.000Z", words: "yes please do that", wordsCut: true };
    expect(landedSaying({ decidedIso: "2026-01-01T00:00:00.000Z", said, words: "yes please" })).toEqual({
      decidedIso: "2026-01-02T00:00:00.000Z",
      kind: "land",
      words: "yes please do that",
      wordsCut: true,
    });
  });

  it("refuses words the call file does not hold, quoting what they said", () => {
    const said = { decidedIso: "2026-01-02T00:00:00.000Z", words: "yes please", wordsCut: false };
    expect(landedSaying({ decidedIso: "2026-01-01T00:00:00.000Z", said, words: "never mind" })).toEqual({
      kind: "refused",
      why: 'they said "yes please" there, which does not hold "never mind" — pass the words they said',
    });
  });
});

describe("utteranceOnFile", () => {
  it("reads nothing for an anchor that is not a call segment", () => {
    expect(utteranceOnFile({ anchor: "session:abc", home: "/nonexistent-home" })).toEqual({
      kind: "found",
      laterAnchors: [],
      relayTurns: [],
      said: undefined,
    });
  });
});
