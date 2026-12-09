/*
 * A pass's scratch: made exclusively with its shell temp inside, and removed by the pass only at the exact path it
 * was given, never through a link.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { passScratchPath } from "../../../codex/passRuntimePaths.js";
import { mintPassScratch, reclaimPassScratch } from "../../../codex/passScratchStore.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const minted: string[] = [];

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh, not-yet-created scratch root inside a throwaway directory. */
function freshRoot(): string {
  const base = mkdtempSync(join(tmpdir(), "codex-scratch-"));
  minted.push(base);
  return join(base, "cp");
}

describe("mintPassScratch", () => {
  it("mints an owner-only scratch at the id's path, creating the root it sits in", () => {
    const scratchRoot = freshRoot();
    const scratch = unwrap(mintPassScratch({ artifactId: "abc", scratchRoot }));
    expect(scratch).toBe(join(scratchRoot, "ba7816bf8f"));
    expect(statSync(scratch).mode & 0o777).toBe(0o700);
    expect(statSync(scratchRoot).mode & 0o777).toBe(0o700);
  });

  it("mints the pass's owner-only shell temp inside it, the only temp its sandbox may write", () => {
    const scratch = unwrap(mintPassScratch({ artifactId: "temp", scratchRoot: freshRoot() }));
    expect(readdirSync(scratch)).toEqual([".tmp"]);
    expect(statSync(join(scratch, ".tmp")).mode & 0o777).toBe(0o700);
  });

  it("refuses a second scratch for the same id, so two passes never share one workspace", () => {
    const scratchRoot = freshRoot();
    unwrap(mintPassScratch({ artifactId: "same", scratchRoot }));
    const second = mintPassScratch({ artifactId: "same", scratchRoot });
    expect(unwrapErr(second).message).toContain("EEXIST");
  });
});

describe("reclaimPassScratch", () => {
  it("removes the pass's own scratch and reports the bytes it held", () => {
    const scratchRoot = freshRoot();
    const scratch = unwrap(mintPassScratch({ artifactId: "done", scratchRoot }));
    writeFileSync(join(scratch, "build.log"), "x".repeat(8192));
    const reclaimed = unwrap(reclaimPassScratch({ artifactId: "done", scratchPath: scratch, scratchRoot }));
    expect(reclaimed.freedBytes).toBeGreaterThan(0);
    expect(existsSync(scratch)).toBe(false);
    expect(existsSync(scratchRoot)).toBe(true);
  });

  it("refuses a path that is not the one this id's scratch was created at, and removes nothing", () => {
    const scratchRoot = freshRoot();
    const own = unwrap(mintPassScratch({ artifactId: "mine", scratchRoot }));
    const other = unwrap(mintPassScratch({ artifactId: "theirs", scratchRoot }));
    const refused = unwrapErr(reclaimPassScratch({ artifactId: "mine", scratchPath: other, scratchRoot }));
    expect(refused.code).toBe("PASS_SCRATCH_NOT_RECLAIMABLE");
    expect(existsSync(own)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it("refuses a scratch that is a link, so the removal cannot land where it points", () => {
    const scratchRoot = freshRoot();
    mkdirSync(scratchRoot, { mode: 0o700 });
    const target = mkdtempSync(join(tmpdir(), "codex-scratch-target-"));
    minted.push(target);
    writeFileSync(join(target, "keep.txt"), "kept");
    const linked = passScratchPath({ artifactId: "linked", scratchRoot });
    symlinkSync(target, linked);
    const refused = unwrapErr(reclaimPassScratch({ artifactId: "linked", scratchPath: linked, scratchRoot }));
    expect(refused.code).toBe("ROOT_NOT_DIRECTORY");
    expect(readdirSync(target)).toEqual(["keep.txt"]);
  });
});
