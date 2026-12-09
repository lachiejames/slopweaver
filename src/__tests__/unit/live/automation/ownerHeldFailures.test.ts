/**
 * `ownerHeldFailures` over the slot ledger in an in-memory store: a failure settled beneath the owner's standing hold
 * is read back with the finding its row derives, and nothing else is — not one settled before the hold, not one on a
 * row the owner does not hold, not a success, and nothing at all while no owner hold stands. A row that will not
 * read, and a store that will not answer, are NAMED rather than skipped.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import {
  RECIPE_DEFINITION_SCHEMA_VERSION,
  type RecipeDefinition,
  type RecipeHold,
} from "../../../../live/automation/definition.js";
import { failureFindingSlug } from "../../../../live/automation/failureHold.js";
import { ownerHeldFailures } from "../../../../live/automation/ownerHeldFailures.js";
import type { RecipeSlotOutcome } from "../../../../live/automation/slotAttempt.js";
import type { RecipeSlotAttemptPort } from "../../../../live/automation/slotAttemptPort.js";
import { beginSlotAttempt } from "../../../../live/automation/slotLedger.js";
import { settleSlotAttempt } from "../../../../live/automation/slotSettlement.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryRecipeSlotAttemptPort, memorySlotAttemptRegister } from "../../../recipeStore/slotAttemptFake.js";

const HELD_AT = "2026-10-13T03:00:00.000Z";

let home = "";
let slotAttempts: RecipeSlotAttemptPort;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "owner-held-"));
  slotAttempts = memoryRecipeSlotAttemptPort();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A row, carrying `hold` when given. */
function row({ recipeId, hold }: { recipeId: string; hold?: RecipeHold }): RecipeDefinition {
  return {
    cadence: "0 * * * *",
    destination: { kind: "local-atlas" },
    effect: "read",
    enabled: true,
    ...(hold === undefined ? {} : { hold }),
    kind: "verb-run",
    onMissed: "skip",
    params: { argv: ["atlas", "vanta", "sync"] },
    recipeId,
    schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
  };
}

/** The owner's own hold, placed at {@link HELD_AT}. */
const OWNER_HOLD: RecipeHold = { askedIso: HELD_AT, clearedBy: null, reason: "paused while the owner looks" };

/** Take and settle one attempt at `slotIso`, settled at `settledAtIso` with `kind`. */
async function settled({
  recipeId,
  slotIso,
  settledAtIso,
  kind = "dead",
}: {
  recipeId: string;
  slotIso: string;
  settledAtIso: string;
  kind?: "dead" | "succeeded";
}): Promise<void> {
  unwrap(
    await beginSlotAttempt({
      holder: "recipe run-due",
      holderPid: null,
      holderToken: "tok",
      home,
      leaseExpiresIso: "2026-10-14T00:00:00.000Z",
      nowIso: slotIso,
      processAlive: () => true,
      recipeId,
      slotAttempts,
      slotIso,
    }),
  );
  const outcome: RecipeSlotOutcome =
    kind === "dead"
      ? { detail: "exit 1", kind: "dead", reason: "ATTEMPTS_EXHAUSTED", settledAtIso }
      : { exitCode: 0, kind: "succeeded", settledAtIso };
  unwrap(
    await settleSlotAttempt({
      holderToken: "tok",
      home,
      nowIso: settledAtIso,
      outcome,
      recipeId,
      slotAttempts,
      slotIso,
    }),
  );
}

/** Write a retired slot file under the home, imported before anything else touches the ledger. */
function writeRetired({ name, contents }: { name: string; contents: string }): void {
  const dir = stateHomePaths({ home }).live.recipe.slotAttemptsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), contents, "utf8");
}

