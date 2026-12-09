/**
 * The shared silent-row join over the recipe registers' in-memory stores: definitions, run stamps and the slot ledger,
 * each seeded through its real one-time import of an explicit temp home's retired files. What it must get right is the
 * difference between the answers — a clean install, an unreadable one, a rejected definition — and that a disabled or
 * held row never reads as one that stopped on its own.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { judgeRecipeDue, latestFiringAtOrBefore } from "../../../../live/automation/definitionDue.js";
import type { ProcessAlive } from "../../../../live/automation/holderLiveness.js";
import { RESYNC_KIND } from "../../../../live/automation/kinds.js";
import type { RecipeStorePorts } from "../../../../live/automation/ports.js";
import { currentSlotReadingOf, readSilentRecipeRows } from "../../../../live/automation/silentRowReader.js";
import type { RecipeSlotAttempt } from "../../../../live/automation/slotAttempt.js";
import { beginSlotAttempt } from "../../../../live/automation/slotLedger.js";
import { settleSlotAttempt } from "../../../../live/automation/slotSettlement.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRecipeStorePorts } from "../../../recipeStorePortsFake.js";

import { dailyRow, stampRecipeRuns, writeRecipeDefinitions } from "./recipeHome.js";

const NOW = "2026-09-18T12:00:00.000Z";

/** Three daily slots ago — two whole slots have gone by unrun, past the daily threshold of one. */
const STALE = "2026-09-15T09:30:00.000Z";

let home = "";
let recipe: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "silentread-"));
  recipe = memoryRecipeStorePorts();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The reader over this test's store, at `nowIso`, with `processAlive` as the holder probe when given. */
function read({
  nowIso = NOW,
  processAlive,
}: {
  nowIso?: string;
  processAlive?: ProcessAlive;
} = {}): ReturnType<typeof readSilentRecipeRows> {
  return readSilentRecipeRows({
    definitionRuns: recipe.definitionRuns,
    definitions: recipe.definitions,
    home,
    nowIso,
    processAlive,
    slotAttempts: recipe.slotAttempts,
  });
}

