/**
 * A unified patch read into file sections and numbered lines (`src/outbound/github/descriptionReviewPatchFiles.ts`).
 * Every patch here is synthetic, in the shape `git diff` prints.
 */
import { describe, expect, it } from "vitest";

import { patchFiles } from "../../../../outbound/github/descriptionReviewPatchFiles.js";

const EDIT = [
  "diff --git a/src/count.ts b/src/count.ts",
  "index 1111111..2222222 100644",
  "--- a/src/count.ts",
  "+++ b/src/count.ts",
  "@@ -3,3 +3,3 @@ export function count() {",
  "   const total = 1;",
  "-  return total;",
  "+  return total + 1;",
  " }",
  "",
].join("\n");

describe("patchFiles", () => {
  it("numbers an edit's lines on the side each belongs to", () => {
    expect(patchFiles({ patch: EDIT })).toEqual([
      {
        lines: [
          { hunk: 0, kind: "context", newLine: 3 },
          { hunk: 0, kind: "del", oldLine: 4, text: "  return total;" },
          { hunk: 0, kind: "add", newLine: 4, text: "  return total + 1;" },
          { hunk: 0, kind: "context", newLine: 5 },
        ],
        newPath: "src/count.ts",
        oldPath: "src/count.ts",
        renamed: false,
      },
    ]);
  });

  it("reads an added file's old side as null, and a hunk header with no count as a count of one", () => {
    const patch = [
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1 @@",
      "+export const one = 1;",
      "",
    ].join("\n");
    expect(patchFiles({ patch })).toEqual([
      {
        lines: [{ hunk: 0, kind: "add", newLine: 1, text: "export const one = 1;" }],
        newPath: "src/new.ts",
        oldPath: null,
        renamed: false,
      },
    ]);
  });

  it("marks a rename and takes both paths from its rename lines", () => {
    const patch = [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 90%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "@@ -1 +1 @@",
      "-export const a = 1;",
      "+export const a = 2;",
      "",
    ].join("\n");
    const [file] = patchFiles({ patch });
    expect([file!.oldPath, file!.newPath, file!.renamed]).toEqual(["src/old.ts", "src/new.ts", true]);
  });

  it("decodes a C-quoted path", () => {
    const patch = [
      'diff --git "a/src/we\\"ird.ts" "b/src/we\\"ird.ts"',
      '--- "a/src/we\\"ird.ts"',
      '+++ "b/src/we\\"ird.ts"',
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    expect(patchFiles({ patch })[0]!.newPath).toBe('src/we"ird.ts');
  });

  it("reads a content line starting like a header as content while its hunk still owes lines", () => {
    const patch = [
      "diff --git a/x.md b/x.md",
      "--- a/x.md",
      "+++ b/x.md",
      "@@ -1 +1,2 @@",
      " keep",
      "+diff --git looks",
      "",
    ].join("\n");
    expect(patchFiles({ patch })[0]!.lines).toEqual([
      { hunk: 0, kind: "context", newLine: 1 },
      { hunk: 0, kind: "add", newLine: 2, text: "diff --git looks" },
    ]);
  });

  it("skips the no-newline marker without numbering it", () => {
    const patch = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1 +1 @@",
      "-a",
      "\\ No newline at end of file",
      "+b",
      "",
    ].join("\n");
    expect(patchFiles({ patch })[0]!.lines).toEqual([
      { hunk: 0, kind: "del", oldLine: 1, text: "a" },
      { hunk: 0, kind: "add", newLine: 1, text: "b" },
    ]);
  });

  it("reads an empty patch as no files", () => {
    expect(patchFiles({ patch: "" })).toEqual([]);
  });
});
