/**
 * The fleet-health card through the REAL pass, over a home holding slot attempts: it goes up on news, is held —
 * nothing posted — after the owner's Done when nothing changed, and is re-cut over its own open card when something did.
 *
 * The defect this holds down: ten `mon-health-deaths` notes in one morning, each re-posted because the owner's Done
 * had settled the last, none saying anything new.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readOpenHandSteps } from "../../../hand/store.js";
import { ok, unwrap } from "../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../live/automation/definition.js";
import { RECIPE_SLOT_ATTEMPT_SCHEMA_VERSION, type RecipeSlotAttempt } from "../../../live/automation/slotAttempt.js";
import { recordFleetHealthShown } from "../../../monitor/fleetHealthShown.js";
import { type PassOutcome, runMonitorPass } from "../../../monitor/pass.js";
import type { PassAction } from "../../../monitor/passSettle.js";
import { stateHomePaths } from "../../../stateHome.js";
import { liveRuntimePaths } from "../../../stateRuntime.js";
import { memoryPlanHealthPorts } from "../../claudePlanProbesFixture.js";
import { memoryCodexFleetCapPort } from "../../codexFleetCapFixture.js";
import { fileHandRegister } from "../../handRegisterFixture.js";
import { memoryFleetHealthShownPort, memoryHandStatePorts } from "../../handSingletonStoresFixture.js";
import { memoryListenerPorts } from "../../listenerPortsFixture.js";
import { memoryMonitorStorePorts } from "../../monitorStorePortsFixture.js";
import { memoryOrgHealthPort } from "../../orgHealthStoreFixture.js";
import { memoryPagesPublished } from "../../pagesPublishedFixture.js";
import { memoryPlanRegisterPort } from "../../planRegisterFixture.js";
import { NO_FSEVENTSD } from "../../processesFake.js";
import { memoryRecipeStorePorts } from "../../recipeStorePortsFake.js";

/** 09:37 in Melbourne, inside the owner's waking hours. */
const MORNING = "2026-09-29T23:37:00.000Z";

/** The memory's register over one in-memory store, keyed by each case's own home, so a pass reads what the last wrote. */
const SHOWN = memoryFleetHealthShownPort();

let home = "";
// The recipe registers and the listener's journals every pass of the current test reads; both start empty.
let recipe = memoryRecipeStorePorts();
let listener = memoryListenerPorts({ now: () => new Date(MORNING) });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fleet-pass-"));
  recipe = memoryRecipeStorePorts();
  listener = memoryListenerPorts({ now: () => new Date(MORNING) });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Write one failed attempt per recipe, and one success, into the slot ledger — replacing a row already there.
 *
 * @param failing the recipes whose run failed
 */
