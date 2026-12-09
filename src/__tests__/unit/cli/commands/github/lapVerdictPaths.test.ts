/**
 * The lap verdict's two path reads: which plan sources differ between the fetched head and the local checkout, and
 * whether a path is present under its exact name on a case-insensitive filesystem.
 */
import { describe, expect, it } from "vitest";

import { differingPlanSources, presentUnderExactName } from "../../../../../cli/commands/github/lapVerdict.js";

describe("differingPlanSources", () => {
  const bytes = ({ text }: { text: string }): Uint8Array => new TextEncoder().encode(text);
  const files =
    ({ tree }: { tree: Readonly<Record<string, string>> }): ((path: string) => Uint8Array | undefined) =>
    (path) => {
      const text = tree[path];
      return text === undefined ? undefined : bytes({ text });
    };
  const sources = ["ci.yml", "lapCore.ts", "unitShards.ts"];

  it("names a file whose bytes differ, whatever an index bit would tell git diff", () => {
    expect(
      differingPlanSources({
        readAtHead: files({ tree: { "ci.yml": "a", "lapCore.ts": "x", "unitShards.ts": "s" } }),
        readLocal: files({ tree: { "ci.yml": "a\n", "lapCore.ts": "x", "unitShards.ts": "s" } }),
        sources,
      }),
    ).toEqual(["ci.yml"]);
  });

  it("names a path present on only one side, in sources order", () => {
    expect(
      differingPlanSources({
        readAtHead: files({ tree: { "ci.yml": "a", "unitShards.ts": "s" } }),
        readLocal: files({ tree: { "lapCore.ts": "x", "unitShards.ts": "s" } }),
        sources,
      }),
    ).toEqual(["ci.yml", "lapCore.ts"]);
  });

  it("names nothing when every copy matches", () => {
    const tree = { "ci.yml": "a", "lapCore.ts": "x", "unitShards.ts": "s" };
    expect(differingPlanSources({ readAtHead: files({ tree }), readLocal: files({ tree }), sources })).toEqual([]);
  });
});

describe("presentUnderExactName", () => {
  /** A checkout whose workflow directory holds only a case-renamed `CI.yml`. */
  const listings: Readonly<Record<string, readonly string[]>> = {
    "": [".github", "src"],
    ".github": ["workflows"],
    ".github/workflows": ["CI.yml"],
  };
  const entriesOf: (dir: string) => readonly string[] | undefined = (dir) => listings[dir];

  it("reads a case-renamed CI.yml as ABSENT for ci.yml, never as the same path", () => {
    expect(presentUnderExactName({ entriesOf, relative: ".github/workflows/ci.yml" })).toBe(false);
  });

  it("finds a path whose every component is listed verbatim", () => {
    expect(presentUnderExactName({ entriesOf, relative: ".github/workflows/CI.yml" })).toBe(true);
  });

  it("answers false when a parent directory is absent", () => {
    expect(presentUnderExactName({ entriesOf, relative: "src/testLanes/unitShards.ts" })).toBe(false);
  });

  it("answers false for a case-renamed DIRECTORY component too", () => {
    expect(presentUnderExactName({ entriesOf, relative: ".GitHub/workflows/CI.yml" })).toBe(false);
  });
});
