/**
 * The metrics-push store port (`live/automation/metricsPushPort.ts`) over the in-memory keyed register: the retired
 * `live/recipe/metrics-push/<recipeId>/<utcDay>.json` payloads imported once, an outage that refuses without reading
 * them, a replace that loses returned once and never retried, and a create that loses.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { metricsPushKey, metricsPushRecordPortOver } from "../../../../live/automation/metricsPushPort.js";
import { recipeStoreErrors } from "../../../../live/automation/storeErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryMetricsPushRegister } from "../../../recipeStore/metricsPushFake.js";

const RECIPE = "delivery-metrics";
const DAY = "2026-09-08";
const PAYLOAD = { series: [{ metric: "acme.delivery.count", points: [[1788825600, 3]] }] };
const ERRORS = recipeStoreErrors({ register: "metrics-push" });

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "metrics-port-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write a retired payload file under the home. */
function writeRetired({ payload }: { payload: unknown }): void {
  const dir = join(stateHomePaths({ home }).live.recipe.metricsPushDir, RECIPE);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${DAY}.json`), JSON.stringify(payload), "utf8");
}

describe("metricsPushRecordPortOver", () => {
  it("imports the retired payload once under <recipeId>/<utcDay>, and a later change to the file is never read", async () => {
    writeRetired({ payload: PAYLOAD });
    const register = memoryMetricsPushRegister();
    const port = metricsPushRecordPortOver({ register });
    expect(unwrap(await port.read({ home, recipeId: RECIPE, utcDay: DAY }))).toEqual(PAYLOAD);
    expect([...register.store.rows.keys()]).toEqual([metricsPushKey({ recipeId: RECIPE, utcDay: DAY })]);
    writeRetired({ payload: { series: [] } });
    expect(unwrap(await port.read({ home, recipeId: RECIPE, utcDay: DAY }))).toEqual(PAYLOAD);
  });

  it("refuses an outage as METRICS_PUSH_STORE_UNAVAILABLE and never reads the retired directory", async () => {
    writeRetired({ payload: { series: [] } });
    const register = memoryMetricsPushRegister();
    const port = metricsPushRecordPortOver({ register });
    register.failNext({ code: "storeUnavailable" });
    const recorded = unwrapErr(await port.record({ home, payload: PAYLOAD, recipeId: RECIPE, utcDay: DAY }));
    expect(recorded).toEqual(ERRORS.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON }));
    expect(register.store.marker).toBe(undefined);
  });

  it("returns a lost replace once as METRICS_PUSH_REVISION_CONFLICT, with one write attempted", async () => {
    const register = memoryMetricsPushRegister();
    const port = metricsPushRecordPortOver({ register });
    unwrap(await port.record({ home, payload: PAYLOAD, recipeId: RECIPE, utcDay: DAY }));
    const writesBefore = register.store.writes;
    register.failNext({ code: "revisionConflict" });
    const lost = unwrapErr(await port.record({ home, payload: { series: [] }, recipeId: RECIPE, utcDay: DAY }));
    expect(lost).toEqual(
      ERRORS.revisionConflict({ expectedRevision: 1, key: metricsPushKey({ recipeId: RECIPE, utcDay: DAY }) }),
    );
    expect(register.store.writes).toBe(writesBefore + 1);
    expect(unwrap(await port.read({ home, recipeId: RECIPE, utcDay: DAY }))).toEqual(PAYLOAD);
  });

  it("refuses a create that lost to another writer as METRICS_PUSH_ALREADY_EXISTS", async () => {
    const register = memoryMetricsPushRegister();
    const key = metricsPushKey({ recipeId: RECIPE, utcDay: DAY });
    unwrap(await register.insertIfAbsent({ document: PAYLOAD, home, key }));
    expect(unwrapErr(await register.insertIfAbsent({ document: PAYLOAD, home, key }))).toEqual(
      ERRORS.alreadyExists({ key }),
    );
  });

  it("refuses a retired payload that was not JSON as that one day's invalid row", async () => {
    const dir = join(stateHomePaths({ home }).live.recipe.metricsPushDir, RECIPE);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${DAY}.json`), "{ torn", "utf8");
    const port = metricsPushRecordPortOver({ register: memoryMetricsPushRegister() });
    expect(unwrapErr(await port.read({ home, recipeId: RECIPE, utcDay: DAY }))).toEqual(
      ERRORS.invalid({
        detail: "the retired payload file was not JSON",
        key: metricsPushKey({ recipeId: RECIPE, utcDay: DAY }),
      }),
    );
  });
});
