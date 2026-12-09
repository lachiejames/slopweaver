/*
 * The shared harness for the `automation seat` test files: the recording edges a seat and a seated `run-due` run
 * over, and the two ways a case puts the slot ledger or the failure-hold store into a state before it acts.
 *
 * The two effectful edges of a seat, `register` and `openSession`, are injected as plain recording functions:
 * what is under test is which argv each is handed and what the claims file holds afterwards, and a recording
 * function observes that without writing a board row or opening a workspace. No mocks, per `testing.md`. Homes
 * come from `homeWith` below, removed by `removeHomes`, which each seat test file registers.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "vitest";

import type { RecipeRunDueDeps } from "../../../../../../cli/commands/automation/rowRunners.js";
import type { RecipeSeatDeps } from "../../../../../../cli/commands/automation/seat.js";
import { retireSeatRow } from "../../../../../../cli/commands/automation/seatRetirement.js";
import { EXIT_OK } from "../../../../../../cli/exitCodes.js";
import { ok, type Result, unwrap } from "../../../../../../lib/result.js";
import {
  type RecipeDefinitionRuns,
  readRecipeDefinitionRuns,
} from "../../../../../../live/automation/definitionRunStore.js";
import { placeFailureHold } from "../../../../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../../../../live/automation/ports.js";
import { beginSlotAttempt, readSlotAttempt } from "../../../../../../live/automation/slotLedger.js";
import { settleSlotAttempt } from "../../../../../../live/automation/slotSettlement.js";
import { stateHomePaths } from "../../../../../../stateHome.js";
import { UNREACHED_FLEET_CEILING_SEAMS } from "../../../../../fleetCeilingSeamsFake.js";
import { fileHandRegister } from "../../../../../handRegisterFixture.js";
import { memoryRecipeStorePorts } from "../../../../../recipeStorePortsFake.js";
import { LANDING_PACKET, NOW_ISO, RETRY_NOT_BEFORE_ISO, SEAT_CHECKOUT } from "./fixtures.js";

// The ONE in-memory recipe store the current test's seat and seated ticks share: every `seatDeps()` and
// `runDueDeps()` a test builds hands out the same bundle, so a seated tick sees the seat's claims. `removeHomes`
// starts the next test fresh.
let store: RecipeStorePorts = memoryRecipeStorePorts();

/**
 * The recipe store the current test's seat and ticks run over, for a case that seeds or reads it.
 *
 * @returns the bundle every deps builder of this test carries
 */
export function recipeStore(): RecipeStorePorts {
  return store;
}

/**
 * Recording edges for the seat, plus what each was handed.
 *
 * @param checkout what resolving the declared main checkout answers; {@link SEAT_CHECKOUT} unless a case says not
 * @returns the seat's edges, carrying the arrays its output, registrar and session opener record into
 */
export function seatDeps({
  registerExitCode = EXIT_OK,
  spawnExitCode = EXIT_OK,
  checkout = ok(SEAT_CHECKOUT),
}: {
  registerExitCode?: number;
  spawnExitCode?: number;
  checkout?: Result<string>;
} = {}): RecipeSeatDeps & {
  readonly out: string[];
  readonly diag: string[];
  readonly registered: (readonly string[])[];
  readonly opened: (readonly string[])[];
} {
  const out: string[] = [];
  const diag: string[] = [];
  const registered: (readonly string[])[] = [];
  const opened: (readonly string[])[] = [];
  let minted = 0;
  return {
    checkoutFor: () => checkout,
    diag,
    handRegister: fileHandRegister(),
    mintId: () => {
      minted += 1;
      return `token-000${String(minted)}-aaaa-bbbb-cccc-dddddddddddd`;
    },
    now: () => NOW_ISO,
    opened,
    openSession: ({ argv }) => {
      opened.push(argv);
      return Promise.resolve(spawnExitCode);
    },
    out,
    processAlive: () => true,
    recipe: store,
    register: ({ argv }) => {
      registered.push(argv);
      return Promise.resolve(registerExitCode);
    },
    registered,
    // The REAL retirement: this recording registrar writes no row, so a failed spawn finds the slug absent and
    // releases; a case that registers a real row swaps `register` and keeps this.
    retireRow: (args) => retireSeatRow(args),
    writeDiagnostic: (line) => diag.push(line),
    writeOut: (line) => out.push(line),
  };
}

