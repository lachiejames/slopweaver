/**
 * The merge hold's store port over an in-memory register (`../../../mergeHoldFake.ts`) — the REAL port, orchestration
 * and retired-file import, the database alone swapped. A throwaway `mkdtempSync` home carries the retired
 * `merge-hold.json` where a case needs one, so the one-time import reads a real file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  DEFAULT_HOLD_STALE_MINUTES,
  type MergeHold,
  mergeHoldDocument,
} from "../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../outbound/github/mergeHoldErrors.js";
import { MERGE_HOLD_STORE_SOURCE, readMergeHolds } from "../../../../outbound/github/mergeHoldStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { inMemoryMergeHolds, unavailableMergeHoldPort } from "../../../mergeHoldFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../singletonRegisterFixture.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-merge-hold-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One standing hold; a case overrides only the field it is about. */
function hold(over: Partial<MergeHold> = {}): MergeHold {
  return {
    atIso: "2026-08-28T01:00:00.000Z",
    holder: "a-session",
    pr: 32,
    repo: "owner/name",
    staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
    staleWarnedAtIso: undefined,
    why: "rebase hell",
    ...over,
  };
}

/** Write the retired hold document under the throwaway home, as a build before the move left it. */
function writeRetired({ text }: { text: string }): void {
  const path = stateHomePaths({ home }).live.github.mergeHoldJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("the merge hold port", () => {
  it("reads nothing held, at no revision, from a home with no row and no retired file — and creates no row", async () => {
    const { port, store } = inMemoryMergeHolds();

    expect(unwrap(await port.read({ home }))).toEqual({ holds: [], revision: undefined });
    expect(store.rows.size).toBe(0);
  });

  it("creates the row from no revision and reads exactly what it wrote", async () => {
    const { port } = inMemoryMergeHolds();

    unwrap(await port.replace({ expectedRevision: undefined, holds: [hold(), hold({ pr: 7, repo: "o/x" })], home }));

    expect(unwrap(await port.read({ home }))).toEqual({ holds: [hold(), hold({ pr: 7, repo: "o/x" })], revision: 1 });
  });

  it("imports the retired merge-hold.json once, and a later change to that file is ignored", async () => {
    writeRetired({ text: JSON.stringify(mergeHoldDocument({ holds: [hold()] })) });
    const { port } = inMemoryMergeHolds();

    expect(unwrap(await port.read({ home }))).toEqual({ holds: [hold()], revision: 1 });
    writeRetired({ text: JSON.stringify(mergeHoldDocument({ holds: [hold({ pr: 99, repo: "o/edited" })] })) });

    expect(unwrap(await port.read({ home }))).toEqual({ holds: [hold()], revision: 1 });
  });

  it("refuses on an outage and never reads the retired file, though a different one is in place", async () => {
    writeRetired({ text: JSON.stringify(mergeHoldDocument({ holds: [hold({ pr: 41 })] })) });

    const read = unwrapErr(await unavailableMergeHoldPort().read({ home }));

    expect(read).toEqual(MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }));
  });

  it("refuses a replace another writer beat, once, writing nothing and retrying nothing", async () => {
    const { port, store } = inMemoryMergeHolds({ seed: { holds: [hold()], home } });
    const read = unwrap(await port.read({ home }));
    unwrap(await port.replace({ expectedRevision: read.revision, holds: [], home }));
    const openedBefore = store.opened;

    const lost = unwrapErr(await port.replace({ expectedRevision: read.revision, holds: [hold({ pr: 41 })], home }));

    expect(lost).toEqual(MergeHoldStoreErrors.revisionConflict({ expectedRevision: 1 }));
    expect(store.opened - openedBefore).toBe(1);
    expect(unwrap(await port.read({ home }))).toEqual({ holds: [], revision: 2 });
  });

  it("refuses a create when a row appeared under it, naming no revision", async () => {
    const { port } = inMemoryMergeHolds({ seed: { holds: [hold()], home } });

    const lost = unwrapErr(await port.replace({ expectedRevision: undefined, holds: [], home }));

    expect(lost).toEqual(MergeHoldStoreErrors.revisionConflict({ expectedRevision: 0 }));
  });

  it("refuses a stored document carrying an entry no hold verb can decode, rather than reading fewer holds", async () => {
    const { port, store } = inMemoryMergeHolds();
    store.rows.set(home, { document: { holds: [hold(), { repo: "o/x" }], version: 1 }, revision: 3 });

    expect(unwrapErr(await port.read({ home }))).toEqual(
      MergeHoldStoreErrors.invalid({
        detail: "it carries an entry no hold verb can decode (1 of 2)",
        source: MERGE_HOLD_STORE_SOURCE,
      }),
    );
  });

  it("refuses the import of a retired file carrying an undecodable entry, and inserts no row", async () => {
    writeRetired({ text: JSON.stringify({ holds: [hold(), { pr: "not a number" }], version: 1 }) });
    const { port, store } = inMemoryMergeHolds();

    expect(unwrapErr(await port.read({ home }))).toEqual(
      MergeHoldStoreErrors.importUnreadable({
        detail: "it carries an entry no hold verb can decode (1 of 2)",
        source: join("live", "github", "merge-hold.json"),
      }),
    );
    expect(store.rows.size).toBe(0);
  });

  it("refuses the import of a retired file that is not JSON at all, naming the file", async () => {
    writeRetired({ text: "{ not json" });

    const refused = unwrapErr(await inMemoryMergeHolds().port.read({ home }));

    expect(refused).toMatchObject({
      code: "MERGE_HOLD_IMPORT_UNREADABLE",
      source: join("live", "github", "merge-hold.json"),
    });
  });
});

describe("readMergeHolds", () => {
  it("answers the standing holds without their revision", async () => {
    const { port } = inMemoryMergeHolds({ seed: { holds: [hold()], home } });

    expect(unwrap(await readMergeHolds({ holds: port, home }))).toEqual([hold()]);
  });

  it("passes the store's refusal through rather than answering nothing held", async () => {
    expect(unwrapErr(await readMergeHolds({ holds: unavailableMergeHoldPort(), home }))).toEqual(
      MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });
});
