/**
 * The pre-setup copy's delete over a real throwaway tree: it deletes a clean tree, never a `.git`, and a writer
 * acting through the `afterListing` seam — after a directory was listed and before its entries go — stops the
 * delete rather than having its work removed with the rest. A root that is not the planned inode deletes nothing.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Result, unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { FreeDiskError } from "../../../../../live/machine/freeDisk/errors.js";
import { deleteRefusingGit } from "../../../../../live/machine/freeDisk/gitRefusingDelete.js";
import type { PathIdentity } from "../../../../../live/machine/freeDisk/types.js";

let root: string;
let tree: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "git-refusing-delete-"));
  tree = join(root, "copy");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "top.bin"), "t");
  writeFileSync(join(tree, "src", "data.bin"), "d");
  outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.bin"), "k");
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

/** The device and inode a plan would have captured for `path`. */
function identityOf({ path }: { path: string }): PathIdentity {
  const stats = lstatSync(path);
  return { dev: stats.dev, ino: stats.ino };
}

/** Delete `tree` as planned, with `writer` acting after each listing when one is given. */
function deleteTree({ writer }: { writer?: (input: { dir: string }) => void } = {}): Result<true, FreeDiskError> {
  const identity = identityOf({ path: tree });
  if (writer === undefined) {
    return deleteRefusingGit({ identity, reportedPath: "/declared", root: tree });
  }
  return deleteRefusingGit({ afterListing: writer, identity, reportedPath: "/declared", root: tree });
}

describe("deleteRefusingGit", () => {
  it("deletes a clean tree and unlinks a link without touching what it points at", () => {
    symlinkSync(outside, join(tree, "src", "link"));

    expect(unwrap(deleteTree())).toBe(true);
    expect([existsSync(tree), readFileSync(join(outside, "keep.bin"), "utf8")]).toEqual([false, "k"]);
  });

  it("refuses a .git it lists, keeping it and every sibling in that directory", () => {
    writeFileSync(join(tree, "src", ".git"), "gitdir: elsewhere");

    const refused = unwrapErr(deleteTree());

    expect([refused.code, refused.message]).toEqual([
      "GIT_REPOSITORY_REFUSED",
      "/declared gained src/.git while it was being deleted, so the delete stopped there; src/.git was kept, what was already deleted stays deleted",
    ]);
    expect(readdirSync(join(tree, "src")).toSorted()).toEqual([".git", "data.bin"]);
  });

  it("refuses a .git a writer makes in a directory not yet listed", () => {
    const refused = unwrapErr(
      deleteTree({
        writer: ({ dir }) => {
          if (dir === tree) {
            mkdirSync(join(tree, "src", ".git"));
          }
        },
      }),
    );

    expect(refused.code).toBe("GIT_REPOSITORY_REFUSED");
    expect(readdirSync(join(tree, "src")).toSorted()).toEqual([".git", "data.bin"]);
  });

  it("stops on ENOTEMPTY, keeping a .git a writer makes in a directory after it was listed", () => {
    const failed = unwrapErr(
      deleteTree({
        writer: ({ dir }) => {
          if (dir === join(tree, "src")) {
            mkdirSync(join(tree, "src", ".git"));
          }
        },
      }),
    );

    expect(failed).toMatchObject({ code: "APPLY_FAILED", path: join(tree, "src") });
    expect(failed.message).toContain("ENOTEMPTY");
    expect(readdirSync(join(tree, "src"))).toEqual([".git"]);
  });

  it("stops on ENOTEMPTY when a writer moves a .git into an ancestor it already listed", () => {
    mkdirSync(join(outside, ".git"));
    const failed = unwrapErr(
      deleteTree({
        writer: ({ dir }) => {
          if (dir === join(tree, "src")) {
            renameSync(join(outside, ".git"), join(tree, ".git"));
          }
        },
      }),
    );

    expect(failed).toMatchObject({ code: "APPLY_FAILED", path: tree });
    expect(readdirSync(tree)).toEqual([".git"]);
  });

  it("refuses a listed directory a writer swapped for a link, deleting nothing through it", () => {
    const failed = unwrapErr(
      deleteTree({
        writer: ({ dir }) => {
          if (dir === tree) {
            rmSync(join(tree, "src"), { recursive: true });
            symlinkSync(outside, join(tree, "src"));
          }
        },
      }),
    );

    expect([failed.code, failed.message]).toEqual([
      "PLAN_CHANGED",
      `${join(tree, "src")} changed since the plan read it (it stopped being the same real directory while it was deleted); nothing further was touched`,
    ]);
    expect(readFileSync(join(outside, "keep.bin"), "utf8")).toBe("k");
  });

  it("fails rather than deleting a directory a writer put where a listed file was", () => {
    const failed = unwrapErr(
      deleteTree({
        writer: ({ dir }) => {
          if (dir === tree) {
            rmSync(join(tree, "top.bin"));
            mkdirSync(join(tree, "top.bin"));
            writeFileSync(join(tree, "top.bin", "new.bin"), "n");
          }
        },
      }),
    );

    expect(failed).toMatchObject({ code: "APPLY_FAILED", path: join(tree, "top.bin") });
    expect(readFileSync(join(tree, "top.bin", "new.bin"), "utf8")).toBe("n");
  });

  it("refuses a root that is not the planned directory, deleting nothing", () => {
    const failed = unwrapErr(
      deleteRefusingGit({ identity: identityOf({ path: outside }), reportedPath: "/declared", root: tree }),
    );

    expect([failed.code, failed.message]).toEqual([
      "PLAN_CHANGED",
      `${tree} changed since the plan read it (it is not the directory the plan captured); nothing further was touched`,
    ]);
    expect(readdirSync(tree).toSorted()).toEqual(["src", "top.bin"]);
  });

  it("fails on a root that is not there, deleting nothing", () => {
    const gone = join(root, "gone");

    const failed = unwrapErr(
      deleteRefusingGit({ identity: identityOf({ path: tree }), reportedPath: gone, root: gone }),
    );

    expect(failed).toMatchObject({ code: "APPLY_FAILED", path: gone });
  });
});
