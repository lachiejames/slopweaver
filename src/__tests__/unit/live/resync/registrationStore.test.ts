import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { parseRecipeDefinition } from "../../../../live/automation/definition.js";
import { writeAutomationRetirements } from "../../../../live/automation/retirementStore.js";
import { readOwnedResyncIds, writeOwnedResyncIds } from "../../../../live/resync/ownershipRecord.js";
import { buildResyncPolicies } from "../../../../live/resync/policy.js";
import {
  planResyncRegistration,
  type RegistrationPlan,
  resyncDefinitionFor,
} from "../../../../live/resync/registrationPlan.js";
import { applyResyncRegistration } from "../../../../live/resync/registrationStore.js";
import { stateHomePaths } from "../../../../stateHome.js";

const HOUR = 60 * 60 * 1000;

const airtable = buildResyncPolicies({
  atlases: [
    { platform: "airtable", resyncCommand: "slopweaver atlas airtable sync", seated: true, windowMs: 4 * HOUR },
  ],
  corpus: [],
}).policies[0]!;

const dirs: string[] = [];

/** A throwaway definitions directory and ownership path, removed after each test. */
const sandbox = (): { definitionsDir: string; ownedPath: string; file: string; home: string; nowIso: string } => {
  const root = mkdtempSync(join(tmpdir(), "resync-store-"));
  dirs.push(root);
  const definitionsDir = join(root, "definitions");
  return {
    definitionsDir,
    file: join(definitionsDir, "resync-atlas-airtable.json"),
    home: root,
    nowIso: "2026-09-29T16:00:00.000Z",
    ownedPath: join(root, "owned.json"),
  };
};

