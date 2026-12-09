/**
 * `readRecipeDefinitionRuns` / `recordRecipeDefinitionRun` — the last-run stamp `definitionDue.ts` needs — over
 * the REAL port and register orchestration with an in-memory store (`recipeStore/definitionRunFake.ts`), plus the
 * pure merge they share.
 *
 * The concurrency cases are the reason this file matters more than its size suggests. `recordRecipeDefinitionRun`
 * used to merge the row into a map its CALLER had read, so a stamp written between that read and this write
 * was erased — and an erased stamp makes the row due again, which for an `alert-summary` row is a second
 * card in a channel. Each case below is written so it goes RED against that shape.
 *
 * deleted-with-code: runsFileUnreadable
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { acquireOperationLock } from "../../../../admit/operationLock.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_RUNS_LOCK_KEY } from "../../../../live/automation/definitionRunPort.js";
import {
  lastRecipeRun,
  mergeRecipeDefinitionRun,
  RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
  readRecipeDefinitionRuns,
  recordRecipeDefinitionRun,
} from "../../../../live/automation/definitionRunStore.js";
import { RecipeErrors, recipeErrorLines } from "../../../../live/automation/errors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryDefinitionRunPort } from "../../../recipeStore/definitionRunFake.js";

const dirs: string[] = [];

/** One throwaway home, removed after the test that minted it. */
function sandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), "runs-"));
  dirs.push(dir);
  return dir;
}

/** The retired runs file under `home`, written as a build before the move left it. */
function retiredRunsFile({ home, text }: { home: string; text: string }): string {
  const path = stateHomePaths({ home }).live.recipe.definitionRunsJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
  return path;
}

/** The instant every lock attempt in this file is judged at; no case here depends on lock staleness. */
const AT = "2026-09-15T08:00:00.000Z";

afterEach(() => {
  dirs.splice(0).forEach((dir) => {
    rmSync(dir, { force: true, recursive: true });
  });
});

