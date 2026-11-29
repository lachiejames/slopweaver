/**
 * Which definition file `automation retire` looks for under the lock, and what it does with it once the registry
 * records the retirement — over a throwaway home's real definition store.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { definitionTarget, settleDefinition } from "../../../../../cli/commands/automation/retireDefinitionFile.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../stateHome.js";

let home = "";
let store = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "retire-definition-"));
  store = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(store, { recursive: true });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("definitionTarget", () => {
  it("refuses a standing row whose file the parser rejects, so it is never deleted unread", () => {
    writeFileSync(join(store, "thread-chase-daily.json"), "{ not json");
    expect(unwrapErr(definitionTarget({ home, recipeId: "thread-chase-daily" }))).toContain("thread-chase-daily.json");
  });

  it("looks for nothing at a managed resync id, even an unparseable file, which is settled after the write", () => {
    writeFileSync(join(store, "resync-atlas-airtable.json"), "{ not json");
    expect(unwrap(definitionTarget({ home, recipeId: "resync-atlas-airtable" }))).toBe(null);
  });
});

describe("settleDefinition", () => {
  it("removes the standing row's file it was handed", () => {
    writeFileSync(join(store, "thread-chase-daily.json"), "{}");
    const line = unwrap(
      settleDefinition({ home, recipeId: "thread-chase-daily", standingFile: "thread-chase-daily.json" }),
    );
    expect(line).toBe("removed thread-chase-daily.json; a firing already running is not cancelled");
    expect(existsSync(join(store, "thread-chase-daily.json"))).toBe(false);
  });

  it("says a standing row had no file when none was found under the lock", () => {
    expect(unwrap(settleDefinition({ home, recipeId: "thread-chase-daily", standingFile: null }))).toBe(
      "thread-chase-daily had no definition file on this install",
    );
  });
});
