/**
 * Nothing in the shipped tree can write under `$SLOPWEAVER_HOME/orchestration` again.
 *
 * A pass's record and artifact are a `codex_pass` row, its scratch lives under the runtime directory, and its
 * attempt register is `codex_review_attempt`, so the pre-store tree is a source two readers open and nothing else:
 * the codex import leg, and the off-track tripwire watching it as an evidence root. This is the regression that keeps
 * it that way, by criterion rather than by list of known writers:
 *
 * - **Only `src/stateHome/preStorePassTree.ts` builds the path.** A non-comment source line spelling the
 *   `"orchestration"` literal anywhere else must be in {@link NAMING_SITES} with the role that makes it no write.
 * - **The builder reaches only readers.** `preStorePassDir` is called by its own module and the import leg;
 *   `passEvidenceRoots` only ever becomes a tripwire's `evidenceRoots`.
 *
 * A declared list is only as good as its entries, so every entry must still match a line, and the scan must have read
 * the tree it claims to: an empty walk or a stale entry fails as loudly as a new writer.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { passEvidenceRoots, preStorePassDir } from "../../../stateHome/preStorePassTree.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Every source line that may spell the pre-store tree's name, and why each is not a write. */
const NAMING_SITES: Readonly<Record<string, string>> = {
  "src/stateHome/preStorePassTree.ts": "the one builder of the pre-store path, read by the import and the tripwire",
  "src/home/reclaim/roots.ts": "home reclaim's root, which only REMOVES a finished pass's spent scratch",
  "src/route/genericCapabilities.ts": "a routing source class named orchestration, not a path",
  "src/route/profile.ts": "the same routing source class, in its schema",
  "src/store/fleet/unimportedDirectoryRows.ts": "the import census row classifying the directory, read-only",
  "src/store/homeRegisters/declaredOnlyRegisters.ts": "the home register declaration the share measures, read-only",
};

/** The files allowed to call the pre-store path's builder. */
const BUILDER_CALLERS: readonly string[] = [
  "src/cli/commands/store/importFleetRun.ts",
  "src/stateHome/preStorePassTree.ts",
];

/** Every shipped TypeScript source file, repo-relative, tests excluded. */
function sourceFiles(): readonly string[] {
  return readdirSync(join(REPO, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(REPO, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith("src/__tests__/"));
}

/** A file's lines that are code, not a comment — a path in prose writes nothing. */
function codeLines({ path }: { path: string }): readonly string[] {
  return readFileSync(join(REPO, path), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !(line.startsWith("*") || line.startsWith("//") || line.startsWith("/*")));
}

/** The files whose code matches a pattern. */
function filesMatching({ files, pattern }: { files: readonly string[]; pattern: RegExp }): readonly string[] {
  return files.filter((path) => codeLines({ path }).some((line) => pattern.test(line))).toSorted();
}

describe("no source writes under $SLOPWEAVER_HOME/orchestration", () => {
  const files = sourceFiles();

  it("read the tree it claims to", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files).toContain("src/stateHome/preStorePassTree.ts");
  });

  it("names the pre-store tree and both evidence roots without creating either", () => {
    expect(preStorePassDir({ home: "/h" })).toBe("/h/orchestration");
    expect(passEvidenceRoots({ artifactRoot: "/c/codex-artifacts", home: "/h" })).toEqual([
      "/c/codex-artifacts",
      "/h/orchestration",
    ]);
  });

  it("spells the pre-store tree's name only where a declared, non-writing role does", () => {
    expect(filesMatching({ files, pattern: /["'`]orchestration["'`]/u })).toEqual(Object.keys(NAMING_SITES).toSorted());
  });

  it("calls the pre-store path's builder only from the import leg's reader", () => {
    expect(filesMatching({ files, pattern: /\bpreStorePassDir\(/u })).toEqual(BUILDER_CALLERS.toSorted());
  });

  it("hands the evidence roots only to a tripwire, never to a writer", () => {
    const callers = filesMatching({ files, pattern: /\bpassEvidenceRoots\(/u }).filter(
      (path) => path !== "src/stateHome/preStorePassTree.ts",
    );
    expect(callers).toEqual([
      "src/cli/commands/codex/replayTripwireRun.ts",
      "src/codex/orchestrate.ts",
      "src/codex/planPass.ts",
    ]);
    const unbound = callers.filter((path) =>
      codeLines({ path }).some(
        (line) => /\bpassEvidenceRoots\(/u.test(line) && !line.startsWith("const evidenceRoots = passEvidenceRoots("),
      ),
    );
    expect(unbound).toEqual([]);
  });
});
