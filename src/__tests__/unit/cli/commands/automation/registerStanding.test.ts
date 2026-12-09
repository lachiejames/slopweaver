/**
 * `automation register-standing` over a throwaway home and the recipe registers' in-memory stores: the rows a build
 * declares are written into the definitions register, an earlier build's untouched row is brought forward, a row a
 * person touched is left as it stands, and the own and team repository registers are read and written through their
 * ports. A home's RETIRED `live/recipe/` files seed the registers through their real one-time import, exactly as an
 * install upgrading from the files does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  registerStandingRows,
  runRecipeRegisterStanding,
} from "../../../../../cli/commands/automation/registerStanding.js";
import { registerPass } from "../../../../../cli/commands/automation/registerStandingPass.js";
import { SOURCE_REPOSITORY } from "../../../../../hygiene/ownRepository.js";
import { unwrap } from "../../../../../lib/result.js";
import { loadRecipeDefinitions, type RecipeDefinitionRoster } from "../../../../../live/automation/definitionStore.js";
import { readOwnRepositories } from "../../../../../live/automation/ownRepositoryStore.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { ownRepositoryStandingRows } from "../../../../../live/automation/standingOwnRepositoryRows.js";
import { placedStandingRows } from "../../../../../live/automation/standingRow.js";
import { supersededStandingRows } from "../../../../../live/automation/standingRowSupersession.js";
import { GENERIC_STANDING_ROWS } from "../../../../../live/automation/standingRows.js";
import { teamStandingRows } from "../../../../../live/automation/teamStandingRows.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { declareMainCheckouts, originsAt, plainCheckout } from "../../../../ownRepositoryFixture.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

/** The daily row an install holds from before the hourly declaration, exactly as it stood on disk. */
const DAILY_BYTES =
  '{"cadence":"0 4 * * *","destination":{"kind":"local-atlas"},"effect":"read-write","enabled":true,' +
  '"kind":"verb-run","onMissed":"skip","params":{"argv":["worktree","prune","--apply"]},' +
  '"recipeId":"worktree-prune","schemaVersion":1}\n';

let home = "";
/** The recipe registers every pass of a test shares, fresh for each test. */
let store: RecipeStorePorts = memoryRecipeStorePorts();

/**
 * Two declared checkouts every case reads and none writes, their origins answered by a fake: git is exercised by
 * `live/automation/ownRepository.test.ts`'s one real witness, and a git spawn per read is what made this file flake.
 */
let acmeCheckout = "";
let widgetsCheckout = "";
let ORIGINS: (args: { cwd: string }) => string | undefined = () => undefined;

beforeAll(() => {
  acmeCheckout = plainCheckout();
  widgetsCheckout = plainCheckout();
  ORIGINS = originsAt({
    origins: [
      { path: acmeCheckout, slug: "acme/slopweaver" },
      { path: widgetsCheckout, slug: "widgets/slopweaver" },
    ],
  });
});

afterAll(() => {
  rmSync(acmeCheckout, { force: true, recursive: true });
  rmSync(widgetsCheckout, { force: true, recursive: true });
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "register-standing-"));
  store = memoryRecipeStorePorts();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write one RETIRED definition file, which the register imports on its first read. */
function retiredDefinition({ file, contents }: { file: string; contents: string }): void {
  const definitionsDir = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(definitionsDir, { recursive: true });
  writeFileSync(join(definitionsDir, file), contents, "utf8");
}

/** The definitions register, read through the real roster loader. */
async function roster(): Promise<RecipeDefinitionRoster> {
  return unwrap(await loadRecipeDefinitions({ board: null, definitions: store.definitions, home }));
}

/** One stored row's document, raw, or `undefined` when the register holds none for it. */
async function storedDocument({ recipeId }: { readonly recipeId: string }): Promise<unknown> {
  return unwrap(await store.definitions.get({ home, recipeId }))?.document;
}

/** Every recipe id the definitions register holds, sorted. */
async function storedIds(): Promise<readonly string[]> {
  return (await roster()).definitions.map((definition) => definition.recipeId).toSorted();
}

/** The argv a stored row carries. */
async function storedArgv({ recipeId }: { readonly recipeId: string }): Promise<unknown> {
  return ((await storedDocument({ recipeId })) as { params: { argv: unknown } }).params.argv;
}

