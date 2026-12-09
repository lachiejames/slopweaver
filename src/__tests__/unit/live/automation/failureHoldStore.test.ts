/**
 * The effectful half of a FAILURE HOLD over the recipe registers' in-memory stores: placing one, never replacing a
 * standing one, writing only the `hold` key, keeping a hold through a whole-definition write, and reading whether a
 * row is held NOW off its stored row and the board. A row is seeded through the register's real one-time import of
 * the throwaway home's RETIRED definitions directory.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION, type RecipeDefinition } from "../../../../live/automation/definition.js";
import { loadRecipeDefinitions } from "../../../../live/automation/definitionStore.js";
import {
  placeFailureHold,
  recipeBoardOf,
  rowHeldNow,
  writeDefinitionKeepingHold,
} from "../../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../../live/automation/ports.js";
import { writeAutomationRetirements } from "../../../../live/automation/retirementStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeStorePorts } from "../../../recipeStorePortsFake.js";

const RECIPE = "resync-atlas-vanta";
const FINDING = "recipe-failing-resync-atlas-vanta-a1";
const NOW = "2026-09-29T02:05:00.000Z";

const DEFINITION: RecipeDefinition = {
  cadence: "0 2 * * *",
  destination: { kind: "local-atlas" },
  effect: "read",
  enabled: true,
  kind: "verb-run",
  onMissed: "skip",
  params: { argv: ["atlas", "vanta", "sync"] },
  recipeId: RECIPE,
  schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
};

let home = "";
let store: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "failure-hold-"));
  store = memoryRecipeStorePorts();
  mkdirSync(stateHomePaths({ home }).live.recipe.definitionsDir, { recursive: true });
  mkdirSync(stateHomePaths({ home }).handovers, { recursive: true });
  mkdirSync(stateHomePaths({ home }).runs, { recursive: true });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Seed the row's RETIRED file exactly as given — raw, so a key this build does not know can ride along. */
function writeDefinition({ value }: { value: Record<string, unknown> }): void {
  const path = join(stateHomePaths({ home }).live.recipe.definitionsDir, `${RECIPE}.json`);
  writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
}

/** The row's stored document. */
async function readDefinition(): Promise<Record<string, unknown>> {
  return unwrap(await store.definitions.get({ home, recipeId: RECIPE }))!.document as Record<string, unknown>;
}

/** Why the row is held now, over this test's store. */
function heldNow(): ReturnType<typeof rowHeldNow> {
  return rowHeldNow({ definitions: store.definitions, home, recipeId: RECIPE, retirements: store.retirements });
}

/** A board row for a finding, settled as given — the full front-matter a real finding carries. */
function findingRow({ slug, settlement, witness }: { slug: string; settlement?: string; witness?: string }): void {
  // A decline carries the owner's reason, or the row does not read at all — and an unread row is held for THAT.
  const settled =
    settlement === undefined
      ? []
      : [`settlement: ${settlement}`, `settlementWitness: ${witness!}`, 'settlementReason: "declined by the owner"'];
  writeFileSync(
    join(stateHomePaths({ home }).handovers, `${slug}.md`),
    [
      "---",
      `slug: ${slug}`,
      "kind: ask",
      'summary: "a recipe failed"',
      "status: ready",
      "askedIso: 2026-09-29T02:05:00.000Z",
      "origin: finding",
      "observedBy: recipe run-due",
      "evidence: [a log line]",
      "blockedBy: []",
      "artifact: null",
      "doneWhen: []",
      ...settled,
      "---",
      "# finding",
      "",
    ].join("\n"),
  );
}

/** A plain board row at the given status — what a `filed` settlement's witness is. */
function plainRow({ slug, status }: { slug: string; status: string }): void {
  writeFileSync(
    join(stateHomePaths({ home }).handovers, `${slug}.md`),
    `---\nslug: ${slug}\nstatus: ${status}\n---\n# doc\n`,
  );
}

