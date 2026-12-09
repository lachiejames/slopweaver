/**
 * The retirement registry over the store: absence retires nothing, a round trip reads back exactly what was written,
 * the retired file is imported once and every way it can be broken is a typed error rather than "nothing retired", an
 * outage never reads the file, and a write is one compare-and-set refused, not retried, when another writer won.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  type AutomationRetirement,
  AutomationRetirementStoreErrors,
  addAutomationRetirement,
  readAutomationRetirements,
  removeAutomationRetirement,
  retiredRecipeIds,
  writeAutomationRetirements,
} from "../../../../live/automation/retirementStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryRetirementPort, unavailableRetirementPort } from "../../../recipeStore/retirementFake.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../../singletonRegisterFixture.js";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "retirements-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One retirement, overridable field by field. */
function entry(over: Partial<AutomationRetirement> = {}): AutomationRetirement {
  return {
    anchor: "talk:acme-turn",
    recipeId: "inbox-triage-daily",
    retiredAtIso: "2026-11-03T08:00:00.000Z",
    why: "reads a mailbox this install no longer serves",
    words: "turn them off",
    ...over,
  };
}

/** The registry's path under the test home, its directory made. */
function registryPath(): string {
  const path = stateHomePaths({ home }).live.recipe.retirementsJson;
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

/** Read the registry through a fresh in-memory port, importing whatever the retired file holds. */
function readFresh(): ReturnType<typeof readAutomationRetirements> {
  return readAutomationRetirements({ home, retirements: memoryRetirementPort() });
}

describe("readAutomationRetirements", () => {
  it("reads a home with no row and no file as absent, retiring nothing", async () => {
    expect(unwrap(await readFresh())).toEqual({ kind: "absent", retirements: [], revision: undefined });
  });

  it("reads back exactly what was written, at the revision the write made", async () => {
    const retirements = memoryRetirementPort();
    const written = [entry(), entry({ recipeId: "thread-chase-daily" })];
    unwrap(await writeAutomationRetirements({ entries: written, expectedRevision: undefined, home, retirements }));
    expect(unwrap(await readAutomationRetirements({ home, retirements }))).toEqual({
      kind: "present",
      retirements: written,
      revision: 1,
    });
  });

  it("imports the retired file once, and never reads it again", async () => {
    writeFileSync(registryPath(), JSON.stringify({ retirements: [entry()], schemaVersion: 1 }), "utf8");
    const retirements = memoryRetirementPort();
    expect(unwrap(await readAutomationRetirements({ home, retirements })).retirements).toEqual([entry()]);
    writeFileSync(registryPath(), "{not json", "utf8");
    expect(unwrap(await readAutomationRetirements({ home, retirements })).retirements).toEqual([entry()]);
  });

  it("refuses with the outage on a store that is down, never reading the retired file", async () => {
    writeFileSync(registryPath(), "{not json", "utf8");
    expect(unwrapErr(await readAutomationRetirements({ home, retirements: unavailableRetirementPort() }))).toEqual(
      AutomationRetirementStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });

  it("refuses to import a body that is not JSON", async () => {
    writeFileSync(registryPath(), "{not json", "utf8");
    expect(unwrapErr(await readFresh()).code).toBe("RETIREMENTS_MALFORMED");
  });

  it("refuses to import bytes that are not UTF-8 rather than reading them lossily", async () => {
    writeFileSync(registryPath(), Buffer.from([0x7b, 0xff, 0x7d]));
    expect(unwrapErr(await readFresh()).code).toBe("RETIREMENTS_MALFORMED");
  });

  it("refuses to import a recipe retired twice", async () => {
    writeFileSync(registryPath(), JSON.stringify({ retirements: [entry(), entry()], schemaVersion: 1 }), "utf8");
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("RETIREMENTS_MALFORMED");
    expect(error.message).toContain("inbox-triage-daily is retired twice");
  });

  it("refuses to import an entry with a blank why", async () => {
    writeFileSync(registryPath(), JSON.stringify({ retirements: [entry({ why: "  " })], schemaVersion: 1 }), "utf8");
    expect(unwrapErr(await readFresh()).message).toContain("retirements.0.why: must carry a non-whitespace character");
  });

  it("refuses to import an unknown key, since the schema is strict", async () => {
    writeFileSync(registryPath(), JSON.stringify({ extra: true, retirements: [], schemaVersion: 1 }), "utf8");
    expect(unwrapErr(await readFresh()).code).toBe("RETIREMENTS_MALFORMED");
  });

  it("refuses a directory where the retired file should be", async () => {
    mkdirSync(registryPath());
    expect(unwrapErr(await readFresh()).code).toBe("RETIREMENTS_UNREADABLE");
  });

  it("refuses a dangling symlink rather than reading it as absent", async () => {
    symlinkSync(join(home, "nowhere.json"), registryPath());
    expect(unwrapErr(await readFresh()).code).toBe("RETIREMENTS_UNREADABLE");
  });
});

describe("writeAutomationRetirements", () => {
  it("refuses a write pinned to a revision another writer moved, once, leaving that writer's registry standing", async () => {
    const store = memorySingletonStore();
    const retirements = memoryRetirementPort({ store });
    unwrap(await writeAutomationRetirements({ entries: [entry()], expectedRevision: undefined, home, retirements }));
    unwrap(await writeAutomationRetirements({ entries: [], expectedRevision: 1, home, retirements }));
    const opened = store.opened;
    expect(
      unwrapErr(await writeAutomationRetirements({ entries: [entry()], expectedRevision: 1, home, retirements })),
    ).toEqual(AutomationRetirementStoreErrors.revisionConflict({ expectedRevision: 1 }));
    expect(store.opened).toBe(opened + 1);
    expect(store.rows.get(home)).toEqual({ document: { retirements: [], schemaVersion: 1 }, revision: 2 });
  });

  it("refuses to create a registry another writer already created", async () => {
    const retirements = memoryRetirementPort();
    unwrap(await writeAutomationRetirements({ entries: [], expectedRevision: undefined, home, retirements }));
    expect(
      unwrapErr(
        await writeAutomationRetirements({ entries: [entry()], expectedRevision: undefined, home, retirements }),
      ),
    ).toEqual(AutomationRetirementStoreErrors.revisionConflict({ expectedRevision: 0 }));
  });
});

describe("addAutomationRetirement", () => {
  it("adds an entry, sorted by recipe id", () => {
    const added = addAutomationRetirement({
      current: [entry({ recipeId: "thread-chase-daily" })],
      retirement: entry(),
    });
    expect(added.added).toBe(true);
    expect(added.retirements.map((r) => r.recipeId)).toEqual(["inbox-triage-daily", "thread-chase-daily"]);
  });

  it("keeps the first entry when the recipe is already retired", () => {
    const first = entry();
    const added = addAutomationRetirement({ current: [first], retirement: entry({ why: "a second reason" }) });
    expect(added).toEqual({ added: false, retirements: [first] });
  });
});

describe("removeAutomationRetirement", () => {
  it("removes the named entry and answers it", () => {
    const kept = entry({ recipeId: "thread-chase-daily" });
    const removed = removeAutomationRetirement({ current: [entry(), kept], recipeId: "inbox-triage-daily" });
    expect(removed).toEqual({ removed: entry(), retirements: [kept] });
  });

  it("answers null for a recipe not retired", () => {
    const removed = removeAutomationRetirement({ current: [entry()], recipeId: "worktree-prune" });
    expect(removed).toEqual({ removed: null, retirements: [entry()] });
  });
});

describe("retiredRecipeIds", () => {
  it("is every retired id", () => {
    const ids = retiredRecipeIds({ retirements: [entry(), entry({ recipeId: "thread-chase-daily" })] });
    expect([...ids]).toEqual(["inbox-triage-daily", "thread-chase-daily"]);
  });
});
