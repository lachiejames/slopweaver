/**
 * The material-rebase pass, end to end over real git: two passes recorded from real captured diffs, then the base
 * moves and the branch is rebased. A rebase that left the edit alone is refused as an identical patch though its diff
 * bytes changed; one whose edit changed is admitted as the third pass and says so; a fix with no rebase, and an edit
 * after merging the base in, are each refused in their own words.
 *
 * Zero mocks: a real checkout, diffs captured by the shipped capture, receipts written through the in-memory
 * register port exactly as `review-fallback record` writes them, and the gate asking real git its one question.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { reviewCapVerdict } from "../../../../../cli/commands/codex/reviewCapGate.js";
import { captureReviewDiff, type ReviewDiff } from "../../../../../codex/gitDiff.js";
import { unwrap } from "../../../../../lib/result.js";
import { memoryCodexPassPort } from "../../../../codexPassFixture.js";
import { memoryFallbackRegisterPort } from "../../../../fallbackRegisterFixture.js";
import { memorySupersessionPort } from "../../../../landingRegistersFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";
import { recordFallback, removeScratch, scratch } from "./fallbackBranchFixture.js";

afterEach(() => {
  removeScratch();
});

/** Ten numbered lines, each line `edits` names (1-based) replaced by its text. */
function lines({ edits }: { edits: Readonly<Record<number, string>> }): string {
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  for (const [at, line] of Object.entries(edits)) {
    words[Number(at) - 1] = line;
  }
  return `${words.join("\n")}\n`;
}

/** Write `a.txt` with `edits` and commit it as `message`. */
function commit({
  dir,
  edits,
  message,
}: {
  dir: string;
  edits: Readonly<Record<number, string>>;
  message: string;
}): void {
  writeFileSync(join(dir, "a.txt"), lines({ edits }));
  gitInTemp({ args: ["commit", "-am", message], cwd: dir });
}

/** The review diff of `feature` against `base`, `main` unless named, captured as `codex review` captures it. */
function capture({ base = "main", dir }: { base?: string; dir: string }): ReviewDiff {
  return unwrap(unwrap(captureReviewDiff({ base, cwd: dir, maxBytes: 1_000_000 })));
}

/** Rewrite the fix commit in place with line 5 changed again, as a seat amending after pass two would. */
function amendFix({ dir }: { dir: string }): void {
  writeFileSync(join(dir, "a.txt"), lines({ edits: { 5: "FIVE?" } }));
  gitInTemp({ args: ["commit", "-a", "--amend", "-m", "the fix, amended"], cwd: dir });
}

/**
 * A checkout whose `feature` branch has had two review passes recorded from real diffs: line 5 changed, then
 * changed again as a fix. `main` holds two commits, so an older base exists, and has not moved since the branch.
 */
async function twoRealPasses(): Promise<{
  dir: string;
  home: string;
  port: ReturnType<typeof memoryFallbackRegisterPort>;
}> {
  const dir = scratch({ label: "rebase" });
  const home = scratch({ label: "home" });
  for (const args of [
    ["init", "--initial-branch=main"],
    ["config", "user.email", "dev@example.invalid"],
    ["config", "user.name", "Dev"],
  ]) {
    gitInTemp({ args, cwd: dir });
  }
  writeFileSync(join(dir, "a.txt"), lines({ edits: {} }));
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-m", "base"], cwd: dir });
  writeFileSync(join(dir, "b.txt"), "older base\n");
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-m", "main before the branch"], cwd: dir });
  gitInTemp({ args: ["checkout", "-b", "feature"], cwd: dir });
  const port = memoryFallbackRegisterPort();
  commit({ dir, edits: { 5: "FIVE" }, message: "the edit" });
  await recordFallback({
    captured: capture({ dir }),
    dir,
    home,
    minute: 10,
    port,
    propertyId: "r1-01",
    verdict: "BROKEN",
  });
  commit({ dir, edits: { 5: "FIVE!" }, message: "the fix" });
  await recordFallback({
    captured: capture({ dir }),
    dir,
    home,
    minute: 20,
    port,
    propertyId: "r1-01",
    verdict: "BROKEN",
  });
  return { dir, home, port };
}

/** Move `main` by changing line 3, inside the context of the branch's hunk, then return to `feature`. */
function advanceMain({ dir }: { dir: string }): void {
  gitInTemp({ args: ["checkout", "main"], cwd: dir });
  commit({ dir, edits: { 3: "THREE" }, message: "main moved" });
  gitInTemp({ args: ["checkout", "feature"], cwd: dir });
}

