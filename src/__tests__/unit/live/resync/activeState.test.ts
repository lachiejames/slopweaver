/**
 * Which remembered resync states a monitor judges: the rows that still exist, failing open. Pure membership cases, then
 * the read over the in-memory recipe registers, the definitions imported from a seeded retired directory.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import {
  parseRecipeDefinition,
  RECIPE_DEFINITION_SCHEMA_VERSION,
  type RecipeDefinition,
} from "../../../../live/automation/definition.js";
import { isLiveRecipe, readActiveResyncStates } from "../../../../live/resync/activeState.js";
import type { ResyncState } from "../../../../live/resync/outcome.js";
import type { ResyncStatePort } from "../../../../live/resync/resyncStatePort.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";
import { memoryResyncStatePort } from "../../../recipeStore/resyncStateFake.js";

const row = ({ recipeId }: { readonly recipeId: string }): Record<string, unknown> => ({
  cadence: "0 10 * * 1-5",
  destination: { kind: "slack" },
  effect: "read-write",
  kind: "alert-summary",
  params: {},
  recipeId,
  schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
});

const definition = ({ recipeId }: { readonly recipeId: string }): RecipeDefinition =>
  unwrap(parseRecipeDefinition({ value: row({ recipeId }) }));

const walled = ({ recipeId }: { readonly recipeId: string }): ResyncState => ({
  blocker: null,
  lastAttempt: {
    afterClock: null,
    beforeClock: null,
    exitCode: 4,
    finishedAtIso: "2026-10-08T00:01:00.000Z",
    outcome: "failed",
    problems: [],
    recipeId,
    signInWall: "https://go.xero.com",
    startedAtIso: "2026-10-08T00:00:00.000Z",
  },
  lastSuccessAtIso: null,
  recipeId,
});

describe("isLiveRecipe", () => {
  const live = [definition({ recipeId: "resync-atlas-trelica" })];

  it("keeps a row a parsed definition names, whatever file it sits in", () => {
    expect(
      isLiveRecipe({
        definitions: live,
        directoryUnreadable: false,
        recipeId: "resync-atlas-trelica",
        rejectedFiles: [],
      }),
    ).toBe(true);
  });

  it("drops a row no definition names — a retired row", () => {
    expect(
      isLiveRecipe({ definitions: live, directoryUnreadable: false, recipeId: "resync-atlas-xero", rejectedFiles: [] }),
    ).toBe(false);
  });

  it("keeps every row while any definition file would not parse, whatever that file is named", () => {
    expect(
      isLiveRecipe({
        definitions: live,
        directoryUnreadable: false,
        recipeId: "resync-atlas-xero",
        rejectedFiles: ["zz-copy.json"],
      }),
    ).toBe(true);
  });

  it("keeps every row when the definitions directory would not list", () => {
    expect(
      isLiveRecipe({ definitions: [], directoryUnreadable: true, recipeId: "resync-atlas-xero", rejectedFiles: [] }),
    ).toBe(true);
  });
});

describe("readActiveResyncStates", () => {
  let home = "";
  let resyncState: ResyncStatePort;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "active-state-"));
    resyncState = memoryResyncStatePort();
    unwrap(
      await resyncState.write({
        expectedRevision: undefined,
        home,
        state: walled({ recipeId: "resync-atlas-trelica" }),
      }),
    );
    unwrap(
      await resyncState.write({ expectedRevision: undefined, home, state: walled({ recipeId: "resync-atlas-xero" }) }),
    );
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  /** Seed one retired definition file, imported into the definitions register on its first read. */
  function definitionFile({ name, value }: { name: string; value: unknown }): void {
    const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), JSON.stringify(value));
  }

  it("reads the states of rows that still exist and leaves a retired row's last wall behind", async () => {
    definitionFile({ name: "resync-atlas-trelica.json", value: row({ recipeId: "resync-atlas-trelica" }) });

    const read = await readActiveResyncStates({ definitions: memoryRecipeDefinitionPort(), home, resyncState });

    expect([...read.states.keys()]).toEqual(["resync-atlas-trelica"]);
    expect(read.definitionProblem).toBe(null);
    expect(read.isLive({ recipeId: "resync-atlas-xero" })).toBe(false);
  });

  it("keeps every state, and names the row, when a definition would not parse", async () => {
    definitionFile({ name: "resync-atlas-trelica.json", value: row({ recipeId: "resync-atlas-trelica" }) });
    definitionFile({ name: "zz-copy.json", value: { recipeId: "resync-atlas-xero" } });

    const read = await readActiveResyncStates({ definitions: memoryRecipeDefinitionPort(), home, resyncState });

    expect([...read.states.keys()].toSorted()).toEqual(["resync-atlas-trelica", "resync-atlas-xero"]);
    expect(read.definitionProblem).toContain("would not parse and may name any row");
    expect(read.isLive({ recipeId: "resync-atlas-xero" })).toBe(true);
  });

  it("keeps every state, and says why, when the definitions register cannot be read", async () => {
    const register = memoryRecipeDefinitionRegister();
    register.failNext({ code: "storeUnavailable" });

    const read = await readActiveResyncStates({
      definitions: memoryRecipeDefinitionPort({ register }),
      home,
      resyncState,
    });

    expect([...read.states.keys()].toSorted()).toEqual(["resync-atlas-trelica", "resync-atlas-xero"]);
    expect(read.definitionProblem).toContain("the store could not");
    expect(read.isLive({ recipeId: "resync-atlas-xero" })).toBe(true);
  });

  it("keeps nothing when the definitions register is readable and empty — the store's own answer", async () => {
    const read = await readActiveResyncStates({ definitions: memoryRecipeDefinitionPort(), home, resyncState });

    expect(read.states.size).toBe(0);
    expect(read.definitionProblem).toBe(null);
  });
});
