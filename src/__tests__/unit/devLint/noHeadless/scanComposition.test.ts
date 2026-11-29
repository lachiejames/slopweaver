import { describe, expect, it } from "vitest";
import { scanNoHeadless } from "../../../../devLint/noHeadless.js";

describe("scanNoHeadless composition", () => {
  it("sorts findings by line", () => {
    const content = ['import { spawn } from "node:child_process";', "", "exec(x);"].join("\n");
    const hits = scanNoHeadless({ content, path: "src/x.ts" });
    expect(hits.map((h) => h.line)).toEqual([1, 3]);
  });

  it("finds a bare spawn and a named child_process import in a .mjs under src/", () => {
    const content = ['import { spawn } from "node:child_process";', 'spawn("claude", []);'].join("\n");
    expect(scanNoHeadless({ content, path: "src/x.mjs" })).toEqual([
      { excerpt: "spawn", kind: "NH001", line: 1, path: "src/x.mjs" },
      { excerpt: "spawn(", kind: "NH002", line: 2, path: "src/x.mjs" },
    ]);
  });

  it("returns no hits for an empty file", () => {
    expect(scanNoHeadless({ content: "", path: "src/x.ts" })).toEqual([]);
  });
});
