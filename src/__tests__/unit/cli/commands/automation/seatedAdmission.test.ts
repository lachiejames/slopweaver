import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { admitSeatedRow, carriedForwardOutcome } from "../../../../../cli/commands/automation/seatedAdmission.js";
import { giveBackSeatNotDue } from "../../../../../cli/commands/automation/seatGiveBack.js";
import type { SlotRunDeps } from "../../../../../cli/commands/automation/slotRun.js";
import { ok, unwrap } from "../../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION, type RecipeDefinition } from "../../../../../live/automation/definition.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../../../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { writeAutomationRetirements } from "../../../../../live/automation/retirementStore.js";
import { beginSlotAttempt, readSlotAttempt } from "../../../../../live/automation/slotLedger.js";
import { acquireWaitingLock } from "../../../../../live/automation/waitingLock.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

const RECIPE = "resync-corpus-fathom";
const SLOT = "2026-09-17T00:00:00.000Z";
const LEASE = "2026-09-17T02:00:00.000Z";
const NOW = "2026-09-17T01:00:00.000Z";

const DEFINITION: RecipeDefinition = {
  cadence: "0 */2 * * *",
  destination: { kind: "local-atlas" },
  effect: "read-write",
  enabled: true,
  kind: "verb-run",
  onMissed: "skip",
  params: { argv: ["store", "backup"] },
  recipeId: RECIPE,
  schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
};

let home: string;
/** The recipe registers every call of a test shares, fresh for each test. */
let store: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "seated-admission-"));
  store = memoryRecipeStorePorts();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The ledger's row for {@link SLOT}, read through the real port. */
function slotRow(): ReturnType<typeof readSlotAttempt> {
  return readSlotAttempt({ home, recipeId: RECIPE, slotAttempts: store.slotAttempts, slotIso: SLOT });
}

/** Seat an unstarted attempt on {@link SLOT} under `holderToken`. */
async function seatAttempt({ holderToken }: { holderToken: string }): Promise<void> {
  unwrap(
    await beginSlotAttempt({
      slotAttempts: store.slotAttempts,
      holder: "automation seat",
      holderPid: null,
      holderToken,
      home,
      leaseExpiresIso: LEASE,
      nowIso: "2026-09-17T00:00:05.000Z",
      processAlive: () => true,
      recipeId: RECIPE,
      slotIso: SLOT,
    }),
  );
}

describe("carriedForwardOutcome", () => {
  it("reports a not-failed row with no exit code that ran nothing itself, naming the overtaken firing and the due one", () => {
    expect(
      carriedForwardOutcome({ carriedFrom: "2026-09-16T22:00:00.000Z", definition: DEFINITION, slotIso: SLOT }),
    ).toEqual({
      detail: [],
      exitCode: null,
      failed: false,
      line:
        "recipe resync-corpus-fathom · seat carried forward · the seat's firing 2026-09-16T22:00:00.000Z never " +
        "started under this token before the row's next firing, so its due firing 2026-09-17T00:00:00.000Z runs instead",
      ran: false,
      recipeId: RECIPE,
    });
  });
});

describe("giveBackSeatNotDue", () => {
  /** Give the seat back under `tok-seat`, over this test's ledger. */
  const giveBack = (): ReturnType<typeof giveBackSeatNotDue> =>
    giveBackSeatNotDue({
      claimId: "tok-seat",
      definition: DEFINITION,
      home,
      nowIso: NOW,
      slotAttempts: store.slotAttempts,
    });

  it("answers null over a ledger holding no attempt at all", async () => {
    expect(await giveBack()).toBeNull();
  });

  it("removes this token's unstarted attempt and says the seat was given back", async () => {
    await seatAttempt({ holderToken: "tok-seat" });

    const outcome = await giveBack();

    expect(outcome).toEqual({
      detail: [],
      exitCode: null,
      failed: false,
      line:
        "recipe resync-corpus-fathom · seat given back · its firing 2026-09-17T00:00:00.000Z never started under " +
        "this token and the row is not due now, so the attempt is removed rather than left open to its lease; the " +
        "row's next due firing takes it",
      ran: false,
      recipeId: RECIPE,
    });
    expect(await slotRow()).toEqual(ok(null));
  });

  it("answers null and keeps the attempt, still held by the other token on its slot and unstarted, when it is held under a different token", async () => {
    await seatAttempt({ holderToken: "tok-other" });

    const outcome = await giveBack();

    expect(outcome).toBeNull();
    const kept = unwrap(await slotRow())!;
    expect(kept.holderToken).toBe("tok-other");
    expect(kept.slotIso).toBe(SLOT);
    expect(kept.runStartedAtIso).toBeNull();
  });
});

describe("admitSeatedRow — the start is asked and made under the definition hold lock", () => {
  const slotDeps = (): SlotRunDeps => ({
    checkoutFor: () => ok("/checkouts/slopweaver"),
    mintId: () => "tok-minted",
    now: () => NOW,
    processAlive: () => true,
    recipe: store,
    register: async () => 0,
    writeDiagnostic: () => undefined,
  });
  const admit = (): ReturnType<typeof admitSeatedRow> =>
    admitSeatedRow({ claimId: "tok-seat", definition: DEFINITION, home, slotDeps: slotDeps(), slotIso: SLOT });

  it("leaves the seated attempt unstarted while a retirement holds the lock, and starts it once released", async () => {
    await seatAttempt({ holderToken: "tok-seat" });
    const lock = unwrap(acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso: NOW }));

    const whileHeld = await admit();
    const ledgerWhileHeld = unwrap(await slotRow())!;
    lock.release();
    const afterRelease = await admit();

    expect(whileHeld).toMatchObject({
      kind: "refused",
      outcome: {
        failed: false,
        line: expect.stringContaining("not started · the definition hold lock is busy") as unknown,
      },
    });
    expect(ledgerWhileHeld.runStartedAtIso).toBeNull();
    expect(afterRelease.kind).toBe("admitted");
  });

  it("starts nothing for a row retired after the session was seated", async () => {
    await seatAttempt({ holderToken: "tok-seat" });
    unwrap(
      await writeAutomationRetirements({
        entries: [{ anchor: "talk:acme#1", recipeId: RECIPE, retiredAtIso: NOW, why: "acme only", words: "off" }],
        expectedRevision: undefined,
        home,
        retirements: store.retirements,
      }),
    );

    const admission = await admit();

    expect(admission).toMatchObject({
      kind: "refused",
      outcome: {
        failed: false,
        line: expect.stringContaining(`HELD since this session was seated — ${RECIPE} is retired`) as unknown,
      },
    });
    expect(unwrap(await slotRow())!.runStartedAtIso).toBeNull();
  });
});
