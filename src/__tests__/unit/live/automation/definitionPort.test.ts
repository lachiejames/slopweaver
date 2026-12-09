/**
 * The recipe definitions port over the in-memory register: the one-time import of the retired directory (once, and
 * never again), the refusals a store outage and an ambiguous directory are, and the compare-and-set writes that are
 * never retried.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";
import { dailyRow, writeRecipeDefinitions } from "./recipeHome.js";

const homes: string[] = [];

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

/** A fresh throwaway home. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "defport-"));
  homes.push(home);
  return home;
}

/** Write one raw file into the home's retired definitions directory. */
function writeRawFile({ home, file, text }: { home: string; file: string; text: string }): void {
  const directory = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), text, "utf8");
}

describe("recipeDefinitionPort — the one-time import", () => {
  it("imports the retired directory once, keyed by recipe id, and ignores a later edit to it", async () => {
    const home = freshHome();
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "alpha" }), dailyRow({ recipeId: "beta" })] });
    const port = memoryRecipeDefinitionPort();

    const first = unwrap(await port.list({ home }));
    writeRecipeDefinitions({ home, rows: [dailyRow({ cadence: "0 1 * * *", recipeId: "alpha" })] });
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "gamma" })] });
    const second = unwrap(await port.list({ home }));

    expect(first.definitions.map((row) => row.definition.recipeId)).toEqual(["alpha", "beta"]);
    expect(second.definitions.map((row) => [row.definition.recipeId, row.definition.cadence])).toEqual([
      ["alpha", "30 9 * * *"],
      ["beta", "30 9 * * *"],
    ]);
  });

  it("keys a misnamed file by the recipe id it carries", async () => {
    const home = freshHome();
    writeRawFile({ file: "zz-copy.json", home, text: JSON.stringify(dailyRow({ recipeId: "alpha" })) });
    const port = memoryRecipeDefinitionPort();

    const row = unwrap(await port.get({ home, recipeId: "alpha" }));

    expect(row!.recipeId).toBe("alpha");
    expect(unwrap(row!.definition).recipeId).toBe("alpha");
  });

  it("refuses the whole import when two files claim one recipe id, naming both", async () => {
    const home = freshHome();
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "alpha" })] });
    writeRawFile({ file: "zz-copy.json", home, text: JSON.stringify(dailyRow({ recipeId: "alpha" })) });
    const port = memoryRecipeDefinitionPort();

    const listed = await port.list({ home });

    expect(listed.isErr()).toBe(true);
    expect(unwrapErr(listed).code).toBe("RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS");
    expect(unwrapErr(listed).message).toContain("alpha.json, zz-copy.json");
  });

  it("refuses the import naming a file that is not JSON", async () => {
    const home = freshHome();
    writeRawFile({ file: "broken.json", home, text: "{ not json" });
    const port = memoryRecipeDefinitionPort();

    const listed = await port.list({ home });

    expect(unwrapErr(listed).code).toBe("RECIPE_DEFINITIONS_IMPORT_UNREADABLE");
    expect(unwrapErr(listed).message).toContain("broken.json");
  });

  it("imports a row the parser rejects as-is and lists it rejected beside the readable rows", async () => {
    const home = freshHome();
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "alpha" })] });
    writeRawFile({ file: "odd.json", home, text: JSON.stringify({ kind: "retired-kind", recipeId: "odd" }) });
    const port = memoryRecipeDefinitionPort();

    const listed = unwrap(await port.list({ home }));

    expect(listed.definitions.map((row) => row.definition.recipeId)).toEqual(["alpha"]);
    expect(listed.rejected.map((row) => row.file)).toEqual(["odd.json"]);
  });

  it("stamps an imported row with its file's modification time", async () => {
    const home = freshHome();
    const directory = writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "alpha" })] });
    const written = new Date("2026-03-04T05:06:07.000Z");
    utimesSync(join(directory, "alpha.json"), written, written);
    const port = memoryRecipeDefinitionPort();

    const row = unwrap(await port.get({ home, recipeId: "alpha" }));

    expect(row!.updatedAt.toISOString()).toBe("2026-03-04T05:06:07.000Z");
  });
});

describe("recipeDefinitionPort — refusals", () => {
  it("answers a store outage with the typed refusal and never reads the retired directory", async () => {
    const home = freshHome();
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "different" })] });
    const register = memoryRecipeDefinitionRegister();
    const port = memoryRecipeDefinitionPort({ register });
    register.failNext({ code: "storeUnavailable" });

    const listed = await port.list({ home });

    expect(unwrapErr(listed).code).toBe("RECIPE_DEFINITIONS_STORE_UNAVAILABLE");
    expect(register.store.marker).toBe(undefined);
    expect(register.store.rows.size).toBe(0);
  });

  it("returns a revision conflict once, and never retries the write", async () => {
    const home = freshHome();
    const register = memoryRecipeDefinitionRegister();
    const port = memoryRecipeDefinitionPort({ register });
    const created = unwrap(await port.create({ document: dailyRow({ recipeId: "alpha" }), home, recipeId: "alpha" }));
    const writesBefore = register.store.writes;
    register.failNext({ code: "revisionConflict" });

    const replaced = await port.replace({
      document: dailyRow({ cadence: "0 1 * * *", recipeId: "alpha" }),
      expectedRevision: created.revision,
      home,
      recipeId: "alpha",
    });

    expect(unwrapErr(replaced).code).toBe("RECIPE_DEFINITION_REVISION_CONFLICT");
    expect(register.store.writes - writesBefore).toBe(1);
    expect(unwrap(unwrap(await port.get({ home, recipeId: "alpha" }))!.definition).cadence).toBe("30 9 * * *");
  });

  it("refuses a create over a recipe id already taken", async () => {
    const home = freshHome();
    const port = memoryRecipeDefinitionPort();
    unwrap(await port.create({ document: dailyRow({ recipeId: "alpha" }), home, recipeId: "alpha" }));

    const again = await port.create({ document: dailyRow({ recipeId: "alpha" }), home, recipeId: "alpha" });

    expect(unwrapErr(again).code).toBe("RECIPE_DEFINITION_ALREADY_EXISTS");
  });

  it("refuses to write a document naming another recipe than its key", async () => {
    const home = freshHome();
    const port = memoryRecipeDefinitionPort();

    const created = await port.create({ document: dailyRow({ recipeId: "beta" }), home, recipeId: "alpha" });

    expect(unwrapErr(created).code).toBe("RECIPE_DEFINITION_INVALID");
  });

  it("removes a row only at the revision the caller read", async () => {
    const home = freshHome();
    const port = memoryRecipeDefinitionPort();
    const created = unwrap(await port.create({ document: dailyRow({ recipeId: "alpha" }), home, recipeId: "alpha" }));

    const stale = await port.remove({ expectedRevision: created.revision + 1, home, recipeId: "alpha" });
    const removed = await port.remove({ expectedRevision: created.revision, home, recipeId: "alpha" });

    expect(unwrapErr(stale).code).toBe("RECIPE_DEFINITION_REVISION_CONFLICT");
    expect(removed.isOk()).toBe(true);
    expect(unwrap(await port.get({ home, recipeId: "alpha" }))).toBe(undefined);
  });
});
