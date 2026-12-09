/**
 * The lap's FAIL-CLOSED read of the merge hold, through the REAL hold port on an in-memory store — no mocks. Only a
 * register that read whole is `clear` or `held`; an outage, an undecodable row and an unreadable retired file are
 * each `unreadable`, never `clear`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readStandingHold } from "../../../../../cli/commands/github/lapPreflightReads.js";
import type { MergeHold } from "../../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../../outbound/github/mergeHoldErrors.js";
import { MERGE_HOLD_STORE_SOURCE } from "../../../../../outbound/github/mergeHoldStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { inMemoryMergeHolds, unavailableMergeHoldPort } from "../../../../mergeHoldFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";

/** A hold another session placed on `acme/widget`. */
const HOLD: MergeHold = {
  atIso: "2026-11-11T00:00:00.000Z",
  holder: "other",
  pr: 99,
  repo: "acme/widget",
  staleMinutes: 30,
  staleWarnedAtIso: undefined,
  why: "w",
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sw-lap-hold-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("readStandingHold", () => {
  it("answers clear when the home has no hold at all", async () => {
    expect(await readStandingHold({ holds: inMemoryMergeHolds().port, home, slug: "acme/widget" })).toEqual({
      kind: "clear",
    });
  });

  it("names the holder of a standing hold, matching the slug in any case", async () => {
    const { port } = inMemoryMergeHolds({ seed: { holds: [HOLD], home } });

    expect(await readStandingHold({ holds: port, home, slug: "Acme/Widget" })).toEqual({
      holder: "other",
      kind: "held",
    });
  });

  it("answers unreadable, never clear, on a store outage — though a clear retired file is in place", async () => {
    const path = stateHomePaths({ home }).live.github.mergeHoldJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ holds: [], version: 1 }));

    expect(await readStandingHold({ holds: unavailableMergeHoldPort(), home, slug: "acme/widget" })).toEqual({
      kind: "unreadable",
      path: MERGE_HOLD_STORE_SOURCE,
      why: MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message,
    });
  });

  it("answers unreadable, never clear, when the stored document carries an entry no hold verb can decode", async () => {
    const { port, store } = inMemoryMergeHolds();
    store.rows.set(home, { document: { holds: [{ repo: "acme/other" }], version: 1 }, revision: 1 });

    expect(await readStandingHold({ holds: port, home, slug: "acme/widget" })).toEqual({
      kind: "unreadable",
      path: MERGE_HOLD_STORE_SOURCE,
      why: MergeHoldStoreErrors.invalid({
        detail: "it carries an entry no hold verb can decode (1 of 1)",
        source: MERGE_HOLD_STORE_SOURCE,
      }).message,
    });
  });
});