describe("readRecipeDefinitionRuns", () => {
  it("reads no row and no retired file as an empty map rather than a failure", async () => {
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home: sandbox() }));
    expect(runs).toEqual({});
  });

  it("reads back what was recorded", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    const run = { exitCode: 0, lastRunAtIso: "2026-09-08T12:05:00.000Z", watermarkIso: "2026-09-08T12:00:00.000Z" };
    unwrap(
      await recordRecipeDefinitionRun({ definitionRuns, home, nowIso: AT, recipeId: "atlas-rolling-window", run }),
    );
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }));
    expect(runs["atlas-rolling-window"]).toEqual({ ...run, firstSucceededIso: "2026-09-08T12:05:00.000Z" });
  });

  it("refuses a retired entry it cannot read rather than dropping it", async () => {
    const home = sandbox();
    const path = retiredRunsFile({
      home,
      text: JSON.stringify({
        runs: { one: { exitCode: "zero", lastRunAtIso: "2026-09-08T12:05:00.000Z" } },
        schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
      }),
    });
    const read = await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home });
    expect(unwrapErr(read)).toEqual(
      recipeErrorLines({ error: RecipeErrors.runEntryUnreadable({ path, recipeId: "one" }) }),
    );
    expect(unwrapErr(read)[0]).toContain("unreadable entry for recipe 'one'");
  });

  it("reads back a dead firing's cause, so it outlives the ledger row it was settled from", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    const run = {
      exitCode: 1,
      failureCause: "ATTEMPTS_EXHAUSTED: slack post: channel_not_found",
      failureSlotIso: "2026-09-08T12:00:00.000Z",
      lastRunAtIso: "2026-09-08T12:05:00.000Z",
      watermarkIso: "2026-09-08T12:00:00.000Z",
    };
    unwrap(await recordRecipeDefinitionRun({ definitionRuns, home, nowIso: AT, recipeId: "knock-alerts", run }));
    expect(unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }))["knock-alerts"]).toEqual(run);
  });

  it("imports an entry written before the cause existed as carrying none, never refusing it", async () => {
    const home = sandbox();
    retiredRunsFile({
      home,
      text: JSON.stringify({
        runs: {
          one: { exitCode: 1, lastRunAtIso: "2026-09-08T12:05:00.000Z", watermarkIso: "2026-09-08T12:00:00.000Z" },
        },
        schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
      }),
    });
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home }));
    expect(runs["one"]).toEqual({
      exitCode: 1,
      lastRunAtIso: "2026-09-08T12:05:00.000Z",
      watermarkIso: "2026-09-08T12:00:00.000Z",
    });
  });

  it("takes the finish instant as the watermark of an entry that recorded no slot, so its verdict does not move", async () => {
    const home = sandbox();
    retiredRunsFile({
      home,
      text: JSON.stringify({
        runs: { one: { exitCode: 0, lastRunAtIso: "2026-09-08T12:05:00.000Z" } },
        schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
      }),
    });
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home }));
    expect(runs["one"]).toEqual({
      exitCode: 0,
      lastRunAtIso: "2026-09-08T12:05:00.000Z",
      watermarkIso: "2026-09-08T12:05:00.000Z",
    });
  });

  it("refuses a retired entry whose watermark is not an instant rather than guessing one", async () => {
    const home = sandbox();
    const path = retiredRunsFile({
      home,
      text: JSON.stringify({
        runs: { one: { exitCode: 0, lastRunAtIso: "2026-09-08T12:05:00.000Z", watermarkIso: 7 } },
        schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
      }),
    });
    const read = await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home });
    expect(unwrapErr(read)).toEqual(
      recipeErrorLines({ error: RecipeErrors.runEntryUnreadable({ path, recipeId: "one" }) }),
    );
    expect(unwrapErr(read)[0]).toContain("unreadable entry for recipe 'one'");
  });

  it("refuses a retired file this build did not write, rather than reading it as never-ran", async () => {
    const home = sandbox();
    const path = retiredRunsFile({ home, text: JSON.stringify({ runs: {}, schemaVersion: 99 }) });
    const read = await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home });
    expect(unwrapErr(read)).toEqual(
      recipeErrorLines({
        error: RecipeErrors.runsFileWrongSchema({ expected: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION, path }),
      }),
    );
    expect(unwrapErr(read)[0]).toContain("is not a definition-runs file");
  });

  it("refuses a retired file that is not JSON", async () => {
    const home = sandbox();
    retiredRunsFile({ home, text: "{not json" });
    const read = await readRecipeDefinitionRuns({ definitionRuns: memoryDefinitionRunPort(), home });
    expect(unwrapErr(read)[0]).toContain("is not valid JSON");
  });
});