/** The revision of the team repository registry, undefined while nothing was ever written. */
async function teamRevision(): Promise<number | undefined> {
  return unwrap(await store.teamRepositories.read({ home })).revision;
}

/** The revision of the own-repository address history, undefined while nothing was ever recorded. */
async function ownRevision(): Promise<number | undefined> {
  return unwrap(await store.ownRepositories.read({ home })).revision;
}

describe("registerStandingRows over a store holding the daily worktree-prune row", () => {
  beforeEach(() => {
    declareMainCheckouts({ home, paths: [acmeCheckout] });
  });

  it("leaves the store holding the hourly declaration, which the store's own parser reads back", async () => {
    retiredDefinition({ contents: DAILY_BYTES, file: "worktree-prune.json" });
    const out: string[] = [];
    const exit = await registerStandingRows({
      deps: {
        originOf: ORIGINS,
        recipe: store,
        writeDiagnostic: (line) => out.push(line),
        writeOut: (line) => out.push(line),
      },
      options: { dryRun: false, home, json: false },
    });
    expect(exit).toBe(0);
    const stored = await roster();
    const prune = stored.definitions.find((definition) => definition.recipeId === "worktree-prune")!;
    expect(prune.cadence).toBe("0 * * * *");
    expect(
      supersededStandingRows({
        declared: GENERIC_STANDING_ROWS,
        existing: stored.definitions,
        files: stored.definitionFiles,
      }),
    ).toEqual([]);
    expect(out).toContain(
      "wrote worktree-prune · recipe-definitions/worktree-prune · over an earlier build's untouched row",
    );
  });

  it("names the daily row as superseded before the pass — the parsed store matches the earlier shape", async () => {
    retiredDefinition({ contents: DAILY_BYTES, file: "worktree-prune.json" });
    const stored = await roster();
    expect(
      supersededStandingRows({
        declared: GENERIC_STANDING_ROWS,
        existing: stored.definitions,
        files: stored.definitionFiles,
      }),
    ).toEqual([
      { ambiguousFiles: [], declaredCadence: "0 * * * *", recipeId: "worktree-prune", storedCadence: "0 4 * * *" },
    ]);
  });

  it("leaves a paused daily row exactly as it is", async () => {
    const paused = DAILY_BYTES.replace('"enabled":true', '"enabled":false');
    retiredDefinition({ contents: paused, file: "worktree-prune.json" });
    await registerStandingRows({
      deps: { originOf: ORIGINS, recipe: store, writeDiagnostic: () => undefined, writeOut: () => undefined },
      options: { dryRun: false, home, json: false },
    });
    expect(await storedDocument({ recipeId: "worktree-prune" })).toEqual(JSON.parse(paused));
  });

  it("refuses a daily copy beside the canonical file at the import, writing nothing, the same on every pass", async () => {
    retiredDefinition({ contents: DAILY_BYTES, file: "worktree-prune.json" });
    retiredDefinition({ contents: DAILY_BYTES, file: "zz-copy.json" });
    const pass = (): Promise<number> =>
      registerStandingRows({
        deps: { originOf: ORIGINS, recipe: store, writeDiagnostic: () => undefined, writeOut: () => undefined },
        options: { dryRun: false, home, json: false },
      });
    expect([await pass(), await pass()]).toEqual([1, 1]);
    const ambiguous = await store.definitions.get({ home, recipeId: "worktree-prune" });
    expect(ambiguous._unsafeUnwrapErr().code).toBe("RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS");
  });
});

/** One entry-point run against the temp home, every line it printed captured. */
async function run({
  flags,
}: {
  flags: readonly string[];
}): Promise<{ exit: number; out: string[]; diagnostics: string[] }> {
  const out: string[] = [];
  const diagnostics: string[] = [];
  const exit = await runRecipeRegisterStanding({
    argv: ["node", "slopweaver", "automation", "register-standing", ...flags, "--home", home],
    deps: {
      originOf: ORIGINS,
      recipe: store,
      writeDiagnostic: (line) => diagnostics.push(line),
      writeOut: (line) => out.push(line),
    },
  });
  return { diagnostics, exit, out };
}

const REGISTER_ACME = ["--repo", "acme/acme-admin"];

