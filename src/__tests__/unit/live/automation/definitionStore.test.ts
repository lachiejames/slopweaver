/**
 * `loadRecipeDefinitions` over the definitions register's in-memory store, seeded through its real one-time import of
 * a temp home's RETIRED definitions directory. Everything is written under an explicit `mkdtempSync` home and removed
 * in `afterEach`, so nothing touches the ambient home.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { err, ok, unwrap } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../../live/automation/definition.js";
import {
  loadRecipeDefinitions,
  type RecipeDefinitionRoster,
  withoutRetiredRows,
} from "../../../../live/automation/definitionStore.js";
import { AutomationRetirementStoreErrors } from "../../../../live/automation/retirementStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";

let home = "";
let directory = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "recipe-defs-"));
  directory = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(directory, { recursive: true });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write one RETIRED definition file, which the register imports on its first read. */
function write({ name, body }: { readonly name: string; readonly body: unknown }): void {
  writeFileSync(join(directory, name), typeof body === "string" ? body : JSON.stringify(body), "utf8");
}

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  cadence: "0 10 * * 1-5",
  destination: { kind: "slack" },
  effect: "read-write",
  kind: "alert-summary",
  params: {},
  recipeId: "knock-alerts",
  schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
  ...over,
});

/** The stored roster over a fresh in-memory register. */
async function load(): Promise<RecipeDefinitionRoster> {
  return unwrap(await loadRecipeDefinitions({ board: null, definitions: memoryRecipeDefinitionPort(), home }));
}

describe("loadRecipeDefinitions", () => {
  it("reads every row in recipe-id order", async () => {
    write({ body: row({ recipeId: "b-recipe" }), name: "b-recipe.json" });
    write({ body: row({ recipeId: "a-recipe" }), name: "a-recipe.json" });

    const roster = await load();

    expect(roster.definitions.map((d) => d.recipeId)).toEqual(["a-recipe", "b-recipe"]);
    expect(roster.definitionFiles).toEqual(["a-recipe.json", "b-recipe.json"]);
    expect(roster.rejected).toEqual([]);
  });

  it("answers an empty roster for a home with no retired directory and an empty store, the ordinary state", async () => {
    rmSync(directory, { force: true, recursive: true });

    const roster = await load();

    expect(roster.definitions).toEqual([]);
    expect(roster.rejected).toEqual([]);
  });

  it("answers an empty roster for an empty retired directory", async () => {
    const roster = await load();

    expect(roster.definitions).toEqual([]);
    expect(roster.rejected).toEqual([]);
  });

  it("refuses, rather than answering an empty roster, when the store will not answer", async () => {
    const register = memoryRecipeDefinitionRegister();
    register.failNext({ code: "storeUnavailable" });

    const roster = await loadRecipeDefinitions({
      board: null,
      definitions: memoryRecipeDefinitionPort({ register }),
      home,
    });

    expect(roster._unsafeUnwrapErr().code).toBe("RECIPE_DEFINITIONS_STORE_UNAVAILABLE");
  });

  it("refuses the whole import, naming the file, when a retired file is not JSON", async () => {
    write({ body: row({ recipeId: "good-one" }), name: "a-good.json" });
    write({ body: "{ this is not json", name: "b-broken.json" });
    const register = memoryRecipeDefinitionRegister();

    const roster = await loadRecipeDefinitions({
      board: null,
      definitions: memoryRecipeDefinitionPort({ register }),
      home,
    });

    expect(roster._unsafeUnwrapErr().code).toBe("RECIPE_DEFINITIONS_IMPORT_UNREADABLE");
    expect(roster._unsafeUnwrapErr().message).toContain("b-broken.json");
    // Refused whole: not even the good file's row was stored ahead of the broken one.
    expect(register.store.rows.size).toBe(0);
  });

  it("keeps every good row when one names an unregistered kind", async () => {
    write({ body: row({ kind: "exfiltrate", recipeId: "bad" }), name: "bad.json" });
    write({ body: row({ recipeId: "fine" }), name: "fine.json" });

    const roster = await load();

    expect(roster.definitions.map((d) => d.recipeId)).toEqual(["fine"]);
    expect(roster.rejected[0]!.error.code).toBe("UNKNOWN_KIND");
    expect(roster.rejected[0]!.file).toBe("bad.json");
  });

  it("rejects a row claiming more effect than its kind allows, and still loads the rest", async () => {
    write({ body: row({ effect: "write", kind: "investigate", recipeId: "overreach" }), name: "overreach.json" });
    write({ body: row({ recipeId: "ok" }), name: "ok.json" });

    const roster = await load();

    expect(roster.definitions.map((d) => d.recipeId)).toEqual(["ok"]);
    expect(roster.rejected[0]!.error.code).toBe("EFFECT_EXCEEDS_KIND");
  });

  it("imports only .json files", async () => {
    write({ body: row({ recipeId: "counted" }), name: "counted.json" });
    write({ body: "notes about the schedule", name: "README.md" });

    const roster = await load();

    expect(roster.definitions.map((d) => d.recipeId)).toEqual(["counted"]);
    expect(roster.rejected).toEqual([]);
  });

  it("refuses the import, naming both files, when two retired files claim one recipe id", async () => {
    write({ body: row({ recipeId: "twice" }), name: "twice.json" });
    write({ body: row({ recipeId: "twice" }), name: "zz-copy.json" });

    const roster = await loadRecipeDefinitions({ board: null, definitions: memoryRecipeDefinitionPort(), home });

    expect(roster._unsafeUnwrapErr().code).toBe("RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS");
    expect(roster._unsafeUnwrapErr().message).toContain("twice.json, zz-copy.json");
  });

  it("resolves onMissed on the way through, per destination", async () => {
    write({ body: row({ recipeId: "slack-one" }), name: "slack-one.json" });
    write({
      body: row({ destination: { kind: "datadog-push" }, kind: "metrics-push", recipeId: "push-one" }),
      name: "push-one.json",
    });

    const roster = await load();

    expect(roster.definitions.map((d) => [d.recipeId, d.onMissed])).toEqual([
      ["push-one", "backfill"],
      ["slack-one", "skip"],
    ]);
  });
});

