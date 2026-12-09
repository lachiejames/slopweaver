/**
 * `applyResyncRegistration` over the recipe registers' in-memory stores: what the registrar writes at the moment of
 * writing, judged against the definitions, retirements and ownership registers read under the definition hold lock —
 * never against the plan's earlier read. A row "seeded" here is put straight into the definitions register, exactly as
 * a person's edit or another tool's write would have left it between the plan and the lock.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { parseRecipeDefinition } from "../../../../live/automation/definition.js";
import type { RecipeStorePorts } from "../../../../live/automation/ports.js";
import { writeAutomationRetirements } from "../../../../live/automation/retirementStore.js";
import { buildResyncPolicies } from "../../../../live/resync/policy.js";
import {
  planResyncRegistration,
  type RegistrationPlan,
  resyncDefinitionFor,
} from "../../../../live/resync/registrationPlan.js";
import { applyResyncRegistration } from "../../../../live/resync/registrationStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeStorePorts } from "../../../recipeStorePortsFake.js";

const HOUR = 60 * 60 * 1000;

const airtable = buildResyncPolicies({
  atlases: [
    { platform: "airtable", resyncCommand: "slopweaver atlas airtable sync", seated: true, windowMs: 4 * HOUR },
  ],
  corpus: [],
}).policies[0]!;

const homes: string[] = [];

/** One test's throwaway home, clock and fresh store. */
interface Box {
  readonly home: string;
  readonly nowIso: string;
  readonly store: RecipeStorePorts;
}

/** A throwaway home and an empty store, removed after each test. */
const sandbox = (): Box => {
  const home = mkdtempSync(join(tmpdir(), "resync-store-"));
  homes.push(home);
  return { home, nowIso: "2026-09-29T16:00:00.000Z", store: memoryRecipeStorePorts() };
};

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

const createPlan: RegistrationPlan = {
  changes: [
    {
      action: "create",
      definition: resyncDefinitionFor({ policy: airtable }),
      reason: null,
      recipeId: airtable.recipeId,
    },
  ],
  retiredOnInstall: [],
};

const updatePlan: RegistrationPlan = {
  changes: [
    {
      action: "update",
      definition: resyncDefinitionFor({ policy: airtable }),
      reason: null,
      recipeId: airtable.recipeId,
    },
  ],
  retiredOnInstall: [],
};

/** An adoption verdict carrying the row as the plan reads it: the definition store's parser over the document. */
const adoptionPlan = ({ document }: { document: unknown }): RegistrationPlan => ({
  changes: [
    {
      action: "unchanged",
      definition: unwrap(parseRecipeDefinition({ value: document })),
      reason: null,
      recipeId: airtable.recipeId,
    },
  ],
  retiredOnInstall: [],
});

const delistPlan: RegistrationPlan = {
  changes: [{ action: "delist", definition: null, reason: null, recipeId: airtable.recipeId }],
  retiredOnInstall: [],
};

/** One registrar pass over the box's store. */
function apply({ box, plan }: { box: Box; plan: RegistrationPlan }): ReturnType<typeof applyResyncRegistration> {
  return applyResyncRegistration({
    definitions: box.store.definitions,
    home: box.home,
    nowIso: box.nowIso,
    plan,
    resyncOwned: box.store.resyncOwned,
    retirements: box.store.retirements,
  });
}

/** Retire the airtable row in this store's registry, as `automation retire` writes it. */
async function retireAirtable({ box }: { box: Box }): Promise<void> {
  unwrap(
    await writeAutomationRetirements({
      entries: [
        {
          anchor: "talk-call:acme#turn_1",
          recipeId: airtable.recipeId,
          retiredAtIso: "2026-09-29T15:59:00.000Z",
          why: "read only on demand on this install",
          words: "only when I ask",
        },
      ],
      expectedRevision: undefined,
      home: box.home,
      retirements: box.store.retirements,
    }),
  );
}

