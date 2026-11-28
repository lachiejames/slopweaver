/**
 * The edit's identity with the base's movement removed: a pure rebase (new line numbers, new context, new index
 * ids, files in another order) hashes equal, and any change to what the branch wrote — a changed line, whitespace,
 * a line ending, a newline at end of file, a rename, a mode — hashes different.
 */

import { describe, expect, it } from "vitest";

import { patchIdentitySha256 as id } from "../../../codex/patchIdentity.js";

/** One modified-file section, its hunk at `at` with `context` around the changed line. */
function modified({
  added = "+two",
  at = 1,
  context = " one",
  index = "index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644",
  path = "a.txt",
  removed = "-zwei",
}: {
  added?: string;
  at?: number;
  context?: string;
  index?: string;
  path?: string;
  removed?: string;
}): string {
  return [
    `diff --git a/${path} b/${path}`,
    index,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${String(at)},2 +${String(at)},2 @@`,
    context,
    removed,
    added,
  ].join("\n");
}

/** The identity of the unmodified section every case compares against. */
const BASELINE = id({ diffText: modified({}) });

describe("patchIdentitySha256", () => {
  it("is a sha256 hex digest", () => {
    expect(BASELINE).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is equal across a pure rebase: new hunk position, new context, new index ids", () => {
    const rebased = modified({
      at: 40,
      context: " a line the base added",
      index: "index 3333333333333333333333333333333333333333..4444444444444444444444444444444444444444 100644",
    });
    expect(id({ diffText: rebased })).toBe(BASELINE);
    expect(rebased).not.toBe(modified({}));
  });

  it("is equal when only the order of the file sections differs", () => {
    const first = modified({ path: "a.txt" });
    const second = modified({ path: "b.txt" });
    expect(id({ diffText: `${second}\n${first}` })).toBe(id({ diffText: `${first}\n${second}` }));
  });

  it("differs when an added line differs", () => {
    expect(id({ diffText: modified({ added: "+three" }) })).not.toBe(BASELINE);
  });

  it("differs when a removed line differs", () => {
    expect(id({ diffText: modified({ removed: "-drei" }) })).not.toBe(BASELINE);
  });

  it("differs on a whitespace-only change to a changed line", () => {
    expect(id({ diffText: modified({ added: "+two " }) })).not.toBe(BASELINE);
  });

  it("differs when a changed line gains a carriage return", () => {
    expect(id({ diffText: modified({ added: "+two\r" }) })).not.toBe(BASELINE);
  });

  it("differs when the changed line has no newline at end of file", () => {
    const noNewline = `${modified({})}\n\\ No newline at end of file`;
    expect(id({ diffText: noNewline })).not.toBe(BASELINE);
  });

  it("ignores a no-newline marker after a context line, which is the base's", () => {
    const lines = ["diff --git a/a.txt b/a.txt", "--- a/a.txt", "+++ b/a.txt", "@@ -1,2 +1,2 @@", "-zwei", "+two"];
    const withContextMarker = [...lines, " last", "\\ No newline at end of file"].join("\n");
    expect(id({ diffText: withContextMarker })).toBe(id({ diffText: lines.join("\n") }));
  });

  it("differs when the same edit lands in another file", () => {
    expect(id({ diffText: modified({ path: "b.txt" }) })).not.toBe(BASELINE);
  });

  it("keeps a pure rename's paths and drops its similarity percentage", () => {
    const rename = ({ similarity, to }: { similarity: string; to: string }): string =>
      id({
        diffText: [
          `diff --git a/old.txt b/${to}`,
          `similarity index ${similarity}`,
          "rename from old.txt",
          `rename to ${to}`,
        ].join("\n"),
      });
    expect(rename({ similarity: "100%", to: "new.txt" })).toBe(rename({ similarity: "97%", to: "new.txt" }));
    expect(rename({ similarity: "100%", to: "other.txt" })).not.toBe(rename({ similarity: "100%", to: "new.txt" }));
  });

  it("differs on a mode-only change", () => {
    const mode = ({ to }: { to: string }): string =>
      id({ diffText: ["diff --git a/run.sh b/run.sh", "old mode 100644", `new mode ${to}`].join("\n") });
    expect(mode({ to: "100755" })).not.toBe(mode({ to: "100600" }));
  });

  it("reads a new file's content, so two new files with different content differ", () => {
    const created = ({ line }: { line: string }): string =>
      id({
        diffText: [
          "diff --git a/new.txt b/new.txt",
          "new file mode 100644",
          "index 0000000000000000000000000000000000000000..5555555555555555555555555555555555555555",
          "--- /dev/null",
          "+++ b/new.txt",
          "@@ -0,0 +1 @@",
          line,
        ].join("\n"),
      });
    expect(created({ line: "+alpha" })).not.toBe(created({ line: "+beta" }));
  });

  it("keeps a binary deletion's marker, so deleting another binary differs", () => {
    const deletion = ({ path }: { path: string }): string =>
      id({
        diffText: [
          `diff --git a/${path} b/${path}`,
          "deleted file mode 100644",
          `Binary files a/${path} and /dev/null differ`,
        ].join("\n"),
      });
    expect(deletion({ path: "a.png" })).not.toBe(deletion({ path: "b.png" }));
  });
});
