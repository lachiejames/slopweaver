import { describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { SNIPPET_CHARACTERS, snippetNeedles, storeSearchSnippet } from "../../../../store/browse/snippet.js";
import type { StoreCell } from "../../../../store/browse/types.js";
import { storeCellOf } from "../../../../store/browse/values.js";

/** A value cell holding `text`, not cut. */
const value = ({ text, truncated = false }: { text: string; truncated?: boolean }): StoreCell => ({
  characters: text.length,
  kind: "value",
  text,
  truncated,
});

describe("snippetNeedles", () => {
  it("puts the whole query first, then each positive word, leaving out or, negations and quotes", () => {
    expect(snippetNeedles({ query: ' "deploy freeze" or -staging acme ' })).toEqual([
      '"deploy freeze" or -staging acme',
      "deploy",
      "freeze",
      "acme",
    ]);
  });

  it("gives one needle for a one-word query", () => {
    expect(snippetNeedles({ query: "acme" })).toEqual(["acme"]);
  });
});

describe("storeSearchSnippet", () => {
  it("prefers the whole query, ignoring case, over an earlier column holding only one of its words", () => {
    const snippet = storeSearchSnippet({
      cells: {
        body: value({ text: "acme holds a Deploy Freeze on the last Friday" }),
        title: value({ text: "deploy notes" }),
      },
      columns: ["title", "body"],
      fallback: "none",
      query: "deploy freeze",
    });
    expect(snippet).toEqual({
      after: " on the last Friday",
      before: "acme holds a ",
      column: "body",
      match: "Deploy Freeze",
    });
  });

  it("falls back to the first positive word, in catalog order, when no column holds the whole query", () => {
    const snippet = storeSearchSnippet({
      cells: { body: value({ text: "the freeze lifted" }), title: value({ text: "acme deploys" }) },
      columns: ["title", "body"],
      fallback: "none",
      query: "deploy freeze",
    });
    expect(snippet).toEqual({ after: "s", before: "acme ", column: "title", match: "deploy" });
  });

  it("never takes text from a NULL or withheld cell", () => {
    const snippet = storeSearchSnippet({
      cells: {
        body: value({ text: "acme freeze" }),
        hidden: { kind: "withheld", why: "withheld: it holds a credential the mask could not remove (x)" },
        nothing: { kind: "null" },
      },
      columns: ["nothing", "hidden", "body"],
      fallback: "none",
      query: "freeze",
    });
    expect(snippet).toEqual({ after: "", before: "acme ", column: "body", match: "freeze" });
  });

  it("cuts long text to the snippet's width around the match and marks both cuts", () => {
    const left = "a".repeat(300);
    const right = "b".repeat(300);
    const snippet = storeSearchSnippet({
      cells: { body: value({ text: `${left}freeze${right}` }) },
      columns: ["body"],
      fallback: "none",
      query: "freeze",
    })!;
    const side = (SNIPPET_CHARACTERS - "freeze".length) / 2;
    expect(snippet).toEqual({
      after: `${"b".repeat(side)}…`,
      before: `…${"a".repeat(side)}`,
      column: "body",
      match: "freeze",
    });
  });

  it("never splits a character outside the basic plane at a cut", () => {
    const snippet = storeSearchSnippet({
      cells: { body: value({ text: `${"😀".repeat(200)}freeze` }) },
      columns: ["body"],
      fallback: "none",
      query: "freeze",
    })!;
    expect(snippet.before).toBe(`…${"😀".repeat((SNIPPET_CHARACTERS - "freeze".length) / 2)}`);
  });

  it("marks a cell the verb already cut as continuing after the match", () => {
    const snippet = storeSearchSnippet({
      cells: { body: value({ text: "acme freeze", truncated: true }) },
      columns: ["body"],
      fallback: "none",
      query: "freeze",
    });
    expect(snippet).toEqual({ after: "…", before: "acme ", column: "body", match: "freeze" });
  });

  it("shows the start of the first non-empty cell for a hit with no literal match only when asked to", () => {
    const cells = { blank: value({ text: "   " }), body: value({ text: "acme froze deploys" }) };
    expect(storeSearchSnippet({ cells, columns: ["blank", "body"], fallback: "none", query: "freezing" })).toBe(null);
    expect(
      storeSearchSnippet({ cells, columns: ["blank", "body"], fallback: "first-nonempty", query: "freezing" }),
    ).toEqual({ after: "acme froze deploys", before: "", column: "body", match: "" });
  });

  it("is null when every cell is NULL or withheld", () => {
    expect(
      storeSearchSnippet({
        cells: { body: { kind: "null" } },
        columns: ["body"],
        fallback: "first-nonempty",
        query: "acme",
      }),
    ).toBe(null);
  });

  it("matches a query full of regular-expression characters literally", () => {
    const snippet = storeSearchSnippet({
      cells: { body: value({ text: "price (a+b)*2 total" }) },
      columns: ["body"],
      fallback: "none",
      query: "(a+b)*2",
    });
    expect(snippet).toEqual({ after: " total", before: "price ", column: "body", match: "(a+b)*2" });
  });

  it("shows only masked text when a credential sits beside the match", () => {
    // A synthetic GitHub token's shape, assembled so no committed line holds one whole.
    const secret = `${["gh", "p_"].join("")}${"A1".repeat(18)}`;
    const raw = `acme deploy token ${secret} freeze`;
    const cell = unwrap(storeCellOf({ denylist: [], length: raw.length, showCharacters: 4096, value: raw }));
    const snippet = storeSearchSnippet({
      cells: { body: cell },
      columns: ["body"],
      fallback: "none",
      query: "freeze",
    })!;
    expect(raw).toContain(secret);
    expect(snippet).toEqual({
      after: "",
      before: "acme deploy token [redacted:github-token] ",
      column: "body",
      match: "freeze",
    });
  });
});
