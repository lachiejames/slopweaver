/**
 * Which definition row `automation retire` looks for under the lock, and what it does with it once the registry
 * records the retirement — over the definitions port and its in-memory register, seeded from a throwaway home's
 * retired files.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { definitionTarget, settleDefinition } from "../../../../../cli/commands/automation/retireDefinitionFile.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { memoryRecipeDefinitionPort } from "../../../../recipeStore/definitionFake.js";
import { memoryResyncOwnedPort } from "../../../../recipeStore/resyncOwnedFake.js";
import { dailyRow } from "../../../live/automation/recipeHome.js";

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
  it("refuses a standing row the parser rejects, so it is never deleted unread", async () => {
    writeFileSync(
      join(store, "thread-chase-daily.json"),
      JSON.stringify({ kind: "retired-kind", recipeId: "thread-chase-daily" }),
    );
    const target = await definitionTarget({
      definitions: memoryRecipeDefinitionPort(),
      home,
      recipeId: "thread-chase-daily",
    });
    expect(unwrapErr(target)).toContain("thread-chase-daily.json");
  });

  it("looks for nothing at a managed resync id, which is settled after the write", async () => {
    writeFileSync(join(store, "resync-atlas-airtable.json"), JSON.stringify({ recipeId: "resync-atlas-airtable" }));
    const target = await definitionTarget({
      definitions: memoryRecipeDefinitionPort(),
      home,
      recipeId: "resync-atlas-airtable",
    });
    expect(unwrap(target)).toBe(null);
  });

  it("finds a parsed standing row with the revision its removal is pinned to", async () => {
    writeFileSync(join(store, "thread-chase-daily.json"), JSON.stringify(dailyRow({ recipeId: "thread-chase-daily" })));
    const target = await definitionTarget({
      definitions: memoryRecipeDefinitionPort(),
      home,
      recipeId: "thread-chase-daily",
    });
    expect(unwrap(target)).toEqual({ file: "thread-chase-daily.json", revision: 1 });
  });
});

describe("settleDefinition", () => {
  it("removes the standing row it was handed", async () => {
    writeFileSync(join(store, "thread-chase-daily.json"), JSON.stringify(dailyRow({ recipeId: "thread-chase-daily" })));
    const definitions = memoryRecipeDefinitionPort();
    const standing = unwrap(await definitionTarget({ definitions, home, recipeId: "thread-chase-daily" }));
    const line = unwrap(
      await settleDefinition({
        definitions,
        home,
        recipeId: "thread-chase-daily",
        resyncOwned: memoryResyncOwnedPort(),
        standing,
      }),
    );
    expect(line).toBe("removed thread-chase-daily.json; a firing already running is not cancelled");
    expect(unwrap(await definitions.get({ home, recipeId: "thread-chase-daily" }))).toBe(undefined);
  });

  it("refuses to remove a row edited since it was found, and never retries", async () => {
    writeFileSync(join(store, "thread-chase-daily.json"), JSON.stringify(dailyRow({ recipeId: "thread-chase-daily" })));
    const definitions = memoryRecipeDefinitionPort();
    const standing = unwrap(await definitionTarget({ definitions, home, recipeId: "thread-chase-daily" }));
    unwrap(
      await definitions.replace({
        document: dailyRow({ cadence: "0 1 * * *", recipeId: "thread-chase-daily" }),
        expectedRevision: 1,
        home,
        recipeId: "thread-chase-daily",
      }),
    );
    const settled = await settleDefinition({
      definitions,
      home,
      recipeId: "thread-chase-daily",
      resyncOwned: memoryResyncOwnedPort(),
      standing,
    });
    expect(unwrapErr(settled)).toContain("moved under this write (expected revision 1)");
  });

  it("says a standing row had no definition when none was found under the lock", async () => {
    const settled = await settleDefinition({
      definitions: memoryRecipeDefinitionPort(),
      home,
      recipeId: "thread-chase-daily",
      resyncOwned: memoryResyncOwnedPort(),
      standing: null,
    });
    expect(unwrap(settled)).toBe("thread-chase-daily had no definition on this install");
  });
});
