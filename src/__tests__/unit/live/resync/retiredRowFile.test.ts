/**
 * What `automation retire` does with the row at a retired managed resync id: removes it only when this install's
 * registrar recorded writing it, releasing that ownership, and leaves anything else where it stands — over the
 * definitions and resync-ownership registers' in-memory stores, seeded through their real one-time import.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import type { RecipeStorePorts } from "../../../../live/automation/ports.js";
import { buildResyncPolicies } from "../../../../live/resync/policy.js";
import { resyncDefinitionFor } from "../../../../live/resync/registrationPlan.js";
import { settleRetiredResyncFile } from "../../../../live/resync/retiredRowFile.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeStorePorts } from "../../../recipeStorePortsFake.js";

const FOUR_HOURS = 4 * 60 * 60 * 1000;

const airtable = buildResyncPolicies({
  atlases: [
    { platform: "airtable", resyncCommand: "slopweaver atlas airtable sync", seated: true, windowMs: FOUR_HOURS },
  ],
  corpus: [],
}).policies[0]!;

const RECIPE = "resync-atlas-airtable";

const homes: string[] = [];

/** A throwaway home, a fresh store, and the RETIRED paths a case seeds before the first read imports them. */
const sandbox = (): { home: string; file: string; ownedPath: string; store: RecipeStorePorts } => {
  const home = mkdtempSync(join(tmpdir(), "retired-row-file-"));
  homes.push(home);
  const paths = stateHomePaths({ home }).live.recipe;
  mkdirSync(paths.definitionsDir, { recursive: true });
  return {
    file: join(paths.definitionsDir, `${RECIPE}.json`),
    home,
    ownedPath: paths.resyncOwnedJson,
    store: memoryRecipeStorePorts(),
  };
};

/** Record the ids a registrar pass owns, as the ownership register holds them. */
async function own({ box, recipeIds }: { box: ReturnType<typeof sandbox>; recipeIds: string[] }): Promise<void> {
  unwrap(await box.store.resyncOwned.replace({ expectedRevision: undefined, home: box.home, recipeIds }));
}

/** The owned ids the register holds now. */
async function owned({ box }: { box: ReturnType<typeof sandbox> }): Promise<readonly string[]> {
  return unwrap(await box.store.resyncOwned.read({ home: box.home })).recipeIds;
}

/** Settle the retired id over the box's store. */
async function settle({ box }: { box: ReturnType<typeof sandbox> }): ReturnType<typeof settleRetiredResyncFile> {
  return settleRetiredResyncFile({
    definitions: box.store.definitions,
    home: box.home,
    recipeId: RECIPE,
    resyncOwned: box.store.resyncOwned,
  });
}

/** The stored row's document, or `undefined` when the register holds none. */
async function storedRow({ box }: { box: ReturnType<typeof sandbox> }): Promise<unknown> {
  return unwrap(await box.store.definitions.get({ home: box.home, recipeId: RECIPE }))?.document;
}

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

describe("settleRetiredResyncFile", () => {
  it("removes a row the registrar recorded writing, and releases only that id's ownership", async () => {
    const box = sandbox();
    writeFileSync(box.file, JSON.stringify(resyncDefinitionFor({ policy: airtable })));
    await own({ box, recipeIds: [RECIPE, "resync-atlas-clerk"] });

    const settled = unwrap(await settle({ box }));

    expect(settled).toEqual({ file: `${RECIPE}.json`, kind: "removed" });
    expect(await storedRow({ box })).toBe(undefined);
    expect(await owned({ box })).toEqual(["resync-atlas-clerk"]);
  });

  // The defect a review found: `retire` removed whatever file stood at a managed id, owned or not, so a row somebody
  // wrote by hand under the prefix was deleted by the very retirement that promises never to delete one.
  it("leaves a row no pass recorded writing, even one identical to what the registrar would write", async () => {
    const box = sandbox();
    const row = resyncDefinitionFor({ policy: airtable });
    writeFileSync(box.file, JSON.stringify(row));

    const settled = unwrap(await settle({ box }));

    expect(settled).toEqual({
      kind: "left",
      why: `no \`register-resyncs\` pass on this install recorded writing ${RECIPE}.json, so it is somebody's row — left in place`,
    });
    expect(await storedRow({ box })).toEqual(JSON.parse(JSON.stringify(row)));
  });

  it("leaves a row the parser refuses, even at an owned id", async () => {
    const box = sandbox();
    const refused = { recipeId: RECIPE };
    writeFileSync(box.file, JSON.stringify(refused));
    await own({ box, recipeIds: [RECIPE] });

    const settled = unwrap(await settle({ box }));

    expect(settled.kind).toBe("left");
    expect(await storedRow({ box })).toEqual(refused);
    expect(await owned({ box })).toEqual([RECIPE]);
  });

  // A malformed ownership record read as owning nothing, so the line called a row the registrar may well have written
  // somebody's row. It is still left, and the record is not rewritten, but the line now says which record failed.
  it("leaves the row and says the ownership record could not be read, rather than calling the row somebody's", async () => {
    const box = sandbox();
    const row = resyncDefinitionFor({ policy: airtable });
    writeFileSync(box.file, JSON.stringify(row));
    writeFileSync(box.ownedPath, "{ not json");

    const settled = unwrap(await settle({ box }));

    expect(settled.kind).toBe("left");
    const { why } = settled as { readonly why: string };
    expect(why).toContain("the ownership record could not be read (");
    expect(why).toContain(`whether \`register-resyncs\` wrote ${RECIPE}.json is unknown — left in place`);
    expect(why).not.toContain("somebody's row");
    expect(await storedRow({ box })).toEqual(JSON.parse(JSON.stringify(row)));
    expect(readFileSync(box.ownedPath, "utf8")).toBe("{ not json");
  });

  it("releases an owned id whose row is already gone, so a repeat retirement converges", async () => {
    const box = sandbox();
    await own({ box, recipeIds: [RECIPE] });

    const settled = unwrap(await settle({ box }));

    expect(settled).toEqual({ kind: "absent" });
    expect(await owned({ box })).toEqual([]);
  });
});