describe("readSilentRecipeRows", () => {
  it("reads a home with no recipe store as clean and EMPTY, which the caller can tell from a live roster", async () => {
    const reading = unwrap(await read());
    expect(reading).toEqual({ definitions: 0, eligibleRows: 0, rejected: [], silent: [] });
  });

  it("reports a live row whose slots went by unrun, and nothing about the disabled and held rows beside it", async () => {
    writeRecipeDefinitions({
      home,
      rows: [
        dailyRow(),
        dailyRow({ enabled: false, recipeId: "retired-by-disabling" }),
        dailyRow({
          hold: { askedIso: "2026-09-10T00:00:00.000Z", clearedBy: null, reason: "owner: stays off" },
          recipeId: "retired-by-holding",
        }),
      ],
    });
    stampRecipeRuns({
      home,
      stamps: { "vulnfix-digest-acme-admin": STALE, "retired-by-disabling": STALE, "retired-by-holding": STALE },
    });

    const reading = unwrap(await read());

    expect(reading.definitions).toBe(3);
    expect(reading.eligibleRows).toBe(1);
    expect(reading.silent.map((silent) => [silent.recipeId, silent.reason, silent.missedSlots])).toEqual([
      ["vulnfix-digest-acme-admin", "MISSED", 2],
    ]);
  });

  it("reports a daily row whose one owed slot the due verdict HANDED TO ITS SUCCESSOR, naming that slot", async () => {
    // The handed-on shape: the last run covered one slot, the next went by, and the read lands past
    // that slot's midpoint, so the verdict hands it on rather than running it. Slots come from the cadence in
    // this process's own zone, so the case holds wherever it runs.
    const owed = latestFiringAtOrBefore({ cadence: "30 9 * * *", nowIso: "2026-09-17T12:00:00.000Z" });
    if (typeof owed !== "string") {
      throw new Error(owed.error);
    }
    const covered = new Date(Date.parse(owed) - 24 * 60 * 60 * 1000).toISOString();
    const nowIso = new Date(Date.parse(owed) + 13 * 60 * 60 * 1000).toISOString();
    writeRecipeDefinitions({ home, rows: [dailyRow()] });
    stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": covered } });

    const reading = unwrap(await read({ nowIso }));

    expect(reading.eligibleRows).toBe(1);
    expect(reading.silent.map((silent) => [silent.reason, silent.missedSlots, silent.deferredSlotIso])).toEqual([
      ["MISSED", 1, owed],
    ]);
    expect(reading.silent[0]!.detail).toBe(
      `1 slot(s) of \`30 9 * * *\` went by unrun; slot ${owed} was handed to its successor because no tick took ` +
        `it in time; it last ran ${covered}, and the supervisor's own record could not be read to say why it was ` +
        "not run since",
    );
  });

  it("still reports a row the STORE held on a failure — a broken row is what this measure exists to see", async () => {
    writeRecipeDefinitions({
      home,
      rows: [
        dailyRow({
          hold: {
            askedIso: "2026-09-15T09:31:00.000Z",
            clearedBy: null,
            finding: "recipe-failing-vulnfix-digest-acme-admin-a1",
            reason: "held by the store",
          },
        }),
      ],
    });
    stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": STALE } });

    const reading = unwrap(await read());

    expect(reading.eligibleRows).toBe(1);
    expect(reading.silent.map((silent) => [silent.recipeId, silent.reason])).toEqual([
      ["vulnfix-digest-acme-admin", "MISSED"],
    ]);
  });

  it("counts a row whose hold was CLEARED as live again", async () => {
    writeRecipeDefinitions({
      home,
      rows: [
        dailyRow({
          hold: {
            askedIso: "2026-09-10T00:00:00.000Z",
            clearedBy: { atIso: "2026-09-12T00:00:00.000Z", dmChannel: "D0SYN000002", ts: "1789800000.000100" },
            reason: "was off",
          },
        }),
      ],
    });
    stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": STALE } });

    expect(unwrap(await read()).eligibleRows).toBe(1);
  });

  it("carries a current slot's DEFERRED outcome, with what the verb said it was waiting for", async () => {
    writeRecipeDefinitions({ home, rows: [dailyRow()] });
    stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": STALE } });
    const slotIso = judgeRecipeDue({
      definition: dailyRow(),
      nowIso: NOW,
      run: { exitCode: 0, lastRunAtIso: STALE, watermarkIso: STALE },
    }).slotIso!;
    const slot = {
      home,
      nowIso: NOW,
      recipeId: "vulnfix-digest-acme-admin",
      slotAttempts: recipe.slotAttempts,
      slotIso,
    };
    unwrap(
      await beginSlotAttempt({
        ...slot,
        holder: "recipe run-due",
        holderPid: null,
        holderToken: "token-1",
        leaseExpiresIso: "2026-09-19T09:30:00.000Z",
        processAlive: () => true,
      }),
    );
    unwrap(
      await settleSlotAttempt({
        ...slot,
        holderToken: "token-1",
        outcome: { detail: "a top-up generation is still opening", kind: "deferred", settledAtIso: NOW },
      }),
    );

    const [silent] = unwrap(await read()).silent;

    expect(silent!.reason).toBe("DEFERRED");
    expect(silent!.detail).toContain("a top-up generation is still opening");
  });

  describe("a current firing a seat holds", () => {
    const TAKEN = "2026-09-18T11:13:20.286Z";

    /** The stale digest row, its due firing opened by a seat at TAKEN under `leaseExpiresIso`. */
    async function seatHolds({ leaseExpiresIso }: { leaseExpiresIso: string }): Promise<void> {
      writeRecipeDefinitions({ home, rows: [dailyRow()] });
      stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": STALE } });
      const slotIso = judgeRecipeDue({
        definition: dailyRow(),
        nowIso: NOW,
        run: { exitCode: 0, lastRunAtIso: STALE, watermarkIso: STALE },
      }).slotIso!;
      unwrap(
        await beginSlotAttempt({
          holder: "automations-seat-40cae177",
          holderPid: 4242,
          holderToken: "token-1",
          home,
          leaseExpiresIso,
          nowIso: TAKEN,
          processAlive: () => true,
          recipeId: "vulnfix-digest-acme-admin",
          slotAttempts: recipe.slotAttempts,
          slotIso,
        }),
      );
    }

    /** What the reader carries for the row, read with `alive` as the holder probe. */
    async function heldReading({ alive }: { alive: boolean }): Promise<unknown[]> {
      const reading = unwrap(await read({ processAlive: () => alive }));
      return reading.silent.map((silent) => [silent.reason, silent.missedSlots, silent.currentSlotHold]);
    }

    it("stays silent — the slots still went by — and names the seat and when it took the firing", async () => {
      await seatHolds({ leaseExpiresIso: "2026-09-19T09:30:00.000Z" });

      expect(await heldReading({ alive: true })).toEqual([
        ["MISSED", 2, { holder: "automations-seat-40cae177", startedAtIso: TAKEN }],
      ]);
    });

    it("names nobody once the holder's process is proved gone", async () => {
      await seatHolds({ leaseExpiresIso: "2026-09-19T09:30:00.000Z" });

      expect(await heldReading({ alive: false })).toEqual([["MISSED", 2, null]]);
    });

    it("names nobody once the lease has run out, however alive the holder reads", async () => {
      await seatHolds({ leaseExpiresIso: "2026-09-18T11:30:00.000Z" });

      expect(await heldReading({ alive: true })).toEqual([["MISSED", 2, null]]);
    });

    it("refuses, naming both files, when two retired definition files claim one recipe id", async () => {
      await seatHolds({ leaseExpiresIso: "2026-09-19T09:30:00.000Z" });
      const directory = stateHomePaths({ home }).live.recipe.definitionsDir;
      writeFileSync(join(directory, "a-second-copy.json"), JSON.stringify(dailyRow({ cadence: "30 9 * * *" })));

      const lines = unwrapErr(await read({ processAlive: () => true }));
      const failure = lines.join(" ");

      // One refusal, never a roster read past the ambiguity: the ledger cannot say whose firing it holds.
      expect(lines.length).toBe(1);
      expect(failure).toContain("a-second-copy.json");
      expect(failure).toContain("vulnfix-digest-acme-admin.json");
    });
  });

  it("refuses rather than reading clean when the run stamps will not parse", async () => {
    writeRecipeDefinitions({ home, rows: [dailyRow()] });
    const path = stateHomePaths({ home }).live.recipe.definitionRunsJson;
    writeFileSync(path, "{ not json", "utf8");

    const failure = unwrapErr(await read());

    expect(failure.length).toBeGreaterThan(0);
    expect(failure.join(" ")).toContain(path);
  });

  it("reports a definition that will not parse, rather than dropping it silently", async () => {
    const directory = writeRecipeDefinitions({ home, rows: [dailyRow()] });
    stampRecipeRuns({ home, stamps: { "vulnfix-digest-acme-admin": STALE } });
    writeFileSync(join(directory, "broken.json"), JSON.stringify({ recipeId: "broken" }), "utf8");

    const reading = unwrap(await read());

    expect(reading.rejected.length).toBe(1);
    expect(reading.rejected[0]).toContain("broken.json: ");
    expect(reading.definitions).toBe(1);
  });

  it("marks a stopped resync row with its steer id, and leaves an ordinary one beside it unmarked", async () => {
    writeRecipeDefinitions({
      home,
      rows: [
        dailyRow(),
        dailyRow({
          destination: { kind: "local-atlas" },
          kind: RESYNC_KIND,
          params: { argv: ["recipe", "resync", "--atlas", "aether"] },
          recipeId: "resync-atlas-aether",
        }),
      ],
    });
    stampRecipeRuns({ home, stamps: { "resync-atlas-aether": STALE, "vulnfix-digest-acme-admin": STALE } });

    const reading = unwrap(await read());

    expect(reading.rejected).toEqual([]);
    expect(reading.silent.map((silent) => [silent.recipeId, silent.steerId])).toEqual([
      ["resync-atlas-aether", "resync-restart"],
      ["vulnfix-digest-acme-admin", undefined],
    ]);
  });
});

