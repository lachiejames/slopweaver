/**
 * The material-rebase half of the cap's shell: the candidate's reviewed patch is computed from the bytes about to be
 * reviewed and refused on a sha that is not a full object id, and the history seam turns git's ancestry answer into
 * extended, rewritten or unreadable over a real checkout.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ancestryIn, candidatePatchOf, REBASE_REFUSAL } from "../../../../../cli/commands/codex/reviewCapRebase.js";
import { patchIdentitySha256 } from "../../../../../codex/patchIdentity.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";
import { removeScratch, scratch } from "./fallbackBranchFixture.js";

afterEach(() => {
  removeScratch();
});

const TEXT = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+ONE\n";

describe("candidatePatchOf", () => {
  it("carries the diff's base and head and the identity of its own text", () => {
    expect(candidatePatchOf({ diff: { baseSha: "1".repeat(40), headSha: "2".repeat(40), text: TEXT } })).toEqual({
      baseSha: "1".repeat(40),
      headSha: "2".repeat(40),
      patchIdentitySha256: patchIdentitySha256({ diffText: TEXT }),
    });
  });

  it("carries none when a sha is not a full object id", () => {
    expect(candidatePatchOf({ diff: { baseSha: "abc123", headSha: "2".repeat(40), text: TEXT } })).toBe(undefined);
  });
});

/** The checkout's current head. */
function head({ dir }: { dir: string }): string {
  return gitInTemp({ args: ["rev-parse", "HEAD"], cwd: dir }).trim();
}

/** Write `a.txt` as `content` and commit it. */
function commit({ content, dir }: { content: string; dir: string }): void {
  writeFileSync(join(dir, "a.txt"), content);
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-m", content.trim()], cwd: dir });
}

describe("ancestryIn", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("answers ancestor for a descendant, not-ancestor for a sibling, unreadable for an unknown object", () => {
    const dir = scratch({ label: "history" });
    for (const args of [
      ["init", "--initial-branch=main"],
      ["config", "user.email", "dev@example.invalid"],
      ["config", "user.name", "Dev"],
    ]) {
      gitInTemp({ args, cwd: dir });
    }
    commit({ content: "one\n", dir });
    const root = head({ dir });
    commit({ content: "two\n", dir });
    const extended = head({ dir });
    gitInTemp({ args: ["checkout", "-b", "sibling", root], cwd: dir });
    commit({ content: "three\n", dir });
    const sibling = head({ dir });
    const ancestry = ancestryIn({ repoRoot: dir });
    expect(ancestry({ ancestor: root, descendant: extended })).toBe("ancestor");
    expect(ancestry({ ancestor: extended, descendant: sibling })).toBe("not-ancestor");
    expect(ancestry({ ancestor: "f".repeat(40), descendant: sibling })).toBe("unreadable");
  });
});

describe("REBASE_REFUSAL", () => {
  it("words every refusal, each its own sentence", () => {
    const words = Object.values(REBASE_REFUSAL);
    expect(words.length).toBe(8);
    expect(new Set(words).size).toBe(8);
  });
});