afterEach(() => {
  dirs.splice(0).forEach((dir) => {
    rmSync(dir, { force: true, recursive: true });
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

const emptyPlan: RegistrationPlan = { changes: [], retiredOnInstall: [] };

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

/** An adoption verdict carrying the row as the plan reads it: the definition store's parser over the file's text. */
const adoptionPlan = ({ text }: { text: string }): RegistrationPlan => ({
  changes: [
    {
      action: "unchanged",
      definition: unwrap(parseRecipeDefinition({ value: JSON.parse(text) as unknown })),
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

/** Retire the airtable row in this home's registry, as `automation retire` writes it. */
const retireAirtable = ({ home }: { home: string }): void => {
  unwrap(
    writeAutomationRetirements({
      home,
      retirements: [
        {
          anchor: "talk-call:acme#turn_1",
          recipeId: airtable.recipeId,
          retiredAtIso: "2026-09-29T15:59:00.000Z",
          why: "read only on demand on this install",
          words: "only when I ask",
        },
      ],
    }),
  );
};

/** Record the airtable row as this registrar's, as an earlier pass would have, in the file the lock reads. */
const ownAirtable = ({ ownedPath }: { ownedPath: string }): void => {
  writeOwnedResyncIds({ ownedPath, recipeIds: [airtable.recipeId] });
};

/** Lay a file down before the pass, exactly as an operator (or another tool) would have. */
const seed = ({ definitionsDir, file, contents }: { definitionsDir: string; file: string; contents: string }): void => {
  writeFileSync(join(definitionsDir, ".keep"), "", { flag: "w" });
  writeFileSync(file, contents);
};

describe("applyResyncRegistration, at the moment of writing", () => {
  it("creates a row into an empty store and records it as owned", () => {
    const box = sandbox();
    const applied = unwrap(applyResyncRegistration({ ...box, plan: createPlan }));
    expect(applied.created).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(existsSync(box.file)).toBe(true);
    expect(readFileSync(box.ownedPath, "utf8")).toContain("resync-atlas-airtable");
  });

  it("refuses a create over a VALID file whose embedded recipeId is somebody else's", () => {
    // Counterexample 1: loaded fine, indexed under `operator-job`, so the planner saw no
    // airtable row and planned a create — which then overwrote this file and claimed it.
    const box = sandbox();
    const theirs = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), recipeId: "operator-job" });
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: theirs, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: createPlan }));
    expect(applied.created).toEqual([]);
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(readFileSync(box.file, "utf8")).toBe(theirs);
    expect(readFileSync(box.ownedPath, "utf8")).not.toContain("resync-atlas-airtable");
  });

  it("refuses a create over a file the planner could not see at all — the unlistable-directory shape", () => {
    // Counterexample 2: a directory writable and searchable but not listable made the loader return
    // nothing, so the plan was built from an empty store. The writer reads the one path by name instead.
    const box = sandbox();
    const present = JSON.stringify(resyncDefinitionFor({ policy: airtable }));
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: present, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: createPlan }));
    expect(applied.refused[0]!.reason).toContain("one stands at this path");
    expect(readFileSync(box.file, "utf8")).toBe(present);
  });

  it("refuses a create over a file that is not a definition at all", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: "{ not json", definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: createPlan }));
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(readFileSync(box.file, "utf8")).toBe("{ not json");
  });

  it("refuses an update when the file now holds a different recipe", () => {
    const box = sandbox();
    const theirs = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), recipeId: "operator-job" });
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: theirs, definitionsDir: box.definitionsDir, file: box.file });
    ownAirtable(box);

    const applied = unwrap(applyResyncRegistration({ ...box, plan: updatePlan }));
    expect(applied.updated).toEqual([]);
    expect(applied.refused[0]!.reason).toContain("holds recipe `operator-job`");
    expect(readFileSync(box.file, "utf8")).toBe(theirs);
  });

  it("refuses a delisting when the file at an owned id has been replaced with another recipe", () => {
    const box = sandbox();
    const theirs = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), recipeId: "operator-job" });
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: theirs, definitionsDir: box.definitionsDir, file: box.file });
    ownAirtable(box);

    const applied = unwrap(applyResyncRegistration({ ...box, plan: delistPlan }));
    expect(applied.delisted).toEqual([]);
    expect(existsSync(box.file)).toBe(true);
  });

  it("records no ownership for an unchanged row whose own path holds somebody else's row", () => {
    // Counterexample: an exact copy elsewhere made the plan read "unchanged", and this
    // path recorded ownership of the canonical file without ever reading what stood there.
    const box = sandbox();
    const theirs = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), recipeId: "operator-job" });
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: theirs, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(
      applyResyncRegistration({
        ...box,
        plan: {
          changes: [{ action: "unchanged", definition: null, reason: null, recipeId: airtable.recipeId }],
          retiredOnInstall: [],
        },
      }),
    );
    expect(applied.refused.map((row) => row.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(readFileSync(box.ownedPath, "utf8")).not.toContain("resync-atlas-airtable");
    expect(readFileSync(box.file, "utf8")).toBe(theirs);
  });

  it("keeps a hold placed on disk after the plan was read, rather than writing the planned row over it", () => {
    // The registrar planned from an earlier read and wrote the planned row whole, so a failure hold placed
    // in between was lost and the broken row fired again.
    const box = sandbox();
    const hold = {
      askedIso: "2026-09-29T15:37:06.542Z",
      clearedBy: null,
      finding: "recipe-failing-resync-atlas-airtable-x-a1",
      reason: "held by the store: a firing failed",
    };
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({
      contents: JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), cadence: "0 * * * *", hold }),
      definitionsDir: box.definitionsDir,
      file: box.file,
    });
    ownAirtable(box);

    const applied = unwrap(applyResyncRegistration({ ...box, plan: updatePlan }));
    expect(applied.updated).toEqual(["resync-atlas-airtable"]);
    const written = JSON.parse(readFileSync(box.file, "utf8")) as { cadence: string; hold: unknown };
    expect(written.cadence).toBe(resyncDefinitionFor({ policy: airtable }).cadence);
    expect(written.hold).toEqual(hold);
  });

  it("keeps an `automation disable` landed on disk after the plan was read, rather than the plan's `enabled`", () => {
    // The plan derives `enabled: true`; the switch wrote `false` between the planning read and the locked write.
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({
      contents: JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), cadence: "0 * * * *", enabled: false }),
      definitionsDir: box.definitionsDir,
      file: box.file,
    });
    ownAirtable(box);

    const applied = unwrap(
      applyResyncRegistration({
        ...box,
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
    const written = JSON.parse(readFileSync(box.file, "utf8")) as { cadence: string; enabled: boolean };
    expect(written.cadence).toBe(resyncDefinitionFor({ policy: airtable }).cadence);
    expect(written.enabled).toBe(false);
  });

  it("delists an owned id whose file is already gone, since there is nothing left to destroy", () => {
    const box = sandbox();
    ownAirtable(box);
    const applied = unwrap(applyResyncRegistration({ ...box, plan: delistPlan }));
    expect(applied.delisted).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });

  it("refuses a create for an id retired after the plan was read, writing neither the row nor its ownership", () => {
    // The plan is decided before the lock, and `automation retire` takes the same lock: the registry read
    // under it is the one that decides, so a retirement landing in between is never written back.
    const box = sandbox();
    retireAirtable({ home: box.home });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: createPlan }));

    expect(applied.created).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "retired on this install since this pass was planned, so it was not written",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(existsSync(box.file)).toBe(false);
    expect(readFileSync(box.ownedPath, "utf8")).not.toContain("resync-atlas-airtable");
  });

  it("refuses an update for an id retired after the plan was read, leaving the file as it stood", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    const stale = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), cadence: "0 0 * * *" });
    seed({ contents: stale, definitionsDir: box.definitionsDir, file: box.file });
    ownAirtable(box);
    retireAirtable({ home: box.home });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: updatePlan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "retired on this install since this pass was planned, so it was not written",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(readFileSync(box.file, "utf8")).toBe(stale);
  });

  it("refuses a delisting taken on a retirement an undo has since removed, so the wanted row stays", () => {
    // The plan saw the retirement and delisted the owned file; `retire --undo` then landed before the lock,
    // so the registry read under it no longer retires the id and the file is wanted again.
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    const row = JSON.stringify(resyncDefinitionFor({ policy: airtable }));
    seed({ contents: row, definitionsDir: box.definitionsDir, file: box.file });
    ownAirtable(box);

    const applied = unwrap(
      applyResyncRegistration({
        ...box,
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
    expect(readFileSync(box.file, "utf8")).toBe(row);
    expect(readFileSync(box.ownedPath, "utf8")).toContain("resync-atlas-airtable");
  });

  it("still delists a retired id's owned file when the registry read under the lock retires it too", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({
      contents: JSON.stringify(resyncDefinitionFor({ policy: airtable })),
      definitionsDir: box.definitionsDir,
      file: box.file,
    });
    ownAirtable(box);
    retireAirtable({ home: box.home });

    const applied = unwrap(
      applyResyncRegistration({
        ...box,
        plan: {
          changes: [
            { action: "delist", definition: null, reason: "retired on this install", recipeId: airtable.recipeId },
          ],
          retiredOnInstall: [airtable.recipeId],
        },
      }),
    );

    expect(applied.delisted).toEqual(["resync-atlas-airtable"]);
    expect(existsSync(box.file)).toBe(false);
  });

  it("writes nothing at all when the retirement registry will not read under the lock", () => {
    const box = sandbox();
    mkdirSync(dirname(stateHomePaths({ home: box.home }).live.recipe.retirementsJson), { recursive: true });
    writeFileSync(stateHomePaths({ home: box.home }).live.recipe.retirementsJson, "{ not json");

    const applied = applyResyncRegistration({ ...box, plan: createPlan });

    expect(unwrapErr(applied)[0]).toContain("the automation retirement registry at");
    expect(existsSync(box.file)).toBe(false);
    expect(existsSync(box.ownedPath)).toBe(false);
  });
});