describe("currentSlotReadingOf", () => {
  const OPEN: RecipeSlotAttempt = {
    attempt: 1,
    holder: "automations-seat-b41b8c85",
    holderPid: 89636,
    holderToken: "token",
    leaseExpiresIso: "2026-09-19T09:30:00.000Z",
    outcome: null,
    recipeId: "slack-owed-daily",
    runStartedAtIso: "2026-09-18T11:41:36.614Z",
    schemaVersion: 1,
    slotIso: "2026-09-18T10:55:00.000Z",
    startedAtIso: "2026-09-18T11:37:06.978Z",
  };

  it("keeps a settled firing's outcome and names no holder — that firing is over", () => {
    const outcome = { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-18T11:42:10.862Z" } as const;

    expect(currentSlotReadingOf({ nowIso: NOW, processAlive: () => true, stored: { ...OPEN, outcome } })).toEqual({
      currentSlotHold: null,
      currentSlotOutcome: outcome,
    });
  });

  it("reads nothing at all off a firing nobody has attempted", () => {
    expect(currentSlotReadingOf({ nowIso: NOW, processAlive: () => true, stored: null })).toEqual({
      currentSlotHold: null,
      currentSlotOutcome: null,
    });
  });

  it("names the holder of an open firing under a live lease", () => {
    expect(currentSlotReadingOf({ nowIso: NOW, processAlive: () => true, stored: OPEN })).toEqual({
      currentSlotHold: { holder: "automations-seat-b41b8c85", startedAtIso: "2026-09-18T11:37:06.978Z" },
      currentSlotOutcome: null,
    });
  });
});