describe("ownerHeldFailures", () => {
  it("reads back a failure settled after the owner hold, with the finding its row derives", async () => {
    await settled({ recipeId: "vanta", settledAtIso: "2026-10-13T03:05:00.000Z", slotIso: "2026-10-13T02:00:00.000Z" });

    expect(
      await ownerHeldFailures({ definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" })], home, slotAttempts }),
    ).toEqual({
      failures: [
        {
          attempt: 1,
          finding: failureFindingSlug({ attempt: 1, recipeId: "vanta", slotIso: "2026-10-13T02:00:00.000Z" }),
          recipeId: "vanta",
          slotIso: "2026-10-13T02:00:00.000Z",
        },
      ],
      unread: [],
    });
  });

  it("ignores a failure before the owner hold, a success, and a row the owner does not hold", async () => {
    await settled({ recipeId: "vanta", settledAtIso: "2026-10-13T02:30:00.000Z", slotIso: "2026-10-13T01:00:00.000Z" });
    await settled({
      kind: "succeeded",
      recipeId: "vanta",
      settledAtIso: "2026-10-13T03:05:00.000Z",
      slotIso: "2026-10-13T02:00:00.000Z",
    });
    await settled({
      recipeId: "notion",
      settledAtIso: "2026-10-13T03:05:00.000Z",
      slotIso: "2026-10-13T02:00:00.000Z",
    });
    const failureHold: RecipeHold = { ...OWNER_HOLD, finding: "recipe-failing-notion-a1" };

    const read = await ownerHeldFailures({
      definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" }), row({ hold: failureHold, recipeId: "notion" })],
      home,
      slotAttempts,
    });

    expect(read).toEqual({ failures: [], unread: [] });
  });

  it("orders against the EARLIEST of two rows sharing a recipeId, whichever is parsed last", async () => {
    await settled({ recipeId: "vanta", settledAtIso: "2026-10-13T04:00:00.000Z", slotIso: "2026-10-13T02:00:00.000Z" });
    const later: RecipeHold = { ...OWNER_HOLD, askedIso: "2026-10-13T05:00:00.000Z" };

    const read = await ownerHeldFailures({
      definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" }), row({ hold: later, recipeId: "vanta" })],
      home,
      slotAttempts,
    });

    expect(read.failures.map(({ slotIso }) => slotIso)).toEqual(["2026-10-13T02:00:00.000Z"]);
  });

  it("reads nothing, and names nothing unread, while no owner hold stands", async () => {
    writeRetired({ contents: "{", name: "torn.json" });
    await settled({ recipeId: "vanta", settledAtIso: "2026-10-13T03:05:00.000Z", slotIso: "2026-10-13T02:00:00.000Z" });
    const cleared: RecipeHold = {
      ...OWNER_HOLD,
      clearedBy: { atIso: "2026-10-13T04:00:00.000Z", runSlug: "owner-answer" },
    };

    expect(
      await ownerHeldFailures({ definitions: [row({ hold: cleared, recipeId: "vanta" })], home, slotAttempts }),
    ).toEqual({ failures: [], unread: [] });
  });

  it("names a ledger row that will not read while an owner hold stands", async () => {
    writeRetired({ contents: "{", name: "torn.json" });

    expect(
      await ownerHeldFailures({ definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" })], home, slotAttempts }),
    ).toEqual({ failures: [], unread: ["slot row torn"] });
  });

  it("names the whole ledger when the store will not answer, rather than reading it as no failure", async () => {
    const register = memorySlotAttemptRegister();
    register.failNext({ code: "storeUnavailable" });
    const read = await ownerHeldFailures({
      definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" })],
      home,
      slotAttempts: memoryRecipeSlotAttemptPort({ register }),
    });
    expect(read.failures).toEqual([]);
    expect(read.unread).toHaveLength(1);
    expect(read.unread[0]).toContain(KEYED_FAKE_OUTAGE_REASON);
  });

  it("names a hold or a settlement whose instant is no datetime, never ordering a failure against NaN", async () => {
    await settled({ recipeId: "vanta", settledAtIso: "2026-10-13T02:30:00.000Z", slotIso: "2026-10-13T01:00:00.000Z" });
    await settled({ recipeId: "notion", settledAtIso: "not-a-date", slotIso: "2026-10-13T02:00:00.000Z" });

    const read = await ownerHeldFailures({
      definitions: [
        row({ hold: { ...OWNER_HOLD, askedIso: "not-a-date" }, recipeId: "vanta" }),
        row({ hold: OWNER_HOLD, recipeId: "notion" }),
      ],
      home,
      slotAttempts,
    });

    expect(read.failures).toEqual([]);
    expect(read.unread).toHaveLength(2);
    expect(read.unread[0]).toBe('the owner hold on vanta, whose askedIso "not-a-date" is no datetime');
    expect(read.unread[1]).toContain('whose settledAtIso "not-a-date" is no datetime');
  });

  it("names a hold on a calendar impossibility, never rolling an impossible February date into March", async () => {
    const read = await ownerHeldFailures({
      definitions: [row({ hold: { ...OWNER_HOLD, askedIso: "2026-02-30T00:00:00.000Z" }, recipeId: "vanta" })],
      home,
      slotAttempts,
    });

    expect(read.unread).toEqual(['the owner hold on vanta, whose askedIso "2026-02-30T00:00:00.000Z" is no datetime']);
  });

  it("names a retired row carrying an invalid UTF-8 byte rather than importing a repaired one", async () => {
    const dir = stateHomePaths({ home }).live.recipe.slotAttemptsDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "bad-byte.json"),
      Buffer.concat([Buffer.from('{"recipeId":"v'), Buffer.from([0x80]), Buffer.from('"}')]),
    );

    expect(
      await ownerHeldFailures({ definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" })], home, slotAttempts }),
    ).toEqual({ failures: [], unread: ["slot row bad-byte"] });
  });

  it("names a retired row that is a FIFO rather than hanging the import on it", async () => {
    mkdirSync(stateHomePaths({ home }).live.recipe.slotAttemptsDir, { recursive: true });
    execFileSync("mkfifo", [join(stateHomePaths({ home }).live.recipe.slotAttemptsDir, "blocked.json")]);

    expect(
      await ownerHeldFailures({ definitions: [row({ hold: OWNER_HOLD, recipeId: "vanta" })], home, slotAttempts }),
    ).toEqual({ failures: [], unread: ["slot row blocked"] });
  });
});