describe("withoutRetiredRows", () => {
  const retirement = {
    anchor: "talk:acme-turn",
    recipeId: "b-recipe",
    retiredAtIso: "2026-11-03T08:00:00.000Z",
    why: "not this install's",
    words: "turn it off",
  };

  it("takes a retired row out of the runnable rows and rejects it, naming the repeat that removes it", async () => {
    write({ body: row({ recipeId: "a-recipe" }), name: "a-recipe.json" });
    write({ body: row({ recipeId: "b-recipe" }), name: "b-recipe.json" });

    const roster = withoutRetiredRows({
      retirements: ok({ kind: "present", retirements: [retirement], revision: 1 }),
      roster: await load(),
    });

    expect(roster.definitions.map((d) => d.recipeId)).toEqual(["a-recipe"]);
    expect(roster.definitionFiles).toEqual(["a-recipe.json"]);
    expect(roster.rejected.map((r) => r.file)).toEqual(["b-recipe.json"]);
    expect(roster.rejected[0]!.error.message).toContain(
      "b-recipe is retired on this install, so this row is never fired — `slopweaver automation retire b-recipe` again removes it",
    );
  });

  it("fires nothing when the registry will not read, rejecting every row", async () => {
    write({ body: row({ recipeId: "a-recipe" }), name: "a-recipe.json" });

    const roster = withoutRetiredRows({
      retirements: err(AutomationRetirementStoreErrors.malformed({ issues: ["bad"], path: "/h/retirements.json" })),
      roster: await load(),
    });

    expect(roster.definitions).toEqual([]);
    expect(roster.rejected.map((r) => r.file)).toEqual(["a-recipe.json"]);
    expect(roster.rejected[0]!.error.message).toContain("not fired — the automation retirement registry at");
  });

  it("leaves the roster whole with nothing retired", async () => {
    write({ body: row({ recipeId: "a-recipe" }), name: "a-recipe.json" });
    const read = await load();

    const roster = withoutRetiredRows({
      retirements: ok({ kind: "absent", retirements: [], revision: undefined }),
      roster: read,
    });

    expect(roster).toEqual(read);
  });
});