/**
 * Recording edges for `run-due`, trimmed to the legs a seated row uses — the verb dispatch for a `resync` row, the
 * landing read for a `hygiene-sweep` one; `now` moves the clock past a seat.
 *
 * @returns the tick's edges, carrying the arrays its output, dispatcher and landing read record into
 */
export function runDueDeps({
  now = NOW_ISO,
  landingExitCode = EXIT_OK,
  landingLines = [LANDING_PACKET],
}: {
  now?: string;
  landingExitCode?: number;
  landingLines?: readonly string[];
} = {}): RecipeRunDueDeps & {
  readonly out: string[];
  readonly dispatched: (readonly string[])[];
  readonly landingReads: (readonly string[])[];
} {
  const out: string[] = [];
  const dispatched: (readonly string[])[] = [];
  const landingReads: (readonly string[])[] = [];
  let minted = 0;
  return {
    checkoutFor: () => ok("/checkouts/slopweaver"),
    dispatched,
    doorEnv: () => ({}),
    landingReads,
    // No metrics-push row reaches this suite, so a handoff that names a path and reads nothing back is enough.
    metricsPushHandoff: {
      pathFor: ({ recipeId }) => ok(`/handoff/${recipeId}.json`),
      read: () => ok({}),
    },
    ...UNREACHED_FLEET_CEILING_SEAMS,
    runGithubLandingRead: ({ rest }) => {
      landingReads.push(rest);
      return Promise.resolve({ diagnostics: "", exitCode: landingExitCode, lines: landingLines });
    },
    // No `investigate` row reaches this suite — a resync row is what it seats — so the value only has to
    // exist, and a `D`-prefixed placeholder is what a real install's would be.
    promptChannel: () => "D0PROMPT",
    mintId: () => `run-due-tok-${String((minted += 1))}`,
    now: () => now,
    out,
    processAlive: () => true,
    recipe: store,
    register: () => Promise.resolve(EXIT_OK),
    runAlertDigestRead: () => Promise.resolve({ diagnostics: "", exitCode: EXIT_OK, lines: [] }),
    runAlertSummaryRead: () => Promise.resolve({ diagnostics: "", exitCode: EXIT_OK, lines: [] }),
    runSlackPost: () => Promise.resolve({ diagnostics: "", exitCode: EXIT_OK, lines: [] }),
    runVerbKeepingDiagnostics: (argv) => {
      dispatched.push(argv);
      return Promise.resolve({ diagnostics: "", exitCode: EXIT_OK });
    },
    writeDiagnostic: () => undefined,
    writeOut: (line) => out.push(line),
  };
}

/**
 * Hold one row on a failure, exactly as a sibling dispatcher's failed firing would.
 *
 * @param home the state home whose failure-hold store takes the hold
 */
export async function holdOnDisk({ home, recipeId }: { home: string; recipeId: string }): Promise<void> {
  const finding = `recipe-failing-${recipeId}-a1`;
  unwrap(
    await placeFailureHold({
      definitions: store.definitions,
      finding,
      home,
      nowIso: NOW_ISO,
      reason: "held by the store",
      recipeId,
    }),
  );
}

/**
 * Hold one row on a failure at the NEXT definitions read after {@link arm} — the window between a seat's plan and its
 * claim, which a sibling's failure lands in. The seat's own synchronous edges cannot place a hold (the store is async),
 * so the definitions port of this test's store is wrapped to place it as the claim's re-read begins.
 *
 * @param home the home whose definition is held
 * @param recipeId the row held
 * @returns `arm`, which a case calls from an edge the seat runs after its plan
 */