/** Record the airtable row as this registrar's, as an earlier pass would have. */
async function ownAirtable({ box }: { box: Box }): Promise<void> {
  const current = unwrap(await box.store.resyncOwned.read({ home: box.home }));
  unwrap(
    await box.store.resyncOwned.replace({
      expectedRevision: current.revision,
      home: box.home,
      recipeIds: [airtable.recipeId],
    }),
  );
}

/** The ids the ownership register holds. */
async function owned({ box }: { box: Box }): Promise<readonly string[]> {
  return unwrap(await box.store.resyncOwned.read({ home: box.home })).recipeIds;
}

/** Put a row at the airtable key, exactly as an operator (or another tool) would have. */
async function seed({ box, document }: { box: Box; document: unknown }): Promise<void> {
  unwrap(await box.store.definitions.create({ document, home: box.home, recipeId: airtable.recipeId }));
}

/** The document the airtable key holds, or `undefined` when the register holds none. */
async function stored({ box }: { box: Box }): Promise<unknown> {
  return unwrap(await box.store.definitions.get({ home: box.home, recipeId: airtable.recipeId }))?.document;
}

/** The derived row as its stored document, every `undefined` dropped as JSON would. */
const derivedDocument = (): unknown => JSON.parse(JSON.stringify(resyncDefinitionFor({ policy: airtable })));

/**
 * Somebody else's row at the airtable key: one this build cannot read as that recipe. The register refuses to CREATE
 * such a row, and keys an imported file by the recipe id it carries, so the one way it reaches the key is a retired
 * file carrying no recipe id at all — imported under its file name, as-is.
 */
const THEIRS = { not: "a definition" };

