/*
 * The keyed document's pure folding: the envelope decodes whole or refuses, a key stands whatever its entry holds, a
 * record that will not decode is named and kept rather than dropped, and a retired directory's read imports every
 * record and every unreadable file — refusing, rather than importing nothing, when the directory itself would not list.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import {
  decodeKeyedRegisterDocument,
  emptyKeyedRegisterDocument,
  foldKeyedRegister,
  keyedEntryStands,
  keyedRegisterImportOf,
  withKeyedRecord,
  withoutKeyedEntry,
} from "../../../store/keyedRegisterDocument.js";

const invalid = ({ why }: { why: string }): string => `invalid: ${why}`;

describe("decodeKeyedRegisterDocument", () => {
  it("decodes both entry shapes", () => {
    const value = { entries: { a: { value: { n: 1 } }, b: { unreadable: "torn" } } };
    expect(unwrap(decodeKeyedRegisterDocument({ invalid, value }))).toEqual(value);
  });

  it("refuses a document with no entries object", () => {
    expect(unwrapErr(decodeKeyedRegisterDocument({ invalid, value: { entries: 3 } }))).toBe(
      "invalid: the document is not an object carrying an `entries` object",
    );
  });

  it("refuses an entry carrying both shapes, or neither", () => {
    const both = { entries: { a: { unreadable: "torn", value: 1 } } };
    const neither = { entries: { a: { unreadable: 3 } } };
    expect([
      unwrapErr(decodeKeyedRegisterDocument({ invalid, value: both })),
      unwrapErr(decodeKeyedRegisterDocument({ invalid, value: neither })),
    ]).toEqual([
      'invalid: the entry under "a" carries neither a record value nor an unreadable reason',
      'invalid: the entry under "a" carries neither a record value nor an unreadable reason',
    ]);
  });

  it("keeps a `__proto__` key an own entry rather than a prototype", () => {
    const value = JSON.parse('{"entries":{"__proto__":{"value":1}}}') as unknown;
    const document = unwrap(decodeKeyedRegisterDocument({ invalid, value }));
    expect([keyedEntryStands({ document, key: "__proto__" }), Object.getPrototypeOf(document.entries)]).toEqual([
      true,
      Object.prototype,
    ]);
  });
});

describe("the keyed document's changes", () => {
  it("writes, replaces and removes one key, leaving the others", () => {
    const one = withKeyedRecord({ document: emptyKeyedRegisterDocument(), key: "a", value: 1 });
    const two = withKeyedRecord({ document: one, key: "b", value: 2 });
    const replaced = withKeyedRecord({ document: two, key: "a", value: 3 });
    const removed = withoutKeyedEntry({ document: replaced, key: "b" });
    expect([replaced, removed, keyedEntryStands({ document: removed, key: "b" })]).toEqual([
      { entries: { a: { value: 3 }, b: { value: 2 } } },
      { entries: { a: { value: 3 } } },
      false,
    ]);
  });
});

describe("foldKeyedRegister", () => {
  it("decodes records in key order, and names every entry that will not decode", () => {
    const document = {
      entries: { c: { value: 3 }, a: { value: "x" }, b: { unreadable: "torn" } },
    };
    const read = foldKeyedRegister({
      document,
      parse: ({ key, value }) => (typeof value === "number" ? ok(value) : err(`${key}: not a number`)),
      unreadableProblem: ({ key, why }) => `${key}: ${why}`,
    });
    expect(read).toEqual({ problems: ["a: not a number", "b: torn"], records: [3], unreadable: ["a", "b"] });
  });
});

describe("keyedRegisterImportOf", () => {
  const keyOf = (record: { id: string }): string => record.id;
  const whyOf: (problem: string) => string = (problem) => problem;

  it("imports every record under its key and every unreadable file with why", () => {
    const read = { problems: ["torn"], records: [{ id: "a" }], unreadable: ["b"] };
    expect(unwrap(keyedRegisterImportOf({ keyOf, read, whyOf }))).toEqual({
      entries: { a: { value: { id: "a" } }, b: { unreadable: "torn" } },
    });
  });

  it("keeps a key two retired files name standing as unreadable, naming both, never choosing one", () => {
    const read = {
      problems: ["torn"],
      records: [
        { id: "a", n: 1 },
        { id: "a", n: 2 },
      ],
      unreadable: ["a"],
    };
    expect(unwrap(keyedRegisterImportOf({ keyOf, read, whyOf }))).toEqual({
      entries: {
        a: {
          unreadable:
            '3 retired files name the key a, so none was chosen: a record {"id":"a","n":1}; ' +
            'a record {"id":"a","n":2}; an unreadable file (torn)',
        },
      },
    });
  });

  it("imports an empty read as the empty document", () => {
    const read = { problems: [], records: [], unreadable: [] };
    expect(unwrap(keyedRegisterImportOf({ keyOf, read, whyOf }))).toEqual(emptyKeyedRegisterDocument());
  });

  it("refuses when the directory itself would not list", () => {
    const read = { problems: ["EACCES"], records: [], unreadable: [] };
    expect(unwrapErr(keyedRegisterImportOf({ keyOf, read, whyOf }))).toBe("EACCES");
  });
});
