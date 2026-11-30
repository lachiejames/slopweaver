/**
 * The line between the `memory` and `authored` legs: judged by a path's first segment, a top-level file never
 * memory, and an absence rewrite that clears only its own selection's rows.
 */
import { describe, expect, it } from "vitest";

import {
  inAuthoredSelection,
  isMemoryDirectoryName,
  planAbsentReplacement,
} from "../../../../store/fleet/authoredSelection.js";

describe("isMemoryDirectoryName", () => {
  it("names claude-memory and a name running past memory-deindexed-, and nothing else", () => {
    expect(isMemoryDirectoryName({ name: "claude-memory" })).toBe(true);
    expect(isMemoryDirectoryName({ name: "memory-deindexed-13sep" })).toBe(true);
    expect(isMemoryDirectoryName({ name: "memory-deindexed-" })).toBe(false);
    expect(isMemoryDirectoryName({ name: "claude-memory-old" })).toBe(false);
    expect(isMemoryDirectoryName({ name: "talk" })).toBe(false);
  });
});

describe("inAuthoredSelection", () => {
  const paths = [
    "claude-memory/-u-repo/MEMORY.md",
    "memory-deindexed-13sep/a.md",
    "briefs/memory-deindexed-x/a.md",
    "talk/calls/a.json",
    "plans.json",
    "claude-memory",
  ];

  it("puts only a path under a memory directory in memory, a top-level file never", () => {
    expect(paths.filter((relativePath) => inAuthoredSelection({ relativePath, selection: "memory" }))).toEqual([
      "claude-memory/-u-repo/MEMORY.md",
      "memory-deindexed-13sep/a.md",
    ]);
  });

  it("puts everything else in not-memory, and every path in every", () => {
    expect(paths.filter((relativePath) => inAuthoredSelection({ relativePath, selection: "not-memory" }))).toEqual([
      "briefs/memory-deindexed-x/a.md",
      "talk/calls/a.json",
      "plans.json",
      "claude-memory",
    ]);
    expect(paths.filter((relativePath) => inAuthoredSelection({ relativePath, selection: "every" }))).toEqual(paths);
  });
});

describe("planAbsentReplacement", () => {
  const held = ["briefs/gone.md", "briefs/back.md", "claude-memory/p/gone.md", "claude-memory/p/back.md"];

  it("clears only the memory rows a memory walk found again, and leaves every authored row alone", () => {
    expect(
      planAbsentReplacement({
        absent: ["claude-memory/p/gone.md", "claude-memory/p/new.md"],
        held,
        selection: "memory",
      }),
    ).toEqual({
      clear: ["claude-memory/p/back.md"],
      insert: ["claude-memory/p/new.md"],
    });
  });

  it("clears only the authored rows an authored walk found again, and leaves every memory row alone", () => {
    expect(planAbsentReplacement({ absent: ["briefs/gone.md"], held, selection: "not-memory" })).toEqual({
      clear: ["briefs/back.md"],
      insert: [],
    });
  });

  it("rewrites the whole table for every, as one whole-home walk did", () => {
    expect(planAbsentReplacement({ absent: [], held, selection: "every" })).toEqual({ clear: held, insert: [] });
  });
});