/** Write the two own-repository rows as a pass on one address would have, into the RETIRED definitions directory. */
function seedOwnRows({ repository }: { readonly repository: string }): void {
  const rows = placedStandingRows({
    rows: ownRepositoryStandingRows({ repository, supersededRepositories: [] }),
    workspace: "self",
  });
  for (const row of rows) {
    retiredDefinition({ contents: `${JSON.stringify(row.definition)}\n`, file: `${row.definition.recipeId}.json` });
  }
}

describe("automation register-standing and this install's own repository", () => {
  it("writes every other row on a home declaring no checkout, says why, and exits non-zero", async () => {
    const result = await run({ flags: [] });
    expect(result.exit).toBe(1);
    expect(await storedIds()).toEqual(GENERIC_STANDING_ROWS.map((row) => row.definition.recipeId).toSorted());
    expect(result.diagnostics).toEqual([
      "automation register-standing · OWN REPOSITORY UNRESOLVED — bump-drive-slopweaver and bump-fix-slopweaver are " +
        "not declared on this install, and a stored copy of either still fires as written, compared with nothing: no declared main checkout has a " +
        "repository named slopweaver as its `origin`, and a bare name is never read as a directory — pass an " +
        "absolute path, or ./slopweaver for one relative to here. Declared: none",
    ]);
    expect(await ownRevision()).toBe(undefined);
  });

  it("still says why neither row is declared when the team registry refuses the pass, and writes nothing", async () => {
    mkdirSync(dirname(stateHomePaths({ home }).live.recipe.teamRepositoriesJson), { recursive: true });
    writeFileSync(stateHomePaths({ home }).live.recipe.teamRepositoriesJson, "{", "utf8");
    const result = await run({ flags: [] });
    expect(result.exit).toBe(1);
    expect(await storedIds()).toEqual([]);
    expect(
      result.diagnostics.filter((line) =>
        line.startsWith("automation register-standing · OWN REPOSITORY UNRESOLVED — "),
      ).length,
    ).toBe(1);
    expect(result.diagnostics.length).toBe(2);
  });

  it("says the own repository first in the pass itself, then the registry refusal that ends it", async () => {
    mkdirSync(dirname(stateHomePaths({ home }).live.recipe.teamRepositoriesJson), { recursive: true });
    writeFileSync(stateHomePaths({ home }).live.recipe.retirementsJson, "{", "utf8");
    const diagnostics: string[] = [];
    const exit = await registerPass({
      deps: {
        originOf: ORIGINS,
        recipe: store,
        writeDiagnostic: (line) => diagnostics.push(line),
        writeOut: () => undefined,
      },
      options: { dryRun: false, home, json: false },
    });
    expect(exit).toBe(1);
    expect(diagnostics.length).toBe(2);
    expect(diagnostics[0]).toMatch(/^automation register-standing · OWN REPOSITORY UNRESOLVED — /u);
    expect(diagnostics[1]).toContain(stateHomePaths({ home }).live.recipe.retirementsJson);
  });

  it("writes both rows on the declared checkout's origin and records the address", async () => {
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    expect((await run({ flags: [] })).exit).toBe(0);
    expect(await storedArgv({ recipeId: "bump-drive-slopweaver" })).toEqual([
      "github",
      "bump-drive",
      "--repo",
      "acme/slopweaver",
    ]);
    expect(await storedArgv({ recipeId: "bump-fix-slopweaver" })).toEqual([
      "github",
      "bump-drive",
      "--repo",
      "acme/slopweaver",
      "--dry-run",
    ]);
    expect(unwrap(await readOwnRepositories({ home, ownRepositories: store.ownRepositories }))).toEqual([
      "acme/slopweaver",
    ]);
  });

  it("brings a row holding the compiled-in address forward, the install this defect was found on", async () => {
    seedOwnRows({ repository: SOURCE_REPOSITORY });
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    const result = await run({ flags: [] });
    expect(result.exit).toBe(0);
    expect(await storedArgv({ recipeId: "bump-fix-slopweaver" })).toEqual([
      "github",
      "bump-drive",
      "--repo",
      "acme/slopweaver",
      "--dry-run",
    ]);
    expect(result.out).toContain(
      "wrote bump-fix-slopweaver · recipe-definitions/bump-fix-slopweaver · over an earlier build's untouched row",
    );
  });

  it("follows a later origin move from the recorded address, and settles on a repeat", async () => {
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    expect((await run({ flags: [] })).exit).toBe(0);
    declareMainCheckouts({ home, paths: [widgetsCheckout] });
    expect((await run({ flags: [] })).exit).toBe(0);
    expect(await storedArgv({ recipeId: "bump-drive-slopweaver" })).toEqual([
      "github",
      "bump-drive",
      "--repo",
      "widgets/slopweaver",
    ]);
    expect(unwrap(await readOwnRepositories({ home, ownRepositories: store.ownRepositories }))).toEqual([
      "acme/slopweaver",
      "widgets/slopweaver",
    ]);
    expect((await run({ flags: [] })).out).toContain("-- bump-drive-slopweaver · already in the store");
  });

  it("records no address for rows it found rather than wrote, so a later move leaves them alone", async () => {
    seedOwnRows({ repository: "acme/slopweaver" });
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    expect((await run({ flags: [] })).exit).toBe(0);
    expect(await ownRevision()).toBe(undefined);

    declareMainCheckouts({ home, paths: [widgetsCheckout] });
    expect((await run({ flags: [] })).exit).toBe(0);
    expect(await storedArgv({ recipeId: "bump-drive-slopweaver" })).toEqual([
      "github",
      "bump-drive",
      "--repo",
      "acme/slopweaver",
    ]);
  });

  it("leaves a row on a repository no build wrote exactly as it is", async () => {
    seedOwnRows({ repository: "someone/slopweaver" });
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    const before = await storedDocument({ recipeId: "bump-drive-slopweaver" });
    await run({ flags: [] });
    expect(await storedDocument({ recipeId: "bump-drive-slopweaver" })).toEqual(before);
    expect(JSON.stringify(before)).toContain("someone/slopweaver");
  });

  it("records no address on --dry-run, and names the row it would write", async () => {
    declareMainCheckouts({ home, paths: [acmeCheckout] });
    const result = await run({ flags: ["--dry-run"] });
    expect(result.exit).toBe(0);
    expect(result.out).toContain("would write bump-fix-slopweaver · recipe-definitions/bump-fix-slopweaver");
    expect(await storedIds()).toEqual([]);
    expect(await ownRevision()).toBe(undefined);
  });
});

