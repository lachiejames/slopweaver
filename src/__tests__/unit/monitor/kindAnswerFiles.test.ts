/**
 * `readRetiredKindAnswers` — the read of a retired kind-answer directory that each register's one-time import makes: a
 * record reads back, an absent directory is none, a malformed or irregular one is named by key and refused, never
 * applied, and a directory that cannot be listed is one problem naming it.
 *
 * deleted-with-code: KindAnswerStore
 * — the file store's write, stand and forget half went with it; a record's round trip is now the registers'
 * (`./kindAnswerStore.test.ts`, `./kindAnswerStores.test.ts`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { err, ok } from "../../../lib/result.js";
import { MonitorErrors } from "../../../monitor/errors.js";
import { type KindAnswerRead, readRetiredKindAnswers } from "../../../monitor/kindAnswerFiles.js";

let home = "";
let dir = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kind-answer-files-"));
  dir = join(home, "hand-steps", "test-store");
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Read the test directory through a parser that wants a numeric `n`. */
function read(): KindAnswerRead<{ readonly n: number }> {
  return readRetiredKindAnswers<{ readonly n: number }>({
    dir,
    label: "test record",
    parse: ({ object, path }) =>
      typeof object["n"] === "number"
        ? ok({ n: object["n"] })
        : err(MonitorErrors.kindAnswerStore({ cause: "n is not a number", path })),
  });
}

describe("readRetiredKindAnswers", () => {
  it("reads a record back by key", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "aa.json"), `${JSON.stringify({ n: 1 })}\n`);
    expect(read()).toEqual({ problems: [], records: [{ n: 1 }], unreadable: [] });
  });

  it("reads an absent directory as no records and no problem", () => {
    expect(read()).toEqual({ problems: [], records: [], unreadable: [] });
  });

  it("names a torn file unreadable with the parser's own refusal", () => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "bb.json");
    writeFileSync(path, `${JSON.stringify({ n: "two" })}\n`);
    expect(read()).toEqual({
      problems: [MonitorErrors.kindAnswerStore({ cause: "n is not a number", path })],
      records: [],
      unreadable: ["bb"],
    });
  });

  it("names a directory standing at a record's path unreadable, never reading it", () => {
    mkdirSync(join(dir, "cc.json"), { recursive: true });
    expect(read()).toEqual({
      problems: [MonitorErrors.kindAnswerStore({ cause: "the record is no regular file", path: join(dir, "cc.json") })],
      records: [],
      unreadable: ["cc"],
    });
  });

  it("names a store directory that is a regular file as one problem", () => {
    mkdirSync(join(home, "hand-steps"), { recursive: true });
    writeFileSync(dir, "not a directory\n");
    const { problems, records, unreadable } = read();
    expect(problems.length).toBe(1);
    expect(problems[0]!.path).toBe(dir);
    expect(problems[0]!.code).toBe("KIND_ANSWER_STORE");
    expect(records).toEqual([]);
    expect(unreadable).toEqual([]);
  });

  it("reads several records sorted by key, beside one that would not", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bb.json"), `${JSON.stringify({ n: 2 })}\n`);
    writeFileSync(join(dir, "aa.json"), `${JSON.stringify({ n: 1 })}\n`);
    writeFileSync(join(dir, "cc.json"), "{torn");
    const { problems, records, unreadable } = read();
    expect(records).toEqual([{ n: 1 }, { n: 2 }]);
    expect(unreadable).toEqual(["cc"]);
    expect(problems.map((problem) => problem.path)).toEqual([join(dir, "cc.json")]);
  });

  it("ignores a file that is no record, and a name no verb accepts", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "not a record");
    writeFileSync(join(dir, "bad id.json"), `${JSON.stringify({ n: 1 })}\n`);
    expect(read()).toEqual({ problems: [], records: [], unreadable: [] });
  });
});
