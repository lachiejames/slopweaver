/*
 * The units a description review's ledger accounts for, and `description/units.txt` written and read back.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  descriptionReviewUnits,
  descriptionReviewUnitsText,
  descriptionUnitSources,
  parseDescriptionReviewUnits,
} from "../../../../outbound/github/descriptionReviewUnits.js";

const IMAGE = {
  file: "images/1.png",
  proves: "The page loads.",
  receiptId: "upload-1",
  sha256: "a".repeat(64),
  url: "https://github.com/user-attachments/assets/1",
};

describe("descriptionReviewUnits", () => {
  it("names the title, each non-blank body line by its real number, each comment and each image", () => {
    const sources = descriptionUnitSources({
      comments: [{ body: "💡 Why.", line: 4, path: "src/a.ts" }],
      images: [IMAGE],
    });
    const units = descriptionReviewUnits({ body: "First.\n\n  Third, indented.\n", sources, title: "fix: a title" });
    expect(units).toStrictEqual([
      { id: "title:1", text: "fix: a title" },
      { id: "body:1", text: "First." },
      { id: "body:3", text: "  Third, indented." },
      { id: "comment:1", text: '{"body":"💡 Why.","line":4,"path":"src/a.ts"}' },
      { id: "image:1", text: "images/1.png" },
    ]);
  });

  it("names only the title when the body is blank and nothing else is posted", () => {
    const sources = descriptionUnitSources({ comments: [], images: [] });
    expect(descriptionReviewUnits({ body: "\n \n", sources, title: "t" })).toStrictEqual([
      { id: "title:1", text: "t" },
    ]);
  });
});

describe("descriptionReviewUnitsText and parseDescriptionReviewUnits", () => {
  it("round-trips a unit whose text holds a tab and a newline on one line each", () => {
    const units = [
      { id: "title:1", text: "a\ttab" },
      { id: "body:2", text: "two\nlines" },
    ];
    const text = descriptionReviewUnitsText({ units });
    expect(text).toBe('title:1\t"a\\ttab"\nbody:2\t"two\\nlines"\n');
    expect(unwrap(parseDescriptionReviewUnits({ text }))).toStrictEqual(units);
  });

  it("refuses an empty file and one with no final newline", () => {
    const expected = ["the units file is empty or does not end in a newline"];
    expect(unwrapErr(parseDescriptionReviewUnits({ text: "" }))).toStrictEqual(expected);
    expect(unwrapErr(parseDescriptionReviewUnits({ text: 'title:1\t"t"' }))).toStrictEqual(expected);
  });

  it("names every line that is not a unit, and a repeated id", () => {
    const text = 'title:1\t"t"\nheading:1\t"h"\nbody:1\t7\nbody:2\tnot json\ntitle:1\t"again"\n';
    expect(unwrapErr(parseDescriptionReviewUnits({ text }))).toStrictEqual([
      "units line 2 does not open on a unit id and a tab",
      "units line 3 carries no JSON string after its tab",
      "units line 4 carries no JSON string after its tab",
      "units line 5 repeats title:1",
    ]);
  });
});
