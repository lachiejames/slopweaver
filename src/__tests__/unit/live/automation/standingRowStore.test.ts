/**
 * `writeStandingRows` over the definitions register's in-memory store: an absent declared row is created, a row the
 * read found present is left, an earlier build's untouched row is brought forward by one compare-and-set, and every
 * row this build's own reader refuses is refused rather than written. An occupied key is seeded through the register's
 * real one-time import of the throwaway home's RETIRED definitions directory.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../../live/automation/definition.js";
import { failureFindingSlug, failureHoldReason } from "../../../../live/automation/failureHold.js";
import { RESYNC_KIND } from "../../../../live/automation/kinds.js";
import type { StandingRow } from "../../../../live/automation/standingRow.js";
import { standingRowLines, writeStandingRows } from "../../../../live/automation/standingRowStore.js";
import { VERB_RUN_KIND } from "../../../../live/automation/verbRun.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";

const ROW: StandingRow = {
  definition: {
    cadence: "0 4 * * *",
    destination: { kind: "local-atlas" },
    effect: "read-write",
    enabled: true,
    kind: VERB_RUN_KIND,
    onMissed: "skip",
    params: { argv: ["worktree", "prune", "--apply"] },
    recipeId: "worktree-prune",
    schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
  },
  why: "nothing else removes a worktree",
};

/** Where every outcome names the row it wrote. */
const ROW_PATH = "recipe-definitions/worktree-prune";

let home = "";
let register = memoryRecipeDefinitionRegister();
let definitions = memoryRecipeDefinitionPort({ register });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "standing-rows-"));
  register = memoryRecipeDefinitionRegister();
  definitions = memoryRecipeDefinitionPort({ register });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Seed the row's key with a RETIRED file, imported into the register on its first read. */
function seeded({ text }: { text: string }): void {
  const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "worktree-prune.json"), text, "utf8");
}

/** The row's stored document, or `undefined` when the register holds none. */
async function stored(): Promise<unknown> {
  return unwrap(await definitions.get({ home, recipeId: "worktree-prune" }))?.document;
}

/** One pass over `rows`, against this test's register. */
function pass({
  absentIds = [],
  dryRun = false,
  rows,
  supersededIds = [],
}: {
  absentIds?: readonly string[];
  dryRun?: boolean;
  rows: readonly StandingRow[];
  supersededIds?: readonly string[];
}): ReturnType<typeof writeStandingRows> {
  return writeStandingRows({ absentIds, ambiguousIds: [], definitions, dryRun, home, rows, supersededIds });
}

describe("writeStandingRows", () => {
  it("writes an absent row and reports the row it wrote", async () => {
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], rows: [ROW] }));
    expect(report.outcomes).toEqual([{ kind: "created", path: ROW_PATH, recipeId: "worktree-prune" }]);
  });

  it("writes the declared definition whole, so the store holds what the build declared", async () => {
    unwrap(await pass({ absentIds: ["worktree-prune"], rows: [ROW] }));
    expect(await stored()).toEqual(ROW.definition);
  });

  it("writes NOTHING on a dry run while still reporting what it would have written", async () => {
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], dryRun: true, rows: [ROW] }));
    expect(report.outcomes).toEqual([{ kind: "created", path: ROW_PATH, recipeId: "worktree-prune" }]);
    expect(report.dryRun).toBe(true);
    expect(await stored()).toBe(undefined);
  });

  it("leaves a row the read already found present exactly where it is", async () => {
    seeded({ text: '{"somebody":"else"}' });
    const report = unwrap(await pass({ rows: [ROW] }));
    expect(report.outcomes).toEqual([{ kind: "present", recipeId: "worktree-prune" }]);
    expect(await stored()).toEqual({ somebody: "else" });
  });

  it("REFUSES to write over a key that is occupied even when the read called the id absent, and says why", async () => {
    seeded({ text: '{"half":"written"}' });
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], rows: [ROW] }));
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    const refused = report.outcomes.find((outcome) => outcome.kind === "refused")!;
    expect(refused.reason).toBe(
      `the read of the store found no row \`worktree-prune\` and one stands at ${ROW_PATH} now — left as it is, ` +
        "because a row this verb did not see is somebody's work",
    );
    expect(await stored()).toEqual({ half: "written" });
  });

  it("reports an empty pass for an empty declaration", async () => {
    const report = unwrap(await pass({ rows: [] }));
    expect(report.outcomes).toEqual([]);
  });
});

