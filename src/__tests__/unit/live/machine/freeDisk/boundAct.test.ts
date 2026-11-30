/**
 * The two identity-bound acts over a throwaway directory: each acts on the object the plan captured, and a name
 * that now holds a different object is refused as `PLAN_CHANGED` with that object put back exactly where it was.
 * A removal's held check runs on the moved tree, and a refused tree is put back, or left held, never deleted.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "../../../../../lib/result.js";
import {
  type HeldTreeCheck,
  type HeldTreeDelete,
  moveBoundToTrash,
  removeBoundTree,
  restoreMoved,
} from "../../../../../live/machine/freeDisk/boundAct.js";
import { FreeDiskErrors } from "../../../../../live/machine/freeDisk/errors.js";
import type { PathIdentity } from "../../../../../live/machine/freeDisk/types.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bound-act-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

/** A directory holding one file, and the identity a plan would have captured for it. */
function planned({ name }: { name: string }): { path: string; identity: PathIdentity } {
  const path = join(root, name);
  mkdirSync(path);
  writeFileSync(join(path, "f.bin"), "x");
  const stats = lstatSync(path);
  return { identity: { dev: stats.dev, ino: stats.ino }, path };
}

/** A held check that admits every tree. */
const admitAll: HeldTreeCheck = () => ok(true);

/** A held delete that removes the whole tree. */
const deleteAll: HeldTreeDelete = ({ path }) => {
  rmSync(path, { recursive: true });
  return ok(true);
};

/** A held check that refuses every tree as a git repository, naming `path`. */
function refuseAs({ path }: { path: string }): HeldTreeCheck {
  return () => err(FreeDiskErrors.gitRepositoryRefused({ path }));
}

describe("removeBoundTree", () => {
  it("removes the planned tree and leaves no holding directory behind", () => {
    const target = planned({ name: "pip" });

    expect(unwrap(removeBoundTree({ ...target, checkHeld: admitAll, deleteHeld: deleteAll }))).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });

  it("puts what a stopped delete left back at the tree's own name, and returns the delete's failure", () => {
    const target = planned({ name: "copy" });
    writeFileSync(join(target.path, "kept.bin"), "y");
    const stopped = FreeDiskErrors.gitFoundWhileDeleting({ found: ".git", path: target.path });
    const deleteOneThenStop: HeldTreeDelete = ({ path }) => {
      rmSync(join(path, "f.bin"));
      return err(stopped);
    };

    const failed = unwrapErr(removeBoundTree({ ...target, checkHeld: admitAll, deleteHeld: deleteOneThenStop }));

    expect(failed).toEqual(stopped);
    expect([readdirSync(target.path), readdirSync(root)]).toEqual([["kept.bin"], ["copy"]]);
  });

  it("runs the held check on the moved tree inside its holding directory, after the old name is gone", () => {
    const target = planned({ name: "copy" });
    const seen: { path: string; oldNameExists: boolean; holding: string; contents: readonly string[] }[] = [];
    const record: HeldTreeCheck = ({ path }) => {
      seen.push({
        contents: readdirSync(path),
        holding: basename(dirname(path)),
        oldNameExists: existsSync(target.path),
        path,
      });
      return ok(true);
    };

    expect(unwrap(removeBoundTree({ ...target, checkHeld: record, deleteHeld: deleteAll }))).toBe(true);

    expect(seen.map((call) => [basename(call.path), call.oldNameExists, call.contents])).toEqual([
      ["copy", false, ["f.bin"]],
    ]);
    expect(seen[0]!.holding.startsWith(".free-disk-")).toBe(true);
  });

  it("puts a refused tree back at its own name with its contents, and returns the check's refusal", () => {
    const target = planned({ name: "copy" });

    const refused = unwrapErr(
      removeBoundTree({ ...target, checkHeld: refuseAs({ path: target.path }), deleteHeld: deleteAll }),
    );

    expect([refused.code, refused.message]).toEqual([
      "GIT_REPOSITORY_REFUSED",
      `${target.path} is, holds or sits inside a git repository, so it is not the pre-setup copy the owner ruled deletable`,
    ]);
    expect([readFileSync(join(target.path, "f.bin"), "utf8"), readdirSync(root)]).toEqual(["x", ["copy"]]);
  });

  it("leaves a refused tree held, deleting nothing, when something new took its old name", () => {
    const target = planned({ name: "copy" });
    let heldAt = "";
    const recreateThenRefuse: HeldTreeCheck = ({ path }) => {
      heldAt = path;
      mkdirSync(target.path);
      return err(FreeDiskErrors.gitRepositoryRefused({ path: target.path }));
    };

    const failed = unwrapErr(removeBoundTree({ ...target, checkHeld: recreateThenRefuse, deleteHeld: deleteAll }));

    expect([failed.code, failed.message]).toEqual([
      "APPLY_FAILED",
      `could not act on ${heldAt}: ${target.path} is, holds or sits inside a git repository, so it is not the pre-setup copy the owner ruled deletable; it stays at ${heldAt}, since something already stands at ${target.path}`,
    ]);
    expect([readFileSync(join(heldAt, "f.bin"), "utf8"), readdirSync(target.path)]).toEqual(["x", []]);
  });

  it("refuses a name that now holds a different directory, and puts that directory back", () => {
    const target = planned({ name: "pip" });
    const other = planned({ name: "other" });

    const refused = unwrapErr(
      removeBoundTree({ checkHeld: admitAll, deleteHeld: deleteAll, identity: other.identity, path: target.path }),
    );

    expect([refused.code, refused.message]).toEqual([
      "PLAN_CHANGED",
      `${target.path} changed since the plan read it (a different object took its name before the act); nothing further was touched`,
    ]);
    expect([existsSync(join(target.path, "f.bin")), readdirSync(root).toSorted()]).toEqual([true, ["other", "pip"]]);
  });
});

