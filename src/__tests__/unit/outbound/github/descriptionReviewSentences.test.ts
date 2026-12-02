/*
 * The sentences a schema-10 description review audits one by one: each listed under its unit as `<unit id>#<n>`, split
 * by the packet from what a reader sees, so a ledger line per sentence can be demanded and a skipped one is INCOMPLETE.
 */
import { describe, expect, it } from "vitest";

import {
  bodyLineSentences,
  isSentenceUnitId,
  sentenceAuditUnits,
  sentenceParentId,
} from "../../../../outbound/github/descriptionReviewSentences.js";
import { descriptionUnitSources } from "../../../../outbound/github/descriptionReviewUnits.js";

const IMAGE = {
  file: "images/1.png",
  proves: "The page loads.",
  receiptId: "upload-1",
  sha256: "a".repeat(64),
  url: "https://github.com/user-attachments/assets/1",
};

describe("sentenceAuditUnits", () => {
  it("lists each unit's sentences directly under it, and none under an image", () => {
    const sources = descriptionUnitSources({
      comments: [{ body: "💡 Read this first. It sets the order.", line: 4, path: "src/a.ts" }],
      images: [IMAGE],
    });
    const units = sentenceAuditUnits({
      body: "It refuses a packed comment. Nothing is spent.\n\nOne more.",
      sources,
      title: "fix: refuse a packed comment",
    });
    expect(units.map((unit) => unit.id)).toStrictEqual([
      "title:1",
      "title:1#1",
      "body:1",
      "body:1#1",
      "body:1#2",
      "body:3",
      "body:3#1",
      "comment:1",
      "comment:1#1",
      "comment:1#2",
      "image:1",
    ]);
    expect(units.filter((unit) => unit.id.includes("#")).map((unit) => unit.text)).toStrictEqual([
      "fix: refuse a packed comment",
      "It refuses a packed comment.",
      "Nothing is spent.",
      "One more.",
      "💡 Read this first.",
      "It sets the order.",
    ]);
  });

  it("gives a heading and every line of a code fence no sentence, while each stays a unit", () => {
    const sources = descriptionUnitSources({ comments: [], images: [] });
    const units = sentenceAuditUnits({ body: "## Checks\n```\nyarn test. done.\n```\nAfter.", sources, title: "t" });
    expect(units.map((unit) => unit.id)).toStrictEqual([
      "title:1",
      "title:1#1",
      "body:1",
      "body:2",
      "body:3",
      "body:4",
      "body:5",
      "body:5#1",
    ]);
  });

  it("keeps a fence open past a shorter or different run, closing it only on its own delimiter", () => {
    const sources = descriptionUnitSources({ comments: [], images: [] });
    const body = "````\n```\nStill code.\n~~~~\n````\nProse.";
    const units = sentenceAuditUnits({ body, sources, title: "t" });
    expect(units.filter((unit) => unit.id.includes("#")).map((unit) => `${unit.id} ${unit.text}`)).toStrictEqual([
      "title:1#1 t",
      "body:6#1 Prose.",
    ]);
  });

  it("gives a comment's fenced code and its headings no sentence", () => {
    const body = "💡 Explanation.\n```\nFake sentence.\n```\n### Aside\nAfter the fence.";
    const sources = descriptionUnitSources({ comments: [{ body, line: 1, path: "src/a.ts" }], images: [] });
    const units = sentenceAuditUnits({ body: "", sources, title: "t" });
    expect(
      units.filter((unit) => unit.id.startsWith("comment:1#")).map((unit) => `${unit.id} ${unit.text}`),
    ).toStrictEqual(["comment:1#1 💡 Explanation.", "comment:1#2 After the fence."]);
  });
});

describe("bodyLineSentences", () => {
  it("reads a badge's hover first, then the text with its tags removed and its entities decoded", () => {
    expect(
      bodyLineSentences({
        line: '<img alt="risk" title="Low. Nothing &amp; nobody depends on it." src="x"> Ships <b>today</b>. Done.',
      }),
    ).toStrictEqual(["Low.", "Nothing & nobody depends on it.", "Ships today.", "Done."]);
  });

  it("never welds two list items into one sentence, and drops a bullet's marker", () => {
    expect(bodyLineSentences({ line: "<ul><li>First item</li><li>Second item</li></ul>" })).toStrictEqual([
      "First item",
      "Second item",
    ]);
    expect(bodyLineSentences({ line: "- A bullet point." })).toStrictEqual(["A bullet point."]);
  });

  it("drops a fragment carrying no letter", () => {
    expect(bodyLineSentences({ line: "| --- | --- |" })).toStrictEqual([]);
  });
});

describe("isSentenceUnitId and sentenceParentId", () => {
  it("names a sentence of a title, body or comment unit, and nothing else", () => {
    expect(
      ["body:25#2", "comment:3#1", "title:1#1", "image:1#1", "body:25", "body:25#0"].map((id) => [
        isSentenceUnitId({ id }),
        sentenceParentId({ id }),
      ]),
    ).toStrictEqual([
      [true, "body:25"],
      [true, "comment:3"],
      [true, "title:1"],
      [false, undefined],
      [false, undefined],
      [false, undefined],
    ]);
  });
});