/** Place a failure hold on the row, as a failed firing would. */
function place({
  finding = FINDING,
  nowIso = NOW,
  reason = "held by the store",
}: { finding?: string; nowIso?: string; reason?: string } = {}): ReturnType<typeof placeFailureHold> {
  return placeFailureHold({ definitions: store.definitions, finding, home, nowIso, reason, recipeId: RECIPE });
}

describe("placeFailureHold", () => {
  it("holds a row nothing holds, naming the finding", async () => {
    writeDefinition({ value: { ...DEFINITION } });

    expect(unwrap(await place())).toEqual({ kind: "placed" });
    expect((await readDefinition())["hold"]).toEqual({
      askedIso: NOW,
      clearedBy: null,
      finding: FINDING,
      reason: "held by the store",
    });
  });

  it("writes ONLY the hold key — a field this build does not know survives, and no default is written back", async () => {
    const { onMissed: _onMissed, params: _params, ...bare } = DEFINITION;
    writeDefinition({ value: { ...bare, fromANewerBuild: "kept" } });

    unwrap(await place());
    const after = await readDefinition();
    expect(after["fromANewerBuild"]).toBe("kept");
    expect(Object.keys(after).toSorted()).toEqual([...Object.keys(bare), "fromANewerBuild", "hold"].toSorted());
  });

  it("never replaces a standing failure hold, answering the finding it already names", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());

    const second = await place({
      finding: "recipe-failing-resync-atlas-vanta-a2",
      nowIso: "2026-09-30T02:05:00.000Z",
      reason: "a second failure",
    });

    expect(unwrap(second)).toEqual({ finding: FINDING, kind: "already" });
    expect(((await readDefinition())["hold"] as { finding: string }).finding).toBe(FINDING);
  });

  it("never replaces the owner's own hold, and says so", async () => {
    const owner = { askedIso: "2026-09-28T00:00:00.000Z", clearedBy: null, reason: "the owner's hold" };
    writeDefinition({ value: { ...DEFINITION, hold: owner } });

    expect(unwrap(await place())).toEqual({ kind: "owner-held" });
    expect((await readDefinition())["hold"]).toEqual(owner);
  });

  it("replaces a failure hold whose finding says the fix landed — a fresh failure is a fresh finding", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ settlement: "answered", slug: FINDING, witness: "#1580" });

    const second = await place({
      finding: "recipe-failing-resync-atlas-vanta-a9",
      nowIso: "2026-09-30T02:05:00.000Z",
      reason: "failed again after the fix",
    });

    expect(unwrap(second)).toEqual({ kind: "placed" });
    expect(((await readDefinition())["hold"] as { finding: string }).finding).toBe(
      "recipe-failing-resync-atlas-vanta-a9",
    );
  });

  it("refuses HOLD_NOT_PLACED, naming the row, when the register holds no definition for it", async () => {
    const refused = unwrapErr(await place());
    expect(refused.code).toBe("HOLD_NOT_PLACED");
    expect(refused.message).toContain(`recipe-definitions/${RECIPE}`);
  });
});