export function holdAtNextRead({ home, recipeId }: { home: string; recipeId: string }): { readonly arm: () => void } {
  const inner = store.definitions;
  let armed = false;
  store = {
    ...store,
    definitions: {
      ...inner,
      list: async (request) => {
        if (armed) {
          armed = false;
          await holdOnDisk({ home, recipeId });
        }
        return inner.list(request);
      },
    },
  };
  return {
    arm: () => {
      armed = true;
    },
  };
}

/**
 * One firing's row in the current test's slot ledger, read through the real port.
 *
 * @param home the state home
 * @param recipeId the row
 * @param slotIso the firing
 * @returns the row, `null` when never attempted, or why it would not read
 */
export async function slotRow({
  home,
  recipeId,
  slotIso,
}: {
  home: string;
  recipeId: string;
  slotIso: string;
}): ReturnType<typeof readSlotAttempt> {
  return readSlotAttempt({ home, recipeId, slotAttempts: store.slotAttempts, slotIso });
}

/**
 * Take and fail one row's 23:00 firing `attempts` times — the state one chair's seats met on
 * `resync-atlas-github`, and at three the state the ledger calls EXHAUSTED.
 *
 * Every attempt but the last settles with a retry floor already behind the clock, so the next one may be
 * taken; the LAST leaves {@link RETRY_NOT_BEFORE_ISO}, which is still ahead of {@link NOW_ISO}.
 */
export async function failFiring({
  home,
  recipeId,
  attempts = 1,
}: {
  home: string;
  recipeId: string;
  attempts?: number;
}): Promise<void> {
  const slotIso = "2026-09-15T23:00:00.000Z";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const holderToken = `the-failed-token-${String(attempt)}`;
    const isLast = attempt === attempts;
    const taken = unwrap(
      await beginSlotAttempt({
        holder: "an-earlier-seat",
        holderPid: null,
        holderToken,
        home,
        leaseExpiresIso: "2026-09-16T00:00:00.000Z",
        nowIso: "2026-09-15T23:01:00.000Z",
        processAlive: () => true,
        recipeId,
        slotAttempts: store.slotAttempts,
        slotIso,
      }),
    );
    expect(taken.kind).toBe("taken");
    unwrap(
      await settleSlotAttempt({
        holderToken,
        home,
        nowIso: "2026-09-15T23:02:00.000Z",
        outcome: {
          detail: "exit 1",
          exitCode: 1,
          kind: "failed",
          retryNotBeforeIso: isLast ? RETRY_NOT_BEFORE_ISO : "2026-09-15T22:00:00.000Z",
          settledAtIso: "2026-09-15T23:02:00.000Z",
        },
        recipeId,
        slotAttempts: store.slotAttempts,
        slotIso,
      }),
    );
  }
}

// Every home the seat tests have minted, so each seat test file's `afterEach` can remove them.
const homes: string[] = [];

/**
 * Remove every home minted since the last call, and start the next test on an empty recipe store; each seat test
 * file registers it with `afterEach`.
 *
 * @returns nothing
 */
export function removeHomes(): void {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
  store = memoryRecipeStorePorts();
}

/**
 * Every row's run stamp as the current test's recipe store holds it, read through the real port.
 *
 * @param home the home the seat and its seated tick ran over
 * @returns the stamps; a store refusal throws, failing the case that read
 */
export async function storedRuns({ home }: { home: string }): Promise<RecipeDefinitionRuns> {
  return unwrap(await readRecipeDefinitionRuns({ definitionRuns: store.definitionRuns, home }));
}

/**
 * A home holding the given rows, written as the definition store reads them.
 *
 * @returns the new home's path, removed by {@link removeHomes}
 */
export function homeWith({ rows }: { rows: readonly Record<string, unknown>[] }): string {
  const home = mkdtempSync(join(tmpdir(), "seat-"));
  homes.push(home);
  const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(dir, { recursive: true });
  rows.forEach((entry) => {
    writeFileSync(join(dir, `${String(entry["recipeId"])}.json`), JSON.stringify(entry), "utf8");
  });
  return home;
}