describe("standingRowLines", () => {
  it("prints a written row and a tally naming how many were written", () => {
    const lines = standingRowLines({
      report: { dryRun: false, outcomes: [{ kind: "created", path: ROW_PATH, recipeId: "worktree-prune" }] },
    });
    expect(lines).toEqual([
      `wrote worktree-prune · ${ROW_PATH}`,
      "automation register-standing · 1 written · 0 refused · 1 row(s) declared",
    ]);
  });

  it("says WOULD write on a dry run, so a report can never be read as an act", () => {
    const lines = standingRowLines({
      report: { dryRun: true, outcomes: [{ kind: "created", path: ROW_PATH, recipeId: "worktree-prune" }] },
    });
    expect(lines).toEqual([
      `would write worktree-prune · ${ROW_PATH}`,
      "automation register-standing · 1 to write · 0 refused · 1 row(s) declared",
    ]);
  });

  it("counts a refusal in the tally rather than only in its own line", () => {
    const lines = standingRowLines({
      report: {
        dryRun: false,
        outcomes: [
          { kind: "present", recipeId: "alerts-digest" },
          { kind: "refused", reason: "something stands there", recipeId: "worktree-prune" },
        ],
      },
    });
    expect(lines).toEqual([
      "-- alerts-digest · already in the store",
      "!! worktree-prune · something stands there",
      "automation register-standing · 0 written · 1 refused · 2 row(s) declared",
    ]);
  });
});

describe("writeStandingRows over an earlier build's row", () => {
  /** The file an install holds from the daily declaration, byte for byte as `register-standing` wrote it. */
  const DAILY_BYTES =
    '{"cadence":"0 4 * * *","destination":{"kind":"local-atlas"},"effect":"read-write","enabled":true,' +
    '"kind":"verb-run","onMissed":"skip","params":{"argv":["worktree","prune","--apply"]},' +
    '"recipeId":"worktree-prune","schemaVersion":1}\n';
  const HOURLY: StandingRow = {
    ...ROW,
    definition: { ...ROW.definition, cadence: "0 * * * *" },
    supersedes: [ROW.definition],
  };

  /** One bring-forward pass. */
  const forward = ({ dryRun = false, row = HOURLY }: { dryRun?: boolean; row?: StandingRow } = {}): ReturnType<
    typeof writeStandingRows
  > => pass({ dryRun, rows: [row], supersededIds: ["worktree-prune"] });

  it("brings the daily row forward to the hourly declaration", async () => {
    seeded({ text: DAILY_BYTES });
    const report = unwrap(await forward());
    expect(report.outcomes).toEqual([{ kind: "brought-forward", path: ROW_PATH, recipeId: "worktree-prune" }]);
    expect(await stored()).toEqual(HOURLY.definition);
  });

  it("REFUSES when the row was edited after the read called it superseded, and leaves the edit", async () => {
    const paused = DAILY_BYTES.replace('"enabled":true', '"enabled":false');
    seeded({ text: paused });
    const report = unwrap(await forward());
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    expect(await stored()).toEqual(JSON.parse(paused));
  });

  it("REFUSES over a row that is not the earlier shape, rather than reading it as one", async () => {
    seeded({ text: '{"half":"written"}' });
    const report = unwrap(await forward());
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    expect(await stored()).toEqual({ half: "written" });
  });

  it("REFUSES, once and without retrying, when another writer moved the row between its re-read and its write", async () => {
    seeded({ text: DAILY_BYTES });
    unwrap(await definitions.get({ home, recipeId: "worktree-prune" }));
    register.failNext({ code: "revisionConflict" });
    const writesBefore = register.store.writes;

    const report = unwrap(await forward());

    expect(report.outcomes).toEqual([
      { kind: "refused", reason: `${ROW_PATH} moved under this write — left as it is`, recipeId: "worktree-prune" },
    ]);
    expect(register.store.writes - writesBefore).toBe(1);
    expect(await stored()).toEqual(JSON.parse(DAILY_BYTES));
  });

  it("brings a row the store held on a FAILURE forward, carrying the hold so it stands until its finding settles", async () => {
    const slotIso = "2026-11-03T04:00:00.000Z";
    const finding = failureFindingSlug({ attempt: 1, recipeId: "worktree-prune", slotIso });
    const hold = {
      askedIso: "2026-11-03T06:58:20.401Z",
      clearedBy: null,
      finding,
      reason: failureHoldReason({ attempt: 1, finding, recipeId: "worktree-prune", slotIso, what: "exit 1" }),
    };
    seeded({ text: DAILY_BYTES.replace('"kind":"verb-run"', `"hold":${JSON.stringify(hold)},"kind":"verb-run"`) });
    const report = unwrap(await forward());
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["brought-forward"]);
    expect(await stored()).toEqual({ ...HOURLY.definition, hold });
  });

  it("REFUSES over a row the owner held — an owner hold carries no finding, and is the owner's word", async () => {
    const ownerHold = '"hold":{"askedIso":"2026-11-03T06:58:20.401Z","clearedBy":null,"reason":"wait for me"},';
    const held = DAILY_BYTES.replace('"kind":"verb-run"', `${ownerHold}"kind":"verb-run"`);
    seeded({ text: held });
    const report = unwrap(await forward());
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    expect(await stored()).toEqual(JSON.parse(held));
  });

  it("writes nothing on a dry run while reporting the row it would bring forward", async () => {
    seeded({ text: DAILY_BYTES });
    const report = unwrap(await forward({ dryRun: true }));
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["brought-forward"]);
    expect(await stored()).toEqual(JSON.parse(DAILY_BYTES));
  });

  it("prints the row brought forward and counts it as written", () => {
    const lines = standingRowLines({
      report: { dryRun: false, outcomes: [{ kind: "brought-forward", path: ROW_PATH, recipeId: "worktree-prune" }] },
    });
    expect(lines).toEqual([
      `wrote worktree-prune · ${ROW_PATH} · over an earlier build's untouched row`,
      "automation register-standing · 1 written · 0 refused · 1 row(s) declared",
    ]);
  });
});