describe("rowHeldNow", () => {
  it("answers null for a row nothing holds", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    expect(await heldNow()).toBe(null);
  });

  it("answers null when the row is gone — the take's own roster already parsed it", async () => {
    expect(await heldNow()).toBe(null);
  });

  it("answers the owner's own hold's reason", async () => {
    writeDefinition({
      value: { ...DEFINITION, hold: { askedIso: NOW, clearedBy: null, reason: "the owner's hold" } },
    });
    expect(await heldNow()).toBe("the owner's hold");
  });

  it("answers the finding's line while the finding is unsettled", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ slug: FINDING });
    expect(await heldNow()).toContain(`its finding ${FINDING} is ready and unsettled`);
  });

  it("answers null once the finding is settled answered", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ settlement: "answered", slug: FINDING, witness: "#1580" });
    expect(await heldNow()).toBe(null);
  });

  it("keeps holding a finding settled declined", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ settlement: "declined", slug: FINDING, witness: "not worth fixing" });
    expect(await heldNow()).toContain("settled declined");
  });

  it("holds a finding filed as another row until that row is done", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ settlement: "filed", slug: FINDING, witness: "the-fix" });
    plainRow({ slug: "the-fix", status: "in-progress" });
    expect(await heldNow()).toContain("which is in-progress — held until that row is done");

    plainRow({ slug: "the-fix", status: "done" });
    expect(await heldNow()).toBe(null);
  });

  it("holds a row retired after a dispatcher loaded it, though its row is gone", async () => {
    unwrap(
      await writeAutomationRetirements({
        entries: [
          {
            anchor: "talk:acme-turn",
            recipeId: RECIPE,
            retiredAtIso: NOW,
            why: "not this install's",
            words: "turn it off",
          },
        ],
        expectedRevision: undefined,
        home,
        retirements: store.retirements,
      }),
    );
    expect(await heldNow()).toBe(
      `${RECIPE} is retired on this install (\`slopweaver automation retire ${RECIPE} --undo\` restores it)`,
    );
  });

  it("holds every row while the retirement registry will not read", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    const path = stateHomePaths({ home }).live.recipe.retirementsJson;
    writeFileSync(path, "{not json", "utf8");
    expect(await heldNow()).toContain("not taken — ");
  });
});

describe("loadRecipeDefinitions — the lifted and the stored view", () => {
  it("derives findingState only when handed the board, and never stores it", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());
    findingRow({ settlement: "answered", slug: FINDING, witness: "#1580" });

    const lifted = unwrap(
      await loadRecipeDefinitions({ board: recipeBoardOf({ home }), definitions: store.definitions, home }),
    );
    const stored = unwrap(await loadRecipeDefinitions({ board: null, definitions: store.definitions, home }));

    expect(lifted.definitions[0]!.hold!.findingState).toEqual({
      held: false,
      line: `its finding ${FINDING} was settled answered (#1580)`,
      stage: { kind: "landed" },
    });
    expect(stored.definitions[0]!.hold!.findingState).toBe(undefined);
    expect((await readDefinition())["hold"]).toEqual({
      askedIso: NOW,
      clearedBy: null,
      finding: FINDING,
      reason: "held by the store",
    });
  });
});

describe("writeDefinitionKeepingHold", () => {
  /** Write a re-derived row whole, keeping the stored hold and `enabled`. */
  function keep({ definition }: { definition: RecipeDefinition }): ReturnType<typeof writeDefinitionKeepingHold> {
    return writeDefinitionKeepingHold({ definition, definitions: store.definitions, home, nowIso: NOW });
  }

  it("writes a new row whole, reporting nothing replaced", async () => {
    const written = unwrap(await keep({ definition: DEFINITION }));
    expect(written.replaced).toBe(false);
    expect((await readDefinition())["recipeId"]).toBe(RECIPE);
    expect((await readDefinition())["hold"]).toBe(undefined);
  });

  it("carries the hold already stored through a re-derived row", async () => {
    writeDefinition({ value: { ...DEFINITION } });
    unwrap(await place());

    const written = unwrap(await keep({ definition: { ...DEFINITION, cadence: "0 3 * * *" } }));

    expect(written.replaced).toBe(true);
    expect((await readDefinition())["cadence"]).toBe("0 3 * * *");
    expect(((await readDefinition())["hold"] as { finding: string }).finding).toBe(FINDING);
  });

  it("carries a disabled row's `enabled: false` through a re-derived row that declares it on", async () => {
    writeDefinition({ value: { ...DEFINITION, enabled: false } });

    const written = unwrap(await keep({ definition: { ...DEFINITION, cadence: "0 3 * * *" } }));

    expect(written.written.enabled).toBe(false);
    expect((await readDefinition())["enabled"]).toBe(false);
    expect((await readDefinition())["cadence"]).toBe("0 3 * * *");
  });
});