describe("moveBoundToTrash", () => {
  it("moves the planned bundle to its destination", () => {
    const source = planned({ name: "Example.app" });
    mkdirSync(join(root, "Trash"));
    const destination = join(root, "Trash", "Example.app");

    expect(unwrap(moveBoundToTrash({ destination, identity: source.identity, source: source.path }))).toBe(true);
    expect([existsSync(source.path), existsSync(join(destination, "f.bin"))]).toEqual([false, true]);
  });

  it("refuses a bundle name that now holds a different object, and moves it back", () => {
    const source = planned({ name: "Example.app" });
    const other = planned({ name: "other" });
    mkdirSync(join(root, "Trash"));
    const destination = join(root, "Trash", "Example.app");

    const refused = unwrapErr(moveBoundToTrash({ destination, identity: other.identity, source: source.path }));

    expect([refused.code, refused.message]).toEqual([
      "PLAN_CHANGED",
      `${source.path} changed since the plan read it (a different object took its name before the act); nothing further was touched`,
    ]);
    expect([existsSync(join(source.path, "f.bin")), existsSync(destination)]).toEqual([true, false]);
  });
});

describe("restoreMoved", () => {
  it("leaves a second writer's file at the old name untouched, and names where the moved object stays", () => {
    const movedPath = join(root, "moved");
    const oldPath = join(root, "old");
    writeFileSync(movedPath, "moved object");
    writeFileSync(oldPath, "second writer");
    const failure = FreeDiskErrors.planChanged({
      path: oldPath,
      what: "a different object took its name before the act",
    });

    const stayed = unwrapErr(restoreMoved({ failure, movedPath, oldPath }));

    expect([stayed.code, stayed.message]).toEqual([
      "APPLY_FAILED",
      `could not act on ${movedPath}: ${oldPath} changed since the plan read it (a different object took its name before the act); nothing further was touched; it stays at ${movedPath}, since something already stands at ${oldPath}`,
    ]);
    expect([readFileSync(oldPath, "utf8"), readFileSync(movedPath, "utf8")]).toEqual(["second writer", "moved object"]);
  });

  it("leaves an empty directory at the old name in place rather than renaming a directory over it", () => {
    const movedPath = join(root, "moved");
    const oldPath = join(root, "old");
    mkdirSync(movedPath);
    writeFileSync(join(movedPath, "f.bin"), "x");
    mkdirSync(oldPath);
    const failure = FreeDiskErrors.planChanged({
      path: oldPath,
      what: "a different object took its name before the act",
    });

    const stayed = unwrapErr(restoreMoved({ failure, movedPath, oldPath }));

    expect(stayed.code).toBe("APPLY_FAILED");
    expect([readdirSync(oldPath), readFileSync(join(movedPath, "f.bin"), "utf8")]).toEqual([[], "x"]);
  });

  it("puts the moved object back when the old name is free", () => {
    const movedPath = join(root, "moved");
    const oldPath = join(root, "old");
    writeFileSync(movedPath, "moved object");
    const failure = FreeDiskErrors.planChanged({
      path: oldPath,
      what: "a different object took its name before the act",
    });

    expect(unwrap(restoreMoved({ failure, movedPath, oldPath }))).toBe(true);
    expect([readFileSync(oldPath, "utf8"), existsSync(movedPath)]).toEqual(["moved object", false]);
  });
});