/** The gate's verdict on `diff`. */
function verdictOn({
  diff,
  home,
  port,
}: {
  diff: ReviewDiff;
  home: string;
  port: ReturnType<typeof memoryFallbackRegisterPort>;
}): ReturnType<typeof reviewCapVerdict> {
  return reviewCapVerdict({
    branch: "feature",
    diff,
    env: {},
    fallbackPort: port,
    home,
    passPort: memoryCodexPassPort(),
    lane: "general",
    supersessions: memorySupersessionPort(),
    verb: "codex review",
  });
}

describe("reviewCapVerdict over a real rebase", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("refuses a pure rebase as an identical patch, though its diff bytes changed", async () => {
    const { dir, home, port } = await twoRealPasses();
    const before = capture({ dir });
    advanceMain({ dir });
    gitInTemp({ args: ["rebase", "main"], cwd: dir });
    const rebased = capture({ dir });
    expect(rebased.sha256).not.toBe(before.sha256);
    const verdict = await verdictOn({ diff: rebased, home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: the base moved, but with its movement removed the edit is one already " +
        "reviewed — an identical patch after a rebase earns no extra review.",
    );
  });

  it("admits a rebase whose edit changed as the third pass, and says it is the one this rule admits", async () => {
    const { dir, home, port } = await twoRealPasses();
    advanceMain({ dir });
    gitInTemp({ args: ["rebase", "main"], cwd: dir });
    commit({ dir, edits: { 3: "THREE", 5: "FIVE, adapted" }, message: "adapt to main" });
    const verdict = await verdictOn({ diff: capture({ dir }), home, port });
    expect(verdict).toEqual({
      lines: [
        "codex review: review pass 3 on feature, past its cap of 2, a material rebase: since pass two the base " +
          "moved forward, history was rewritten and the edit itself changed — the one pass past the cap this rule " +
          "admits",
      ],
      refused: false,
    });
  });

  it("refuses a fix after pass two with no rebase, naming it a fix", async () => {
    const { dir, home, port } = await twoRealPasses();
    commit({ dir, edits: { 5: "FIVE?" }, message: "another fix" });
    const verdict = await verdictOn({ diff: capture({ dir }), home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: this diff's merge base is pass two's, so no rebase happened — this is a " +
        "fix after pass two.",
    );
  });

  it("refuses an edit made after merging the base in, since pass two's head is still an ancestor", async () => {
    const { dir, home, port } = await twoRealPasses();
    advanceMain({ dir });
    gitInTemp({ args: ["merge", "--no-edit", "main"], cwd: dir });
    commit({ dir, edits: { 3: "THREE", 5: "FIVE, adapted" }, message: "adapt to main" });
    const verdict = await verdictOn({ diff: capture({ dir }), home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: pass two's head is still an ancestor of this head, so the branch was " +
        "extended (the base merged in), not rebased.",
    );
  });

  it("refuses an amended fix reviewed against an OLDER base, since the base never moved forward", async () => {
    const { dir, home, port } = await twoRealPasses();
    amendFix({ dir });
    const verdict = await verdictOn({ diff: capture({ base: "main~1", dir }), home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: pass two's merge base is not an ancestor of this one, so the base did " +
        "not move forward — a different base ref is not a rebase.",
    );
  });

  it("refuses an amended fix reviewed against a commit of the branch itself, which pass two already held", async () => {
    const { dir, home, port } = await twoRealPasses();
    amendFix({ dir });
    const verdict = await verdictOn({ diff: capture({ base: "HEAD~1", dir }), home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: this merge base is already inside pass two's head, so it is a commit " +
        "the branch held, not new base it was rebased onto.",
    );
  });

  it("refuses a fourth diff after the material third was reviewed", async () => {
    const { dir, home, port } = await twoRealPasses();
    advanceMain({ dir });
    gitInTemp({ args: ["rebase", "main"], cwd: dir });
    commit({ dir, edits: { 3: "THREE", 5: "FIVE, adapted" }, message: "adapt to main" });
    await recordFallback({
      captured: capture({ dir }),
      dir,
      home,
      minute: 30,
      port,
      propertyId: "r1-01",
      verdict: "BROKEN",
    });
    gitInTemp({ args: ["checkout", "main"], cwd: dir });
    commit({ dir, edits: { 3: "THREE", 9: "NINE" }, message: "main moved again" });
    gitInTemp({ args: ["checkout", "feature"], cwd: dir });
    gitInTemp({ args: ["rebase", "main"], cwd: dir });
    commit({ dir, edits: { 3: "THREE", 5: "FIVE, adapted twice", 9: "NINE" }, message: "adapt again" });
    const verdict = await verdictOn({ diff: capture({ dir }), home, port });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[1]).toBe(
      "Not a material-rebase pass either: that rule admits one pass past the cap, and this branch is already past it.",
    );
  });
});