/** Seed {@link THEIRS} through the register's one-time import; call it before anything reads the store. */
function seedTheirs({ box }: { box: Box }): void {
  const dir = stateHomePaths({ home: box.home }).live.recipe.definitionsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${airtable.recipeId}.json`), JSON.stringify(THEIRS));
}
describe("applyResyncRegistration, at the moment of writing", () => {
  it("creates a row into an empty store and records it as owned", async () => {
    const box = sandbox();
    const applied = unwrap(await apply({ box, plan: createPlan }));
    expect(applied.created).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(await stored({ box })).toEqual(derivedDocument());
    expect(await owned({ box })).toEqual(["resync-atlas-airtable"]);
  });

  it("refuses a create over a row at its key that is somebody else's — not a definition this build reads", async () => {
    const box = sandbox();
    seedTheirs({ box });

    const applied = unwrap(await apply({ box, plan: createPlan }));
    expect(applied.created).toEqual([]);
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(await stored({ box })).toEqual(THEIRS);
    expect(await owned({ box })).toEqual([]);
  });

  it("refuses a create over a row the planner could not see", async () => {
    const box = sandbox();
    await seed({ box, document: derivedDocument() });

    const applied = unwrap(await apply({ box, plan: createPlan }));
    expect(applied.created).toEqual([]);
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(await stored({ box })).toEqual(derivedDocument());
  });

  it("refuses an update when the row now holds a different recipe", async () => {
    const box = sandbox();
    seedTheirs({ box });
    await ownAirtable({ box });

    const applied = unwrap(await apply({ box, plan: updatePlan }));
    expect(applied.updated).toEqual([]);
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(await stored({ box })).toEqual(THEIRS);
    expect(await owned({ box })).toEqual(["resync-atlas-airtable"]);
  });

  it("refuses a delisting when the row at an owned id has been replaced with another recipe", async () => {
    const box = sandbox();
    seedTheirs({ box });
    await ownAirtable({ box });

    const applied = unwrap(await apply({ box, plan: delistPlan }));
    expect(applied.delisted).toEqual([]);
    expect(await stored({ box })).toEqual(THEIRS);
  });

  it("records no ownership for an unchanged row whose key holds somebody else's row", async () => {
    const box = sandbox();
    seedTheirs({ box });

    const applied = unwrap(
      await apply({
        box,
        plan: {
          changes: [{ action: "unchanged", definition: null, reason: null, recipeId: airtable.recipeId }],
          retiredOnInstall: [],
        },
      }),
    );
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(await owned({ box })).toEqual([]);
    expect(await stored({ box })).toEqual(THEIRS);
  });

  it("keeps a hold placed after the plan was read, rather than writing the planned row over it", async () => {
    // The registrar planned from an earlier read and wrote the planned row whole, so a failure hold placed
    // in between was lost and the broken row fired again.
    const box = sandbox();
    const hold = {
      askedIso: "2026-09-29T15:37:06.542Z",
      clearedBy: null,
      finding: "recipe-failing-resync-atlas-airtable-x-a1",
      reason: "held by the store: a firing failed",
    };
    await seed({ box, document: { ...(derivedDocument() as object), cadence: "0 * * * *", hold } });
    await ownAirtable({ box });

    const applied = unwrap(await apply({ box, plan: updatePlan }));
    expect(applied.updated).toEqual(["resync-atlas-airtable"]);
    const written = (await stored({ box })) as { cadence: string; hold: unknown };
    expect(written.cadence).toBe(resyncDefinitionFor({ policy: airtable }).cadence);
    expect(written.hold).toEqual(hold);
  });

  it("keeps an `automation disable` landed after the plan was read, rather than the plan's `enabled`", async () => {
    // The plan derives `enabled: true`; the switch wrote `false` between the planning read and the locked write.
    const box = sandbox();
    await seed({ box, document: { ...(derivedDocument() as object), cadence: "0 * * * *", enabled: false } });
    await ownAirtable({ box });

    const applied = unwrap(
      await apply({
        box,
        plan: {
          changes: [
            {
              action: "update",
              definition: { ...resyncDefinitionFor({ policy: airtable }), enabled: true },
              reason: null,
              recipeId: airtable.recipeId,
            },
          ],
          retiredOnInstall: [],
        },
      }),
    );
    expect(applied.updated).toEqual(["resync-atlas-airtable"]);
    const written = (await stored({ box })) as { cadence: string; enabled: boolean };
    expect(written.cadence).toBe(resyncDefinitionFor({ policy: airtable }).cadence);
    expect(written.enabled).toBe(false);
  });

  it("delists an owned id whose row is already gone, since there is nothing left to destroy", async () => {
    const box = sandbox();
    await ownAirtable({ box });
    const applied = unwrap(await apply({ box, plan: delistPlan }));
    expect(applied.delisted).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(await owned({ box })).toEqual([]);
  });

  it("refuses a create for an id retired after the plan was read, writing neither the row nor its ownership", async () => {
    // The plan is decided before the lock, and `automation retire` takes the same lock: the registry read
    // under it is the one that decides, so a retirement landing in between is never written back.
    const box = sandbox();
    await retireAirtable({ box });

    const applied = unwrap(await apply({ box, plan: createPlan }));

    expect(applied.created).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "retired on this install since this pass was planned, so it was not written",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(await stored({ box })).toBe(undefined);
    expect(await owned({ box })).toEqual([]);
  });

  it("refuses an update for an id retired after the plan was read, leaving the row as it stood", async () => {
    const box = sandbox();
    const stale = { ...(derivedDocument() as object), cadence: "0 0 * * *" };
    await seed({ box, document: stale });
    await ownAirtable({ box });
    await retireAirtable({ box });

    const applied = unwrap(await apply({ box, plan: updatePlan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "retired on this install since this pass was planned, so it was not written",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(await stored({ box })).toEqual(stale);
  });

  it("refuses a delisting taken on a retirement an undo has since removed, so the wanted row stays", async () => {
    // The plan saw the retirement and delisted the owned row; `retire --undo` then landed before the lock,
    // so the registry read under it no longer retires the id and the row is wanted again.
    const box = sandbox();
    await seed({ box, document: derivedDocument() });
    await ownAirtable({ box });

    const applied = unwrap(
      await apply({
        box,
        plan: {
          changes: [
            { action: "delist", definition: null, reason: "retired on this install", recipeId: airtable.recipeId },
          ],
          retiredOnInstall: [airtable.recipeId],
        },
      }),
    );

    expect(applied.delisted).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "no longer retired on this install since this pass was planned, so it was left standing",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(await stored({ box })).toEqual(derivedDocument());
    expect(await owned({ box })).toEqual(["resync-atlas-airtable"]);
  });

  it("still delists a retired id's owned row when the registry read under the lock retires it too", async () => {
    const box = sandbox();
    await seed({ box, document: derivedDocument() });
    await ownAirtable({ box });
    await retireAirtable({ box });

    const applied = unwrap(
      await apply({
        box,
        plan: {
          changes: [
            { action: "delist", definition: null, reason: "retired on this install", recipeId: airtable.recipeId },
          ],
          retiredOnInstall: [airtable.recipeId],
        },
      }),
    );

    expect(applied.delisted).toEqual(["resync-atlas-airtable"]);
    expect(await stored({ box })).toBe(undefined);
  });

  it("writes nothing at all when the retirement registry will not read under the lock", async () => {
    const box = sandbox();
    const registry = stateHomePaths({ home: box.home }).live.recipe.retirementsJson;
    mkdirSync(dirname(registry), { recursive: true });
    writeFileSync(registry, "{ not json");

    const applied = await apply({ box, plan: createPlan });

    expect(unwrapErr(applied)[0]).toContain(registry);
    expect(await stored({ box })).toBe(undefined);
    expect(await owned({ box })).toEqual([]);
  });
});

// The defect, as review found it: the plan's ownership was read before the lock and trusted under it, so a release
// `automation retire` made in between let a delisting remove a row written at that id since, and let the pass write
// its stale ownership set back over the released one.
describe("applyResyncRegistration, against the ownership record read under the lock", () => {
  const released = "no longer recorded as this registrar's since this pass was planned, so it was left as it is";

  it("refuses a delisting the plan took on ownership released since, leaving the row written there", async () => {
    const box = sandbox();
    const handWritten = { ...(derivedDocument() as object), cadence: "0 6 * * *" };
    await seed({ box, document: handWritten });

    const applied = unwrap(await apply({ box, plan: delistPlan }));

    expect(applied.delisted).toEqual([]);
    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(await stored({ box })).toEqual(handWritten);
    expect(await owned({ box })).toEqual([]);
  });

  it("refuses an update the plan took on ownership released since, leaving the row as it stood", async () => {
    const box = sandbox();
    const handWritten = { ...(derivedDocument() as object), cadence: "0 6 * * *" };
    await seed({ box, document: handWritten });

    const applied = unwrap(await apply({ box, plan: updatePlan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(await stored({ box })).toEqual(handWritten);
    expect(await owned({ box })).toEqual([]);
  });

  it("writes the ownership record from the locked read, keeping an id recorded since the plan was read", async () => {
    const box = sandbox();
    unwrap(
      await box.store.resyncOwned.replace({
        expectedRevision: undefined,
        home: box.home,
        recipeIds: ["resync-atlas-clerk"],
      }),
    );

    unwrap(await apply({ box, plan: createPlan }));

    expect(await owned({ box })).toEqual(["resync-atlas-airtable", "resync-atlas-clerk"]);
  });

  it("refuses the whole pass on an ownership record that will not read, leaving it and the definitions as they stand", async () => {
    // Counterexample: the locked read took an unreadable record as owning nothing, and the write-back then
    // replaced it with this pass's creates alone, so every id it held became somebody else's row for good.
    const box = sandbox();
    const ownedPath = stateHomePaths({ home: box.home }).live.recipe.resyncOwnedJson;
    mkdirSync(dirname(ownedPath), { recursive: true });
    writeFileSync(ownedPath, "{ not json");

    const refusal = unwrapErr(await apply({ box, plan: createPlan }));

    expect(refusal[0]).toContain("the ownership record could not be read (");
    expect(refusal[0]).toContain("— nothing written");
    expect(await stored({ box })).toBe(undefined);
    expect(readFileSync(ownedPath, "utf8")).toBe("{ not json");
  });

  it("adopts an unowned unchanged row while the row under the lock still reads as the plan read it", async () => {
    const box = sandbox();
    await seed({ box, document: derivedDocument() });

    const applied = unwrap(await apply({ box, plan: adoptionPlan({ document: derivedDocument() }) }));

    expect(applied.refused).toEqual([]);
    expect(await owned({ box })).toEqual(["resync-atlas-airtable"]);
  });

  it("records no ownership for an unchanged row edited since the plan found it identical to the derived row", async () => {
    // Counterexample: the writer checked only that the canonical row parsed and named the id, so a
    // cadence edited between the plan and the lock was recorded as this registrar's.
    const box = sandbox();
    const edited = { ...(derivedDocument() as object), cadence: "0 6 * * *" };
    await seed({ box, document: edited });

    const applied = unwrap(await apply({ box, plan: adoptionPlan({ document: derivedDocument() }) }));

    expect(applied.refused).toEqual([
      {
        reason: "changed since the plan found it identical to the derived row, so ownership was not recorded",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(await owned({ box })).toEqual([]);
    expect(await stored({ box })).toEqual(edited);
  });

  /** The row an earlier build wrote before rows stated a workspace: the derived row with the key absent. */
  const earlierBuild = (): unknown => {
    const { workspace: _workspace, ...earlier } = resyncDefinitionFor({ policy: airtable });
    return JSON.parse(JSON.stringify(earlier));
  };

  /** Plan over what the store holds now, exactly as the registrar does, with nothing owned or retired. */
  const planOverStore = ({ document }: { document: unknown }): RegistrationPlan =>
    planResyncRegistration({
      existing: [unwrap(parseRecipeDefinition({ value: document }))],
      owned: [],
      policies: [airtable],
      retiredIds: new Set<string>(),
    });

  it("brings an unowned earlier-build row forward to its workspace, and records it as owned", async () => {
    // The plan makes this row an update; a writer refusing every update the ownership record does not name would
    // never bring the earlier row forward.
    const box = sandbox();
    await seed({ box, document: earlierBuild() });

    const applied = unwrap(await apply({ box, plan: planOverStore({ document: earlierBuild() }) }));

    expect(applied.updated).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(unwrap(parseRecipeDefinition({ value: await stored({ box }) })).workspace).toBe("self");
    expect(await owned({ box })).toEqual(["resync-atlas-airtable"]);
  });

  it("leaves an earlier-build row edited between the plan and the lock as it stands, unowned", async () => {
    const box = sandbox();
    const plan = planOverStore({ document: earlierBuild() });
    const edited = { ...(earlierBuild() as object), enabled: false };
    await seed({ box, document: edited });

    const applied = unwrap(await apply({ box, plan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "changed since the plan read it as an earlier build's own write, so it was left as it is",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(await stored({ box })).toEqual(edited);
    expect(await owned({ box })).toEqual([]);
  });

  it("records no ownership for an unchanged row the plan read as owned whose ownership was released since", async () => {
    const box = sandbox();
    await seed({ box, document: derivedDocument() });

    const applied = unwrap(
      await apply({
        box,
        plan: {
          changes: [{ action: "unchanged", definition: null, reason: null, recipeId: airtable.recipeId }],
          retiredOnInstall: [],
        },
      }),
    );

    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(await owned({ box })).toEqual([]);
  });
});