async function ledger({ failing }: { failing: readonly string[] }): Promise<void> {
  const attempt = ({ recipeId, failed }: { recipeId: string; failed: boolean }): RecipeSlotAttempt => ({
    attempt: 1,
    holder: "recipe run-due",
    holderPid: null,
    holderToken: "token",
    leaseExpiresIso: "2026-09-29T23:00:00.000Z",
    outcome: failed
      ? {
          detail: "exit 1",
          exitCode: 1,
          kind: "failed",
          retryNotBeforeIso: "2026-09-29T21:00:00.000Z",
          settledAtIso: "2026-09-29T20:00:00.000Z",
        }
      : { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-29T20:00:00.000Z" },
    recipeId,
    runStartedAtIso: null,
    schemaVersion: RECIPE_SLOT_ATTEMPT_SCHEMA_VERSION,
    slotIso: "2026-09-29T19:00:00.000Z",
    startedAtIso: "2026-09-29T19:00:00.000Z",
  });
  const rows = [
    ...failing.map((recipeId) => attempt({ failed: true, recipeId })),
    attempt({ failed: false, recipeId: "healthy" }),
  ];
  for (const row of rows) {
    const stored = unwrap(await recipe.slotAttempts.read({ home, recipeId: row.recipeId, slotIso: row.slotIso }));
    const expectedRevision = stored === undefined ? null : stored.revision;
    unwrap(await recipe.slotAttempts.compareAndSet({ attempt: row, expectedRevision, home }));
  }
  await define({ recipeIds: [...failing, "healthy"] });
}

/**
 * Store a definition for each recipe not already defined, so its row still exists — a retired row's attempts are not
 * the fleet's health.
 *
 * @param recipeIds the rows to define
 */
async function define({ recipeIds }: { recipeIds: readonly string[] }): Promise<void> {
  for (const recipeId of recipeIds) {
    if (unwrap(await recipe.definitions.get({ home, recipeId })) === undefined) {
      unwrap(
        await recipe.definitions.create({
          document: {
            cadence: "0 10 * * 1-5",
            destination: { kind: "slack" },
            effect: "read-write",
            kind: "alert-summary",
            params: {},
            recipeId,
            schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
          },
          home,
          recipeId,
        }),
      );
    }
  }
}

/**
 * One FIRED pass of `fleet-unhealthy` alone, remembering what it posted exactly as `monitor check --fire` does.
 * Unless a case journals one, the home never armed a listener, so this is also the witness that a never-armed install reports no blind spot: a
 * `refused fleet-unhealthy` row here is that defect back.
 *
 * @param nowIso the pass's instant
 * @param openIds the open hand-step ids — `[]` once the owner has pressed Done on the last card
 * @returns the fleet-unhealthy actions, as kind and step id, without the `held` row a pass with no news reports
 */
async function firedPass({
  nowIso,
  openIds,
}: {
  nowIso: string;
  openIds: readonly string[];
}): Promise<readonly string[]> {
  const passed = await runMonitorPass({
    consoleBase: "http://localhost:3000",
    fire: true,
    inputs: {
      ...memoryMonitorStorePorts({ now: () => new Date(0) }),
      claudeProjectsDir: join(home, "claude-projects"),
      fleetCapPort: memoryCodexFleetCapPort(),
      orgHealthPort: memoryOrgHealthPort(),
      pagePublished: memoryPagesPublished(),
      fleetHealthShown: SHOWN,
      handRegister: fileHandRegister(),
      registerPort: memoryPlanRegisterPort(),
      ...memoryPlanHealthPorts(),
      processes: NO_FSEVENTSD,
      home,
      landingPath: undefined,
      listener: listener.ports,
      nowIso,
      nowMs: Date.parse(nowIso),
      only: "fleet-unhealthy",
      recipe,
    },
    nowIso,
    openIds,
    openWithDecision: new Set(),
    postedBy: "workspace:29",
    postedIds: unwrap(await readOpenHandSteps({ home, register: fileHandRegister() })).postedIds,
    openPage: async () => ok("not opened in this case"),
    holds: memoryHandStatePorts(),
    raiseNote: async () => ok("not drawn in this case"),
  });
  const outcome: PassOutcome = {
    ...passed,
    actions: [...passed.actions, ...(await recordFleetHealthShown({ home, outcome: passed, port: SHOWN }))],
  };
  return outcome.actions
    .filter((action: PassAction) => action.monitorId === "fleet-unhealthy" && action.kind !== "held")
    .map((action) => `${action.kind} ${action.stepId}: ${action.detail}`);
}

describe("the fleet-health card through the pass", () => {
  it("goes up on news, and is HELD after the owner's Done while the same rows fail", async () => {
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    expect((await firedPass({ nowIso: MORNING, openIds: [] })).map((line) => line.split(":")[0])).toEqual([
      "posted mon-health-syncs",
      "noted mon-health-syncs",
      "noted mon-health-syncs",
    ]);
    expect(await firedPass({ nowIso: MORNING, openIds: ["mon-health-syncs"] })).toEqual([]);
    expect(unwrap(await SHOWN.read({ home }))!.broken).toEqual(["atlas-hex", "atlas-linear", "resync-corpus-slack"]);
    // The owner pressed Done: the card is settled, so the register holds no open id for it. Nothing changed, so nothing posts.
    expect(await firedPass({ nowIso: "2026-09-29T23:47:00.000Z", openIds: [] })).toEqual([]);
  });

  it("says why it held, on a row the gate and the digest read", async () => {
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    await firedPass({ nowIso: MORNING, openIds: [] });
    const heldPass = await runMonitorPass({
      consoleBase: "http://localhost:3000",
      fire: false,
      inputs: {
        ...memoryMonitorStorePorts({ now: () => new Date(0) }),
        claudeProjectsDir: join(home, "claude-projects"),
        fleetCapPort: memoryCodexFleetCapPort(),
        orgHealthPort: memoryOrgHealthPort(),
        pagePublished: memoryPagesPublished(),
        fleetHealthShown: SHOWN,
        handRegister: fileHandRegister(),
        registerPort: memoryPlanRegisterPort(),
        ...memoryPlanHealthPorts(),
        processes: NO_FSEVENTSD,
        home,
        landingPath: undefined,
        listener: listener.ports,
        nowIso: MORNING,
        nowMs: Date.parse(MORNING),
        only: "fleet-unhealthy",
        recipe,
      },
      nowIso: MORNING,
      openIds: [],
      openWithDecision: new Set(),
      postedBy: "workspace:29",
      postedIds: [],
      openPage: async () => ok("not opened in this case"),
      holds: memoryHandStatePorts(),
      raiseNote: async () => ok("not drawn in this case"),
    });
    const held = heldPass.actions.filter((action) => action.kind === "held");
    expect(held).toEqual([
      {
        detail: "nothing changed since the note at 23:37Z — the same rows are failing",
        kind: "held",
        monitorId: "fleet-unhealthy",
        stepId: "fleet-unhealthy",
      },
    ]);
  });

  it("re-cuts the card over its own open one when a row newly fails, past the spacing", async () => {
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    await firedPass({ nowIso: MORNING, openIds: [] });
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack", "atlas-notion"] });
    // Inside the spacing the open card stands and nothing posts.
    expect(await firedPass({ nowIso: "2026-09-29T23:50:00.000Z", openIds: ["mon-health-syncs"] })).toEqual([]);
    const recut = await firedPass({ nowIso: "2026-09-30T00:10:00.000Z", openIds: ["mon-health-syncs"] });
    expect(recut.map((line) => line.split(":")[0])).toEqual([
      "posted mon-health-syncs.2",
      "noted mon-health-syncs.2",
      "settled mon-health-syncs",
      "noted mon-health-syncs.2",
    ]);
    expect(recut.at(-1)).toBe(
      "noted mon-health-syncs.2: remembered 4 failing row(s) as shown, so the next note says what changed",
    );
  });

  it("refuses over a listener that armed and was cleared before its first beat, whose files both read absent", async () => {
    // Only the journal says this listener armed; excusing it as never armed would hide its outage.
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    const at = "2026-09-29T22:00:00.000Z";
    unwrap(await listener.ports.arms.append({ event: { armId: "arm-1", atIso: at, kind: "armed", pid: 4242 }, home }));
    unwrap(
      await listener.ports.arms.append({
        event: { armId: "arm-1", atIso: at, kind: "died", pid: 4242, reason: "heartbeat-missing" },
        home,
      }),
    );
    expect(await firedPass({ nowIso: MORNING, openIds: [] })).toEqual([
      "posted mon-health-syncs: Check fleet health — 3 scheduled jobs newly failing",
      "noted mon-health-syncs: not drawn in this case",
      "refused fleet-unhealthy: the listener could not be judged: no listener heartbeat has ever been written on this install",
      "noted mon-health-syncs: remembered 3 failing row(s) as shown, so the next note says what changed",
    ]);
  });

  it("refuses over an arm record that is a dangling symlink, which a followed stat would read as absent", async () => {
    // Something stands at arm.json, so this is not an install that never armed.
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    const arm = unwrap(liveRuntimePaths({ home })).listener.armJson;
    mkdirSync(dirname(arm), { recursive: true });
    symlinkSync(join(home, "no-such-arm-target"), arm);
    expect(await firedPass({ nowIso: MORNING, openIds: [] })).toEqual([
      "posted mon-health-syncs: Check fleet health — 3 scheduled jobs newly failing",
      "noted mon-health-syncs: not drawn in this case",
      "refused fleet-unhealthy: the listener could not be judged: no listener heartbeat has ever been written on this install",
      "noted mon-health-syncs: remembered 3 failing row(s) as shown, so the next note says what changed",
    ]);
  });

  it.each([
    ["a torn armed event, which the event reader would drop", '{"armId":"arm-1","kind":"armed","pid":\n'],
    ["a lone byte-order mark, which trimming would drop", "﻿\n"],
  ])("refuses over a journal holding only %s", async (_shape, bytes) => {
    // Decoded or trimmed, these journals are empty; any byte is a writer's witness.
    await ledger({ failing: ["atlas-hex", "atlas-linear", "resync-corpus-slack"] });
    const journal = stateHomePaths({ home }).live.listener.armsJsonl;
    mkdirSync(dirname(journal), { recursive: true });
    writeFileSync(journal, bytes);
    expect(await firedPass({ nowIso: MORNING, openIds: [] })).toEqual([
      "posted mon-health-syncs: Check fleet health — 3 scheduled jobs newly failing",
      "noted mon-health-syncs: not drawn in this case",
      "refused fleet-unhealthy: the listener could not be judged: no listener heartbeat has ever been written on this install",
      "noted mon-health-syncs: remembered 3 failing row(s) as shown, so the next note says what changed",
    ]);
  });
});
