/*
 * The whole-list card's pure contract: the token a card carries to ask for the list, the one query the route takes
 * (none), and the strict check of what the route answers. Every word here is synthetic.
 */
import { describe, expect, it } from "vitest";

import {
  PRIVATE_TERMS_LIST_TOKEN,
  privateTermsListAnswerOf,
  privateTermsListRequestedIn,
  privateTermsListRequestValid,
} from "../../lib/privateTermsList";

const ROW = {
  allowedWhere: null,
  caseInsensitive: true,
  className: "person",
  meaning: "a colleague at acme",
  pattern: "quillfeather",
  termId: "pt-00000000000a",
};

describe("privateTermsListRequestedIn", () => {
  it("finds the token whole inside prose", () => {
    expect(privateTermsListRequestedIn({ texts: [undefined, `Here is the list: ${PRIVATE_TERMS_LIST_TOKEN}.`] })).toBe(
      true,
    );
  });

  it("does not fire on a longer token or a hyphenated neighbour", () => {
    expect(
      privateTermsListRequestedIn({ texts: ["private-terms:lists", "x-private-terms:list", "private-terms:list-2"] }),
    ).toBe(false);
  });

  it("is false for a card with no texts", () => {
    expect(privateTermsListRequestedIn({ texts: [] })).toBe(false);
  });
});

describe("privateTermsListRequestValid", () => {
  it("accepts no query", () => {
    expect(privateTermsListRequestValid({ params: new URLSearchParams("") })).toBe(true);
  });

  it("refuses any parameter, so no word can ride the URL", () => {
    expect(privateTermsListRequestValid({ params: new URLSearchParams("q=quillfeather") })).toBe(false);
  });
});

describe("privateTermsListAnswerOf", () => {
  it("reads every row in order, more than a proposal card's sixteen", () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      ...ROW,
      termId: `pt-${index.toString(16).padStart(12, "0")}`,
    }));
    const answer = privateTermsListAnswerOf({ body: { items, kind: "read" } });
    expect(answer).toEqual({ items, kind: "read" });
  });

  it("drops a field the route never sends, such as a source", () => {
    const answer = privateTermsListAnswerOf({
      body: { items: [{ ...ROW, source: "relay:acme-FIXTURE" }], kind: "read" },
    });
    expect(JSON.stringify(answer)).not.toContain("relay:acme-FIXTURE");
    expect(answer).toEqual({ items: [ROW], kind: "read" });
  });

  it("refuses a body naming one row twice", () => {
    expect(privateTermsListAnswerOf({ body: { items: [ROW, ROW], kind: "read" } })).toBe(undefined);
  });

  it("refuses a row of the wrong shape", () => {
    expect(privateTermsListAnswerOf({ body: { items: [{ ...ROW, caseInsensitive: "yes" }], kind: "read" } })).toBe(
      undefined,
    );
  });

  it("reads a closed reason", () => {
    expect(privateTermsListAnswerOf({ body: { kind: "unavailable", reason: "malformed" } })).toEqual({
      kind: "unavailable",
      reason: "malformed",
    });
  });

  it("refuses a reason outside the closed set", () => {
    expect(privateTermsListAnswerOf({ body: { kind: "unavailable", reason: "quillfeather" } })).toBe(undefined);
  });
});
