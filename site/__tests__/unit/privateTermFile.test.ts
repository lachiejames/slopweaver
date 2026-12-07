/*
 * The console's parse of the whole private-terms file for the list card. Every word here is synthetic. What is
 * pinned: rows come back in file order without their source; a four-cell row is named by its physical line, comments
 * and blanks counted; and any row the CLI would refuse fails the whole list closed.
 */
import { describe, expect, it } from "vitest";

import { privateTermsListOf } from "../../lib/privateTermFile";

const HEADER_V2 = "id\tclass\tflags\tpattern\tmeaning\tallowed-where\tsource";
const HEADER_V1 = "class\tflags\tpattern\tsource";
const SOURCE = "relay:acme-row-FIXTURE";
const ROW_A = `pt-00000000000a\tperson\ti\tquillfeather\ta colleague at acme\t\t${SOURCE}`;
const ROW_B = `pt-00000000000b\tplace\t-\tInkwell Lane\t\tthe acme workspace\t${SOURCE}`;

describe("privateTermsListOf", () => {
  it("draws seven-cell rows in file order without their source", () => {
    const views = privateTermsListOf({ text: [HEADER_V2, ROW_B, ROW_A, ""].join("\n") });
    expect(views).toEqual([
      {
        allowedWhere: "the acme workspace",
        caseInsensitive: false,
        className: "place",
        meaning: null,
        pattern: "Inkwell Lane",
        termId: "pt-00000000000b",
      },
      {
        allowedWhere: null,
        caseInsensitive: true,
        className: "person",
        meaning: "a colleague at acme",
        pattern: "quillfeather",
        termId: "pt-00000000000a",
      },
    ]);
    expect(JSON.stringify(views)).not.toContain(SOURCE);
  });

  it("reads a header alone as an empty list", () => {
    expect(privateTermsListOf({ text: `${HEADER_V2}\n` })).toEqual([]);
  });

  it("names a four-cell row by its physical line, comments and blanks counted", () => {
    const text = ["# acme words", HEADER_V1, "", `person\ti\tquillfeather\t${SOURCE}`].join("\n");
    expect(privateTermsListOf({ text })!.map((view) => view.termId)).toEqual(["line-4"]);
  });

  it("refuses a missing header", () => {
    expect(privateTermsListOf({ text: ROW_A })).toBe(undefined);
  });

  it("refuses the whole list when one id is malformed", () => {
    expect(privateTermsListOf({ text: [HEADER_V2, ROW_A, ROW_B.replace("pt-00000000000b", "pt-B")].join("\n") })).toBe(
      undefined,
    );
  });

  it("refuses the whole list when one id is repeated", () => {
    expect(privateTermsListOf({ text: [HEADER_V2, ROW_A, ROW_A].join("\n") })).toBe(undefined);
  });

  it("refuses an unknown class", () => {
    expect(privateTermsListOf({ text: [HEADER_V2, ROW_A.replace("\tperson\t", "\tfriend\t")].join("\n") })).toBe(
      undefined,
    );
  });

  it("refuses a pattern that does not compile", () => {
    expect(privateTermsListOf({ text: [HEADER_V2, ROW_A.replace("quillfeather", "quill(")].join("\n") })).toBe(
      undefined,
    );
  });

  it("refuses a pattern matching the empty string", () => {
    expect(privateTermsListOf({ text: [HEADER_V2, ROW_A.replace("quillfeather", "q*")].join("\n") })).toBe(undefined);
  });
});
