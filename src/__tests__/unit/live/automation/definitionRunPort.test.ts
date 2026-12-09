/**
 * The definition-runs port over the store (`live/automation/definitionRunPort.ts`): the retired
 * `live/recipe/definition-runs.json` imported once and never read again, an outage that refuses without touching
 * that file, and a compare-and-set that loses to another writer refusing ONCE and never retrying. Over the REAL
 * port and register orchestration with an in-memory store; the conflict is a plain wrapper seam over the real
 * register, never a mock.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  DEFINITION_RUNS_STORE_SOURCE,
  definitionRunDomainSeams,
  definitionRunPortOver,
} from "../../../../live/automation/definitionRunPort.js";
import {
  RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
  type RecipeDefinitionRunsDocument,
} from "../../../../live/automation/definitionRunStore.js";
import { RecipeErrors } from "../../../../live/automation/errors.js";
import { recipeStoreErrors } from "../../../../live/automation/storeErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { singletonRegister } from "../../../../store/singletonRegister.js";
import { memoryDefinitionRunPort, unavailableDefinitionRunPort } from "../../../recipeStore/definitionRunFake.js";
import {
  FIXTURE_OUTAGE_REASON,
  memorySingletonRegisterSeams,
  memorySingletonStore,
} from "../../../singletonRegisterFixture.js";

const homes: string[] = [];

/** One throwaway home, removed after the test that minted it. */
function sandbox(): string {
  const home = mkdtempSync(join(tmpdir(), "runs-port-"));
  homes.push(home);
  return home;
}

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

const AT = "2026-09-15T08:00:00.000Z";

const RUN = { exitCode: 0, lastRunAtIso: "2026-09-08T12:00:00.000Z", watermarkIso: "2026-09-08T12:00:00.000Z" };

/** Write the retired runs file under `home`, holding one row's run. */
function retiredRuns({ home, recipeId }: { home: string; recipeId: string }): string {
  const path = stateHomePaths({ home }).live.recipe.definitionRunsJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ runs: { [recipeId]: RUN }, schemaVersion: 1 }), "utf8");
  return path;
}

describe("definitionRunPort — the one-time import", () => {
  it("imports the retired file once, and ignores a later change to it", async () => {
    const home = sandbox();
    const path = retiredRuns({ home, recipeId: "imported" });
    const port = memoryDefinitionRunPort();
    expect(Object.keys(unwrap(await port.read({ home })))).toEqual(["imported"]);
    writeFileSync(path, JSON.stringify({ runs: { changed: RUN }, schemaVersion: 1 }), "utf8");
    expect(Object.keys(unwrap(await port.read({ home })))).toEqual(["imported"]);
  });

  it("writes the imported runs through, keeping them beside a new stamp", async () => {
    const home = sandbox();
    retiredRuns({ home, recipeId: "imported" });
    const port = memoryDefinitionRunPort();
    unwrap(await port.record({ home, nowIso: AT, recipeId: "fresh", run: RUN }));
    expect(Object.keys(unwrap(await port.read({ home }))).toSorted()).toEqual(["fresh", "imported"]);
  });
});

describe("definitionRunPort — an outage", () => {
  it("refuses a read with RUNS_STORE_UNAVAILABLE and never serves the retired file", async () => {
    const home = sandbox();
    retiredRuns({ home, recipeId: "on-disk-only" });
    const read = await unavailableDefinitionRunPort().read({ home });
    expect(unwrapErr(read)).toEqual(
      recipeStoreErrors({ register: "definition-runs" }).storeUnavailable({
        doing: "be opened",
        reason: FIXTURE_OUTAGE_REASON,
      }),
    );
    expect(unwrapErr(read).code).toBe("RUNS_STORE_UNAVAILABLE");
  });

  it("refuses a record with RUNS_STORE_UNAVAILABLE and leaves the retired file exactly as it was", async () => {
    const home = sandbox();
    const path = retiredRuns({ home, recipeId: "on-disk-only" });
    const before = readFileSync(path, "utf8");
    const written = await unavailableDefinitionRunPort().record({ home, nowIso: AT, recipeId: "x", run: RUN });
    expect(unwrapErr(written).code).toBe("RUNS_STORE_UNAVAILABLE");
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("definitionRunPort — compare-and-set", () => {
  it("refuses a record whose row moved under it with RUNS_REVISION_CONFLICT, once, never retried", async () => {
    const home = sandbox();
    const store = memorySingletonStore();
    const register = singletonRegister({
      seams: memorySingletonRegisterSeams({ ...definitionRunDomainSeams(), store }),
    });
    let compareAndSets = 0;
    const port = definitionRunPortOver({
      register: {
        ...register,
        compareAndSet: (request) => {
          compareAndSets += 1;
          // Another vintage writes between this record's read and its compare-and-set.
          const current = store.rows.get(home)!;
          store.rows.set(home, { document: current.document, revision: current.revision + 1 });
          return register.compareAndSet(request);
        },
      },
    });
    unwrap(await memoryDefinitionRunPort({ store }).record({ home, nowIso: AT, recipeId: "first", run: RUN }));
    const written = await port.record({ home, nowIso: AT, recipeId: "second", run: RUN });
    expect(unwrapErr(written)).toEqual(
      recipeStoreErrors({ register: "definition-runs" }).revisionConflict({ expectedRevision: 1 }),
    );
    expect(unwrapErr(written).code).toBe("RUNS_REVISION_CONFLICT");
    expect(compareAndSets).toBe(1);
    expect(store.rows.get(home)!.revision).toBe(2);
  });

  it("refuses a record over a stored row it cannot decode, and leaves that row as it was", async () => {
    const home = sandbox();
    const store = memorySingletonStore();
    const corrupt = { runs: { one: { lastRunAtIso: 7 } }, schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION };
    store.rows.set(home, { document: corrupt, revision: 4 });
    const written = await memoryDefinitionRunPort({ store }).record({ home, nowIso: AT, recipeId: "x", run: RUN });
    expect(unwrapErr(written)).toEqual(
      RecipeErrors.runEntryUnreadable({ path: DEFINITION_RUNS_STORE_SOURCE, recipeId: "one" }),
    );
    expect(store.rows.get(home)).toEqual({ document: corrupt, revision: 4 });
  });

  it("creates the row at revision 1 on a first stamp, as a versioned document", async () => {
    const home = sandbox();
    const store = memorySingletonStore();
    unwrap(await memoryDefinitionRunPort({ store }).record({ home, nowIso: AT, recipeId: "first", run: RUN }));
    const row = store.rows.get(home)!;
    expect(row.revision).toBe(1);
    expect(row.document).toEqual({
      runs: { first: { ...RUN, firstSucceededIso: RUN.lastRunAtIso } },
      schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
    } satisfies RecipeDefinitionRunsDocument);
  });
});