// The defect, as review found it: the plan's ownership was read before the lock and trusted under it, so a release
// `automation retire` made in between let a delisting remove a file written at that id since, and let the pass write
// its stale ownership set back over the released one.
describe("applyResyncRegistration, against the ownership record read under the lock", () => {
  const released = "no longer recorded as this registrar's since this pass was planned, so it was left as it is";

  it("refuses a delisting the plan took on ownership released since, leaving the file written there", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    const handWritten = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), cadence: "0 6 * * *" });
    seed({ contents: handWritten, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: delistPlan }));

    expect(applied.delisted).toEqual([]);
    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(readFileSync(box.file, "utf8")).toBe(handWritten);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });

  it("refuses an update the plan took on ownership released since, leaving the file as it stood", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    const handWritten = JSON.stringify({ ...resyncDefinitionFor({ policy: airtable }), cadence: "0 6 * * *" });
    seed({ contents: handWritten, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: updatePlan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(readFileSync(box.file, "utf8")).toBe(handWritten);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });

  it("writes the ownership record from the locked read, keeping an id recorded since the plan was read", () => {
    const box = sandbox();
    writeOwnedResyncIds({ ownedPath: box.ownedPath, recipeIds: ["resync-atlas-clerk"] });

    unwrap(applyResyncRegistration({ ...box, plan: createPlan }));

    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual(["resync-atlas-airtable", "resync-atlas-clerk"]);
  });

  it("refuses the whole pass on an ownership record that will not read, leaving it and the definitions as they stand", () => {
    // Counterexample: the locked read took an unreadable record as owning nothing, and the write-back then
    // replaced it with this pass's creates alone, so every id it held became somebody else's row for good.
    const box = sandbox();
    writeFileSync(box.ownedPath, "{ not json");

    const refusal = unwrapErr(applyResyncRegistration({ ...box, plan: createPlan }));

    expect(refusal[0]).toContain(`the ownership record at ${box.ownedPath} could not be read (`);
    expect(refusal[0]).toContain("— nothing written");
    expect(readFileSync(box.ownedPath, "utf8")).toBe("{ not json");
    expect(existsSync(box.file)).toBe(false);
  });

  it("adopts an unowned unchanged row while the file under the lock still reads as the plan read it", () => {
    const box = sandbox();
    const derivedText = JSON.stringify(resyncDefinitionFor({ policy: airtable }));
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: derivedText, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: adoptionPlan({ text: derivedText }) }));

    expect(applied.refused).toEqual([]);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual(["resync-atlas-airtable"]);
  });

  it("records no ownership for an unchanged row edited since the plan found it identical to the derived row", () => {
    // Counterexample: the writer checked only that the canonical file parsed and named the id, so a
    // cadence edited between the plan and the lock was recorded as this registrar's.
    const box = sandbox();
    const derived = resyncDefinitionFor({ policy: airtable });
    const edited = JSON.stringify({ ...derived, cadence: "0 6 * * *" });
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: edited, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: adoptionPlan({ text: JSON.stringify(derived) }) }));

    expect(applied.refused).toEqual([
      {
        reason: "changed since the plan found it identical to the derived row, so ownership was not recorded",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
    expect(readFileSync(box.file, "utf8")).toBe(edited);
  });

  /** The row an earlier build wrote before rows stated a workspace: the derived row with the key absent. */
  const earlierBuildText = (): string => {
    const { workspace: _workspace, ...earlier } = resyncDefinitionFor({ policy: airtable });
    return JSON.stringify(earlier);
  };

  /** Plan over what the store holds now, exactly as the registrar does, with nothing owned or retired. */
  const planOverStore = ({ text }: { text: string }): RegistrationPlan =>
    planResyncRegistration({
      existing: [unwrap(parseRecipeDefinition({ value: JSON.parse(text) as unknown }))],
      owned: [],
      policies: [airtable],
      retiredIds: new Set<string>(),
    });

  it("brings an unowned earlier-build row forward to its workspace, and records it as owned", () => {
    // The plan makes this row an update; a writer refusing every update the ownership record does not name would
    // never bring the earlier row forward.
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({ contents: earlierBuildText(), definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan: planOverStore({ text: earlierBuildText() }) }));

    expect(applied.updated).toEqual(["resync-atlas-airtable"]);
    expect(applied.refused).toEqual([]);
    expect(
      unwrap(parseRecipeDefinition({ value: JSON.parse(readFileSync(box.file, "utf8")) as unknown })).workspace,
    ).toBe("self");
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual(["resync-atlas-airtable"]);
  });

  it("leaves an earlier-build row edited between the plan and the lock as it stands, unowned", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    const plan = planOverStore({ text: earlierBuildText() });
    const edited = JSON.stringify({ ...(JSON.parse(earlierBuildText()) as object), enabled: false });
    seed({ contents: edited, definitionsDir: box.definitionsDir, file: box.file });

    const applied = unwrap(applyResyncRegistration({ ...box, plan }));

    expect(applied.updated).toEqual([]);
    expect(applied.refused).toEqual([
      {
        reason: "changed since the plan read it as an earlier build's own write, so it was left as it is",
        recipeId: "resync-atlas-airtable",
      },
    ]);
    expect(readFileSync(box.file, "utf8")).toBe(edited);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });

  it("records no ownership for an unchanged row the plan read as owned whose ownership was released since", () => {
    const box = sandbox();
    unwrap(applyResyncRegistration({ ...box, plan: emptyPlan }));
    seed({
      contents: JSON.stringify(resyncDefinitionFor({ policy: airtable })),
      definitionsDir: box.definitionsDir,
      file: box.file,
    });

    const applied = unwrap(
      applyResyncRegistration({
        ...box,
        plan: {
          changes: [{ action: "unchanged", definition: null, reason: null, recipeId: airtable.recipeId }],
          retiredOnInstall: [],
        },
      }),
    );

    expect(applied.refused).toEqual([{ reason: released, recipeId: "resync-atlas-airtable" }]);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });
});
