/**
 * `sweep board`'s classification pass (`cli/commands/sweep/boardClassify.ts`) over a throwaway board: an empty one
 * reads clean, and one written row is scanned and classified.
 */
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { classifyPass } from "../../../cli/commands/sweep/boardClassify.js";
import { capture, home, removeHomes, tableFetch, writeRow } from "./boardRunFixture.js";

afterEach(removeHomes);

describe("classifyPass", () => {
  it("reads an empty board as a pass with no docs, no candidates and nothing partial", async () => {
    const root = home();
    const { deps } = capture();
    const pass = await classifyPass({
      deps,
      fetch: tableFetch({ closures: new Map() }),
      handoverDir: join(root, "handovers"),
      home: root,
      seconds: 5,
      values: {},
    });
    expect(pass).not.toBeTypeOf("number");
    const read = pass as Exclude<typeof pass, number>;
    expect(read.docs).toEqual([]);
    expect(read.candidates).toEqual([]);
    expect(read.partial()).toEqual([]);
  });

  it("scans one written row into one doc", async () => {
    const root = home();
    const handoverDir = join(root, "handovers");
    writeRow({ handoverDir, slug: "only-row", status: "ready" });
    const { deps } = capture();
    const pass = await classifyPass({
      deps,
      fetch: tableFetch({ closures: new Map() }),
      handoverDir,
      home: root,
      seconds: 5,
      values: {},
    });
    const read = pass as Exclude<typeof pass, number>;
    expect(read.docs.map((doc) => doc.slug)).toEqual(["only-row"]);
  });
});
