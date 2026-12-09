import { describe, expect, it } from "vitest";

import { DoorStoreErrors } from "../../../admit/doorStoreErrors.js";
import { err, ok } from "../../../lib/result.js";
import { collectDoorHolds, collectFeedbackDrafts } from "../../../reflect/collectArtifacts.js";
import { fakeReader, window } from "./substrateFixture.js";

describe("collectFeedbackDrafts", () => {
  const draft = ({ created, title, type = "bug" }: { created: string; title: string; type?: string }) =>
    JSON.stringify({ created_at: created, title, type });

  it("collapses every fresh draft into one finding, with the titles as evidence", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({
        files: {
          "/drafts/a.json": draft({ created: "2026-08-27T01:00:00.000Z", title: "first thing" }),
          "/drafts/b.json": draft({ created: "2026-08-27T02:00:00.000Z", title: "second thing" }),
        },
      }),
      window,
    });
    expect(reading.findings).toHaveLength(1);
    expect(reading.findings[0]!.occurrences).toBe(2);
    expect(reading.findings[0]!.evidence).toHaveLength(2);
    // Only what the files show: on disk, never "nothing reads them".
    expect(reading.findings[0]!.summary).toContain(
      "2 SendFeedback drafts were written in this window and are still on disk",
    );
  });

  it("names an older pile separately, because it is a standing finding rather than today's", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({
        files: {
          "/drafts/a.json": draft({ created: "2026-08-01T01:00:00.000Z", title: "an old one" }),
          "/drafts/b.json": draft({ created: "2026-08-27T02:00:00.000Z", title: "a new one" }),
        },
      }),
      window,
    });
    expect(reading.findings.map((one) => one.classKey).toSorted()).toStrictEqual([
      "feedback-drafts-older-than-the-window-and-unread",
      "feedback-drafts-written-and-unread",
    ]);
  });

  it("never calls a draft dated after the window older than it", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({
        files: { "/drafts/a.json": draft({ created: "2026-08-29T00:00:00.000Z", title: "later" }) },
      }),
      window,
    });
    expect(reading.findings).toStrictEqual([]);
  });

  it("says an undated draft's age is unknown rather than calling it older than the window", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({ files: { "/drafts/a.json": draft({ created: "", title: "undated" }) } }),
      window,
    });
    expect(reading.findings).toStrictEqual([]);
    expect(reading.residue).toStrictEqual([
      "feedback draft a.json carries no readable created_at, so whether it predates this window is unknown",
    ]);
  });

  it("says one older draft in the singular", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({ files: { "/drafts/a.json": draft({ created: "2026-08-01T01:00:00.000Z", title: "old" }) } }),
      window,
    });
    expect(reading.findings[0]!.summary).toBe("1 SendFeedback draft older than this window is still on disk");
  });

  it("reports a draft that is not valid JSON rather than skipping it silently", () => {
    const reading = collectFeedbackDrafts({
      draftsDir: "/drafts",
      reader: fakeReader({ files: { "/drafts/a.json": "{half" } }),
      window,
    });
    expect(reading.residue[0]).toContain("not valid JSON");
  });
});
describe("collectDoorHolds", () => {
  it("reads an empty window as no findings and no residue", () => {
    const reading = collectDoorHolds({ friction: ok([]), window });
    expect(reading.findings).toStrictEqual([]);
    expect(reading.residue).toStrictEqual([]);
    expect(reading.rowsRead).toBe(0);
  });

  it("folds a hold into a finding", () => {
    const reading = collectDoorHolds({
      friction: ok([{ action: "verb:slack.send", overridden: [], status: "hold", tsIso: "2026-08-27T01:00:00.000Z" }]),
      window,
    });
    expect(reading.findings.map((one) => one.locus)).toStrictEqual(["door verb:slack.send"]);
    expect(reading.rowsRead).toBe(1);
  });

  it("names an override even when the row otherwise passed", () => {
    const reading = collectDoorHolds({
      friction: ok([
        { action: "verb:github.merge", overridden: ["voice"], status: "pass", tsIso: "2026-08-27T01:00:00.000Z" },
      ]),
      window,
    });
    expect(reading.findings[0]!.evidence[0]).toContain("overridden: voice");
  });

  it("drops a row outside the window and a plain pass the store should not have answered", () => {
    const reading = collectDoorHolds({
      friction: ok([
        { action: "a", overridden: [], status: "hold", tsIso: "2026-08-29T01:00:00.000Z" },
        { action: "b", overridden: [], status: "pass", tsIso: "2026-08-27T02:00:00.000Z" },
      ]),
      window,
    });
    expect(reading.findings).toStrictEqual([]);
  });

  it("names a store that could not be read as residue, never an empty reading", () => {
    const reading = collectDoorHolds({
      friction: err(DoorStoreErrors.storeUnavailable({ doing: "be opened", reason: "fixture: down" })),
      window,
    });
    expect(reading.findings).toStrictEqual([]);
    expect(reading.residue).toHaveLength(1);
    expect(reading.residue[0]).toContain("the door's holds and overrides could not be read");
  });
});