describe("automation register-standing with a team repository", () => {
  beforeEach(() => {
    declareMainCheckouts({ home, paths: [acmeCheckout] });
  });

  it("writes the generic and own-repository rows on a home with no registration, and no registry", async () => {
    const result = await run({ flags: [] });
    expect(result.exit).toBe(0);
    expect(await storedIds()).toEqual(
      [
        ...GENERIC_STANDING_ROWS.map((row) => row.definition.recipeId),
        "bump-drive-slopweaver",
        "bump-fix-slopweaver",
      ].toSorted(),
    );
    expect(await teamRevision()).toBe(undefined);
  });

  it("registers the repository, then writes its two rows beside the generic ones and no top-up", async () => {
    const result = await run({ flags: REGISTER_ACME });
    expect(result.exit).toBe(0);
    expect(result.out[0]).toBe("automation register-standing · registered team repository acme/acme-admin");
    expect(unwrap(await store.teamRepositories.read({ home }))).toEqual({
      document: { repositories: [{ repository: "acme/acme-admin" }], schemaVersion: 2 },
      revision: 1,
    });
    expect((await storedIds()).filter((recipeId) => recipeId.includes("acme-admin"))).toEqual([
      "bump-drive-acme-admin",
      "error-tracking-batch-acme-admin",
    ]);
  });

  it("is a no-op on a repeat, the registry unchanged", async () => {
    await run({ flags: REGISTER_ACME });
    const again = await run({ flags: REGISTER_ACME });
    expect(again.exit).toBe(0);
    expect(again.out[0]).toBe("automation register-standing · already registered team repository acme/acme-admin");
    expect(await teamRevision()).toBe(1);
  });

  it("writes neither the registry nor a definition on --dry-run, and says what it would register", async () => {
    const result = await run({ flags: [...REGISTER_ACME, "--dry-run"] });
    expect(result.exit).toBe(0);
    expect(result.out[0]).toBe("automation register-standing · would register team repository acme/acme-admin");
    expect(result.out).toContain("would write bump-drive-acme-admin · recipe-definitions/bump-drive-acme-admin");
    expect(await storedIds()).toEqual([]);
    expect(await teamRevision()).toBe(undefined);
  });

  it("refuses a malformed registry with nothing written, never reading it as none registered", async () => {
    const registry = stateHomePaths({ home }).live.recipe.teamRepositoriesJson;
    mkdirSync(dirname(stateHomePaths({ home }).live.recipe.teamRepositoriesJson), { recursive: true });
    writeFileSync(registry, "{", "utf8");
    const result = await run({ flags: REGISTER_ACME });
    expect(result.exit).toBe(1);
    expect(result.diagnostics.length).toBe(1);
    expect(result.diagnostics[0]).toContain(
      `automation register-standing · the team repository registry at ${registry} is malformed: `,
    );
    expect(await storedIds()).toEqual([]);
  });

  it("refuses the retired top-up actor flags as unknown, before touching the store", async () => {
    const author = await run({ flags: [...REGISTER_ACME, "--author", "someone"] });
    const renovate = await run({ flags: [...REGISTER_ACME, "--renovate-author", "app/renovate"] });
    expect([author.exit, renovate.exit]).toEqual([2, 2]);
    expect(author.diagnostics[0]).toBe("unknown flag: --author");
    expect(renovate.diagnostics[0]).toBe("unknown flag: --renovate-author");
    expect(await storedIds()).toEqual([]);
  });

  it("refuses a repository that is not one owner/name pair before touching the store", async () => {
    const result = await run({ flags: ["--repo", "acme-admin"] });
    expect(result.exit).toBe(2);
    expect(result.diagnostics[0]).toBe("--repo: one `owner/name` pair with no whitespace");
    expect(await teamRevision()).toBe(undefined);
  });

  it("brings an install's untouched unplaced team rows forward to team, and leaves its own top-up as it was", async () => {
    const unplaced = teamStandingRows({ repository: "acme/acme-admin" }).map((row) => row.definition);
    const topup = {
      ...unplaced[0]!,
      params: { argv: ["vulnerability-fix", "topup", "--repo", "acme/acme-admin", "--title-contains", "(CVSS "] },
      recipeId: "vulnerability-fix-topup-acme-admin",
    };
    const ids = [...unplaced, topup].map((definition) => {
      retiredDefinition({ contents: `${JSON.stringify(definition)}\n`, file: `${definition.recipeId}.json` });
      return definition.recipeId;
    });
    const topupBefore = await storedDocument({ recipeId: topup.recipeId });
    expect((await run({ flags: REGISTER_ACME })).exit).toBe(0);
    const stored = await Promise.all(ids.map((recipeId) => storedDocument({ recipeId })));
    expect(stored.map((definition) => (definition as { workspace?: string }).workspace)).toEqual([
      "team",
      "team",
      undefined,
    ]);
    expect(await storedDocument({ recipeId: topup.recipeId })).toEqual(topupBefore);
  });

  it("leaves an install's existing team rows, and its own top-up definition, as they were", async () => {
    const declared = placedStandingRows({
      rows: teamStandingRows({ repository: "acme/acme-admin" }),
      workspace: "team",
    });
    const [drive] = declared;
    const topup = {
      ...drive!.definition,
      params: { argv: ["vulnerability-fix", "topup", "--repo", "acme/acme-admin", "--title-contains", "(CVSS "] },
      recipeId: "vulnerability-fix-topup-acme-admin",
    };
    const seeded = [...declared.map((row) => row.definition), topup].map((definition) => {
      retiredDefinition({ contents: `${JSON.stringify(definition)}\n`, file: `${definition.recipeId}.json` });
      return { document: JSON.parse(JSON.stringify(definition)) as unknown, recipeId: definition.recipeId };
    });
    const result = await run({ flags: REGISTER_ACME });
    expect(result.exit).toBe(0);
    expect(await Promise.all(seeded.map((row) => storedDocument({ recipeId: row.recipeId })))).toEqual(
      seeded.map((row) => row.document),
    );
    expect(seeded.map((row) => result.out.includes(`-- ${row.recipeId} · already in the store`))).toEqual([
      true,
      true,
      false,
    ]);
  });
});