describe("recordRecipeDefinitionRun", () => {
  it("leaves every other row's stamp alone when one row runs", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "first",
        run: { exitCode: 0, lastRunAtIso: "2026-09-08T12:00:00.000Z", watermarkIso: "2026-09-08T12:00:00.000Z" },
      }),
    );
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "second",
        run: { exitCode: 1, lastRunAtIso: "2026-09-08T13:00:00.000Z", watermarkIso: "2026-09-08T13:00:00.000Z" },
      }),
    );
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }));
    expect(Object.keys(runs).toSorted()).toEqual(["first", "second"]);
    expect(runs["first"]!.lastRunAtIso).toBe("2026-09-08T12:00:00.000Z");
    expect(runs["second"]!.exitCode).toBe(1);
  });

  it("keeps a stamp another writer landed after this tick read the register", async () => {
    // The measured failure, reproduced: tick A reads the register, tick B stamps `growth-ops` while A is still
    // running its row, then A stamps `knock-alerts`. `runsAtTickStart` is what A used to carry into its write,
    // and carrying it is what erased B's row. The assertion on `growth-ops` is the witness.
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "store-backup-daily",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T01:46:00.000Z", watermarkIso: "2026-09-15T01:46:00.000Z" },
      }),
    );
    const runsAtTickStart = unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }));
    expect(Object.keys(runsAtTickStart)).toEqual(["store-backup-daily"]);
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "growth-ops",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T03:07:00.000Z", watermarkIso: "2026-09-15T03:07:00.000Z" },
      }),
    );
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "knock-alerts",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T03:08:00.000Z", watermarkIso: "2026-09-15T03:08:00.000Z" },
      }),
    );
    const runs = unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }));
    expect(Object.keys(runs).toSorted()).toEqual(["growth-ops", "knock-alerts", "store-backup-daily"]);
    expect(runs["growth-ops"]!.lastRunAtIso).toBe("2026-09-15T03:07:00.000Z");
    expect(runs["store-backup-daily"]!.lastRunAtIso).toBe("2026-09-15T01:46:00.000Z");
  });

  it("never moves a watermark backwards when the tick covering an OLDER slot finishes second", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "knock-alerts",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T13:00:30.000Z", watermarkIso: "2026-09-15T13:00:00.000Z" },
      }),
    );
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "knock-alerts",
        run: { exitCode: 1, lastRunAtIso: "2026-09-15T13:02:00.000Z", watermarkIso: "2026-09-15T12:00:00.000Z" },
      }),
    );
    expect(unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }))["knock-alerts"]).toEqual({
      exitCode: 1,
      firstSucceededIso: "2026-09-15T13:00:30.000Z",
      lastRunAtIso: "2026-09-15T13:02:00.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    });
  });

  it("refuses rather than recording over a retired runs file it cannot import, and leaves the file as it was", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    const path = retiredRunsFile({ home, text: "{not json" });
    const written = await recordRecipeDefinitionRun({
      definitionRuns,
      home,
      nowIso: AT,
      recipeId: "knock-alerts",
      run: { exitCode: 0, lastRunAtIso: "2026-09-15T03:08:00.000Z", watermarkIso: "2026-09-15T03:08:00.000Z" },
    });
    expect(unwrapErr(written)[0]).toContain("is not valid JSON");
    expect(readFileSync(path, "utf8")).toBe("{not json");
  });

  it("reports a stamp it could not take the runs lock for, rather than writing without it", async () => {
    const home = sandbox();
    const definitionRuns = memoryDefinitionRunPort();
    const held = acquireOperationLock({ home, key: RECIPE_DEFINITION_RUNS_LOCK_KEY, nowIso: AT });
    expect(held.isOk()).toBe(true);
    try {
      const written = await recordRecipeDefinitionRun({
        definitionRuns,
        home,
        nowIso: AT,
        recipeId: "knock-alerts",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T03:08:00.000Z", watermarkIso: "2026-09-15T03:08:00.000Z" },
      });
      expect(unwrapErr(written)[0]).toContain("could not take the recipe-definition-runs lock");
      // The lock's own reason is carried through rather than flattened into "busy": which of contention and
      // a dead holder it was is the first thing an operator reading a failed tick needs.
      expect(unwrapErr(written)[0]).toContain("this is contention");
      expect(unwrap(await readRecipeDefinitionRuns({ definitionRuns, home }))).toEqual({});
    } finally {
      unwrap(held).release();
    }
  });

  it("releases the runs lock, so the next stamp is not blocked by the last one", async () => {
    const home = sandbox();
    unwrap(
      await recordRecipeDefinitionRun({
        definitionRuns: memoryDefinitionRunPort(),
        home,
        nowIso: AT,
        recipeId: "knock-alerts",
        run: { exitCode: 0, lastRunAtIso: "2026-09-15T03:08:00.000Z", watermarkIso: "2026-09-15T03:08:00.000Z" },
      }),
    );
    const after = acquireOperationLock({ home, key: RECIPE_DEFINITION_RUNS_LOCK_KEY, nowIso: AT });
    expect(after.isOk()).toBe(true);
    unwrap(after).release();
  });
});

describe("lastRecipeRun", () => {
  const run = { exitCode: 0, lastRunAtIso: AT, watermarkIso: AT };

  it("returns the stamp a row that ran carries", () => {
    expect(lastRecipeRun({ recipeId: "one", runs: { one: run } })).toBe(run);
  });

  it("returns null for a row that never ran, which is due for the first time", () => {
    expect(lastRecipeRun({ recipeId: "two", runs: { one: run } })).toBeNull();
  });
});