describe("writeStandingRows over a row this build's own reader refuses", () => {
  const UNKNOWN: StandingRow = { ...ROW, definition: { ...ROW.definition, kind: "no-such-kind" } };
  const UNKNOWN_REASON =
    "this build's own reader refuses the declared row, so it is not written — recipe 'worktree-prune' names " +
    "kind 'no-such-kind', which this build does not register — a newer build may, so run `slopweaver automation " +
    "due` from a checkout current with origin/main before treating the row as broken";

  it("REFUSES to create a row naming a kind this build does not register, and writes no row", async () => {
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], rows: [UNKNOWN] }));
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    expect(await stored()).toBe(undefined);
  });

  it("refuses on a dry run too, naming the reader's own failure, and writes no row", async () => {
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], dryRun: true, rows: [UNKNOWN] }));
    expect(report.outcomes).toEqual([{ kind: "refused", reason: UNKNOWN_REASON, recipeId: "worktree-prune" }]);
    expect(await stored()).toBe(undefined);
  });

  it("judges the document it would write, so a definition that serialises differently is refused", async () => {
    const disguised = {
      ...ROW.definition,
      toJSON: (): unknown => ({ ...ROW.definition, kind: "no-such-kind" }),
    };
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], rows: [{ ...ROW, definition: disguised }] }));
    expect(report.outcomes).toEqual([{ kind: "refused", reason: UNKNOWN_REASON, recipeId: "worktree-prune" }]);
    expect(await stored()).toBe(undefined);
  });

  it("REFUSES to bring an earlier build's row forward to a declaration this build cannot read", async () => {
    seeded({ text: `${JSON.stringify(ROW.definition)}\n` });
    const report = unwrap(
      await pass({ rows: [{ ...UNKNOWN, supersedes: [ROW.definition] }], supersededIds: ["worktree-prune"] }),
    );
    expect(report.outcomes.map((outcome) => outcome.kind)).toEqual(["refused"]);
    expect(await stored()).toEqual(ROW.definition);
  });

  it("REFUSES a row declaring more effect than its kind is capable of", async () => {
    const overreach: StandingRow = { ...ROW, definition: { ...ROW.definition, kind: RESYNC_KIND } };
    const report = unwrap(await pass({ absentIds: ["worktree-prune"], dryRun: true, rows: [overreach] }));
    expect(report.outcomes).toEqual([
      {
        kind: "refused",
        reason:
          "this build's own reader refuses the declared row, so it is not written — recipe 'worktree-prune' " +
          "declares effect 'read-write' but kind 'resync' is only capable of 'read' — declare the same or less, " +
          "never more",
        recipeId: "worktree-prune",
      },
    ]);
  });
});
