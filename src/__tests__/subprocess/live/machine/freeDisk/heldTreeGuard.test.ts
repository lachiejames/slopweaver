/**
 * The pre-setup copy's held guard over real git and a real tree: `checkHeldTree` admits a clean tree, refuses one
 * holding a `.git` or sitting inside a repository, and fails a missing one closed. The composed witness puts the
 * `.git` into the copy AFTER `removeBoundTree` has moved it, which is the window the guard exists for, and proves
 * the copy comes back with it rather than being deleted; a second puts it there after the guard's walk admitted
 * the copy, and proves the delete keeps it. `gitInTemp` per `src/__tests__/tempGitRepo.ts`.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { removeBoundTree } from "../../../../../live/machine/freeDisk/boundAct.js";
import { checkHeldTree, deleteHeldTree } from "../../../../../live/machine/freeDisk/heldTreeGuard.js";
import { gitInTemp, REAL_GIT_SUITE } from "../../../../tempGitRepo.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh directory under the per-file temp root, resolved through links, removed after the test. */
function freshDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "held-guard-")));
  fixtureDirs.push(dir);
  return dir;
}

/** A git-free copy holding one file, under a parent no repository encloses. */
function cleanCopy(): string {
  const copy = join(freshDir(), "repo.before-setup");
  mkdirSync(join(copy, "src"), { recursive: true });
  writeFileSync(join(copy, "src", "data.bin"), "x");
  return copy;
}

/** `GIT_REPOSITORY_REFUSED`'s message naming `path`. */
function refusedMessage({ path }: { path: string }): string {
  return `${path} is, holds or sits inside a git repository, so it is not the pre-setup copy the owner ruled deletable`;
}

describe("checkHeldTree over real git", REAL_GIT_SUITE, () => {
  it("admits a clean tree", () => {
    const copy = cleanCopy();

    expect(unwrap(checkHeldTree({ guard: "no-git-repository", path: copy, reportedPath: copy }))).toBe(true);
  });

  it("refuses a tree holding a .git entry, naming the declared path", () => {
    const copy = cleanCopy();
    mkdirSync(join(copy, "src", ".git"));

    const refused = unwrapErr(checkHeldTree({ guard: "no-git-repository", path: copy, reportedPath: "/declared" }));

    expect([refused.code, refused.message]).toEqual(["GIT_REPOSITORY_REFUSED", refusedMessage({ path: "/declared" })]);
  });

  it("refuses a clean tree that sits inside a repository", () => {
    const parent = freshDir();
    gitInTemp({ args: ["init", "-q", "-b", "main"], cwd: parent });
    const copy = join(parent, "repo.before-setup");
    mkdirSync(copy);

    expect(unwrapErr(checkHeldTree({ guard: "no-git-repository", path: copy, reportedPath: copy })).code).toBe(
      "GIT_REPOSITORY_REFUSED",
    );
  });

  it("is a failed read, never admitted, for a tree that is not there", () => {
    const missing = join(freshDir(), "gone");

    expect(unwrapErr(checkHeldTree({ guard: "no-git-repository", path: missing, reportedPath: missing })).code).toBe(
      "READ_FAILED",
    );
  });

  it("admits anything under the none guard without reading it", () => {
    const missing = join(freshDir(), "gone");

    expect(unwrap(checkHeldTree({ guard: "none", path: missing, reportedPath: missing }))).toBe(true);
  });
});

describe("removeBoundTree with the held guard", REAL_GIT_SUITE, () => {
  it("puts the copy back, .git and all, when a .git appears after the move", () => {
    const copy = cleanCopy();
    const stats = lstatSync(copy);

    const identity = { dev: stats.dev, ino: stats.ino };

    const refused = unwrapErr(
      removeBoundTree({
        checkHeld: ({ path }) => {
          // The window: the recheck before the act saw a clean copy; this lands after the rename.
          mkdirSync(join(path, "src", ".git"));
          return checkHeldTree({ guard: "no-git-repository", path, reportedPath: copy });
        },
        deleteHeld: ({ path }) => deleteHeldTree({ guard: "no-git-repository", identity, path, reportedPath: copy }),
        identity,
        path: copy,
      }),
    );

    expect([refused.code, refused.message]).toEqual(["GIT_REPOSITORY_REFUSED", refusedMessage({ path: copy })]);
    expect([existsSync(join(copy, "src", ".git")), existsSync(join(copy, "src", "data.bin"))]).toEqual([true, true]);
    expect(readdirSync(join(copy, "..")).filter((name) => name.startsWith(".free-disk-"))).toEqual([]);
  });

  it("keeps a .git made after the held check admitted the copy, and puts what remains back", () => {
    const copy = cleanCopy();
    const stats = lstatSync(copy);
    const identity = { dev: stats.dev, ino: stats.ino };
    const order: string[] = [];

    const refused = unwrapErr(
      removeBoundTree({
        checkHeld: ({ path }) => {
          order.push("check");
          return checkHeldTree({ guard: "no-git-repository", path, reportedPath: copy });
        },
        deleteHeld: ({ path }) => {
          order.push("delete");
          // The residue: a writer already inside the copy makes a .git after the check admitted it.
          mkdirSync(join(path, "src", ".git"));
          return deleteHeldTree({ guard: "no-git-repository", identity, path, reportedPath: copy });
        },
        identity,
        path: copy,
      }),
    );

    expect(order).toEqual(["check", "delete"]);
    expect([refused.code, refused.message]).toEqual([
      "GIT_REPOSITORY_REFUSED",
      `${copy} gained src/.git while it was being deleted, so the delete stopped there; src/.git was kept, what was already deleted stays deleted`,
    ]);
    expect(readdirSync(join(copy, "src")).toSorted()).toEqual([".git", "data.bin"]);
    expect(readdirSync(join(copy, "..")).filter((name) => name.startsWith(".free-disk-"))).toEqual([]);
  });

  it("deletes a .git inside a tree under the none guard, which only the pre-setup copy refuses", () => {
    const copy = cleanCopy();
    mkdirSync(join(copy, "src", ".git"));
    const stats = lstatSync(copy);

    expect(
      unwrap(
        deleteHeldTree({ guard: "none", identity: { dev: stats.dev, ino: stats.ino }, path: copy, reportedPath: copy }),
      ),
    ).toBe(true);
    expect(existsSync(copy)).toBe(false);
  });

  it("removes a copy that stayed clean", () => {
    const copy = cleanCopy();
    const stats = lstatSync(copy);
    const identity = { dev: stats.dev, ino: stats.ino };

    expect(
      unwrap(
        removeBoundTree({
          checkHeld: ({ path }) => checkHeldTree({ guard: "no-git-repository", path, reportedPath: copy }),
          deleteHeld: ({ path }) => deleteHeldTree({ guard: "no-git-repository", identity, path, reportedPath: copy }),
          identity,
          path: copy,
        }),
      ),
    ).toBe(true);
    expect(readdirSync(join(copy, ".."))).toEqual([]);
  });
});