describe("mergeRecipeDefinitionRun", () => {
  it("takes the arriving run whole when the row has never been stamped", () => {
    const arriving = {
      exitCode: 0,
      lastRunAtIso: "2026-09-15T13:00:30.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    };
    expect(mergeRecipeDefinitionRun({ arriving, stored: undefined })).toEqual({
      ...arriving,
      firstSucceededIso: "2026-09-15T13:00:30.000Z",
    });
  });

  it("records no first success for a first run that failed or was refused", () => {
    const arriving = {
      exitCode: 3,
      lastRunAtIso: "2026-09-15T13:00:30.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    };

    expect(mergeRecipeDefinitionRun({ arriving, stored: undefined })).toEqual(arriving);
  });

  it("carries an older record's own success forward when a later run fails", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 1, lastRunAtIso: "2026-09-16T13:00:30.000Z", watermarkIso: "2026-09-16T13:00:00.000Z" },
      stored: { exitCode: 0, lastRunAtIso: "2026-09-15T13:00:30.000Z", watermarkIso: "2026-09-15T13:00:00.000Z" },
    });

    expect(merged.firstSucceededIso).toBe("2026-09-15T13:00:30.000Z");
  });

  it("keeps the first success across a later failure, and never moves it to a later success", () => {
    const stored = {
      exitCode: 0,
      firstSucceededIso: "2026-09-14T13:00:30.000Z",
      lastRunAtIso: "2026-09-15T13:00:30.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    };
    const failed = mergeRecipeDefinitionRun({
      arriving: { exitCode: 1, lastRunAtIso: "2026-09-16T13:00:30.000Z", watermarkIso: "2026-09-16T13:00:00.000Z" },
      stored,
    });
    const succeeded = mergeRecipeDefinitionRun({
      arriving: { exitCode: 0, lastRunAtIso: "2026-09-17T13:00:30.000Z", watermarkIso: "2026-09-17T13:00:00.000Z" },
      stored: failed,
    });

    expect(failed.firstSucceededIso).toBe("2026-09-14T13:00:30.000Z");
    expect(succeeded.firstSucceededIso).toBe("2026-09-14T13:00:30.000Z");
  });

  it("advances a watermark the arriving run moved forward", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 0, lastRunAtIso: "2026-09-15T14:00:10.000Z", watermarkIso: "2026-09-15T14:00:00.000Z" },
      stored: { exitCode: 0, lastRunAtIso: "2026-09-15T13:00:30.000Z", watermarkIso: "2026-09-15T13:00:00.000Z" },
    });
    expect(merged.watermarkIso).toBe("2026-09-15T14:00:00.000Z");
  });

  it("clears a dead firing's cause once a later run succeeds, so a healed row says nothing stale", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 0, lastRunAtIso: "2026-09-16T13:00:30.000Z", watermarkIso: "2026-09-16T13:00:00.000Z" },
      stored: {
        exitCode: 1,
        failureCause: "ATTEMPTS_EXHAUSTED: slack post: channel_not_found",
        failureSlotIso: "2026-09-15T13:00:00.000Z",
        lastRunAtIso: "2026-09-15T13:00:30.000Z",
        watermarkIso: "2026-09-15T13:00:00.000Z",
      },
    });
    expect(merged).toEqual({
      exitCode: 0,
      firstSucceededIso: "2026-09-16T13:00:30.000Z",
      lastRunAtIso: "2026-09-16T13:00:30.000Z",
      watermarkIso: "2026-09-16T13:00:00.000Z",
    });
  });

  it("keeps the arriving dead firing's own cause when its older slot lands second", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: {
        exitCode: 1,
        failureCause: "HOLDER_GONE: attempt 1 started its run and was abandoned",
        failureSlotIso: "2026-09-15T12:00:00.000Z",
        lastRunAtIso: "2026-09-15T13:02:00.000Z",
        watermarkIso: "2026-09-15T12:00:00.000Z",
      },
      stored: { exitCode: 1, lastRunAtIso: "2026-09-15T13:00:30.000Z", watermarkIso: "2026-09-15T13:00:00.000Z" },
    });
    expect(merged).toEqual({
      exitCode: 1,
      failureCause: "HOLDER_GONE: attempt 1 started its run and was abandoned",
      failureSlotIso: "2026-09-15T12:00:00.000Z",
      lastRunAtIso: "2026-09-15T13:02:00.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    });
  });

  it("never lets a dead firing that finished BEFORE the stored run revive its cause over that run", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: {
        exitCode: 1,
        failureCause: "ATTEMPTS_EXHAUSTED: slack post: channel_not_found",
        failureSlotIso: "2026-09-15T09:00:00.000Z",
        lastRunAtIso: "2026-09-15T10:00:00.000Z",
        watermarkIso: "2026-09-15T09:00:00.000Z",
      },
      stored: { exitCode: 0, lastRunAtIso: "2026-09-15T10:01:00.000Z", watermarkIso: "2026-09-15T10:00:00.000Z" },
    });
    expect(merged).toEqual({
      exitCode: 0,
      firstSucceededIso: "2026-09-15T10:01:00.000Z",
      lastRunAtIso: "2026-09-15T10:01:00.000Z",
      watermarkIso: "2026-09-15T10:00:00.000Z",
    });
  });

  it("gives a same-millisecond tie to the run recorded last, as it always has", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 0, lastRunAtIso: "2026-10-10T10:00:00.000Z", watermarkIso: "2026-10-10T09:30:00.000Z" },
      stored: {
        exitCode: 1,
        failureCause: "ATTEMPTS_EXHAUSTED: slack post: channel_not_found",
        failureSlotIso: "2026-10-10T09:00:00.000Z",
        lastRunAtIso: "2026-10-10T10:00:00.000Z",
        watermarkIso: "2026-10-10T09:00:00.000Z",
      },
    });
    expect(merged).toEqual({
      exitCode: 0,
      firstSucceededIso: "2026-10-10T10:00:00.000Z",
      lastRunAtIso: "2026-10-10T10:00:00.000Z",
      watermarkIso: "2026-10-10T09:30:00.000Z",
    });
  });

  it("still advances the watermark from an arrival that finished before the stored run", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 1, lastRunAtIso: "2026-09-15T10:00:00.000Z", watermarkIso: "2026-09-15T11:00:00.000Z" },
      stored: { exitCode: 1, lastRunAtIso: "2026-09-15T10:01:00.000Z", watermarkIso: "2026-09-15T10:00:00.000Z" },
    });
    expect(merged).toEqual({
      exitCode: 1,
      lastRunAtIso: "2026-09-15T10:01:00.000Z",
      watermarkIso: "2026-09-15T11:00:00.000Z",
    });
  });

  it("keeps the newer watermark, and the arriving run's own finish and exit code, when an older slot lands second", () => {
    const merged = mergeRecipeDefinitionRun({
      arriving: { exitCode: 1, lastRunAtIso: "2026-09-15T13:02:00.000Z", watermarkIso: "2026-09-15T12:00:00.000Z" },
      stored: { exitCode: 0, lastRunAtIso: "2026-09-15T13:00:30.000Z", watermarkIso: "2026-09-15T13:00:00.000Z" },
    });
    expect(merged).toEqual({
      exitCode: 1,
      firstSucceededIso: "2026-09-15T13:00:30.000Z",
      lastRunAtIso: "2026-09-15T13:02:00.000Z",
      watermarkIso: "2026-09-15T13:00:00.000Z",
    });
  });
});

describe("recipeErrorLines", () => {
  it("prints each of a digest card's schema issues on its own line", () => {
    expect(
      recipeErrorLines({ error: RecipeErrors.digestCardInvalid({ reasons: ["kind: bad", "items: bad"] }) }),
    ).toEqual(["kind: bad", "items: bad"]);
  });

  it("prints a single-problem refusal as its message", () => {
    expect(recipeErrorLines({ error: RecipeErrors.runsMapMissing({ path: "/x/runs.json" }) })).toEqual([
      "/x/runs.json carries no runs map",
    ]);
  });
});
