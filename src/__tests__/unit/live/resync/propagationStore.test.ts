/**
 * Corpus propagation over the store (`live/resync/propagationStore.ts`), over two in-memory registers with the REAL
 * decoders and the REAL one-time import of `live/recipe/propagation/`: a record written once, the open pass found by
 * its null `retiredAtIso`, a corrupt open pass refused rather than read as none, an outage that never reads the retired
 * files, and a batch write that loses its compare-and-set refused once and never retried.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { joinBatch, type PropagationRecord, propagationIdOf } from "../../../../live/resync/propagationBatch.js";
import { propagationBatchesImport, propagationRecordsImport } from "../../../../live/resync/propagationHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryPropagationPort, memoryPropagationRegisters } from "../../../recipeStore/propagationFake.js";

const NOW = "2026-09-27T14:30:00.000Z";

const RECORD: PropagationRecord = {
  propagatedAtIso: NOW,
  propagationId: propagationIdOf({ recipeId: "resync-corpus-github", syncFinishedAtIso: NOW }),
  recipeId: "resync-corpus-github",
  schemaVersion: 1,
  source: "github",
  surfaces: [
    {
      observedAtIso: NOW,
      producer: "github landing",
      readingId: "2026-09-27T143000.000Z",
      status: "re-derived",
      surface: "pull-requests-review-state",
    },
  ],
  syncFinishedAtIso: NOW,
};

const OPENED = joinBatch({ active: null, batchId: "abcdef01", nowIso: NOW, record: RECORD }).batch;

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "propagation-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The retired propagation directory under the home. */
function retiredDir(): string {
  return stateHomePaths({ home }).live.recipe.propagationDir;
}

/** Write one retired file under the propagation directory. */
function retiredFile({ relative, text }: { relative: string; text: string }): string {
  const path = join(retiredDir(), relative);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text, "utf8");
  return path;
}

describe("propagation records", () => {
  it("writes one record per sync and reads it back whole", async () => {
    const port = memoryPropagationPort();
    unwrap(await port.writeRecord({ home, record: RECORD }));
    expect(unwrap(await port.readRecord({ home, propagationId: RECORD.propagationId }))).toEqual(RECORD);
  });

  it("reads a record that was never written as none", async () => {
    expect(unwrap(await memoryPropagationPort().readRecord({ home, propagationId: "missing" }))).toBe(undefined);
  });

  it("takes a repeat write of the same sync as success, and a different one as a refusal", async () => {
    const registers = memoryPropagationRegisters();
    const port = memoryPropagationPort({ registers });
    unwrap(await port.writeRecord({ home, record: RECORD }));
    unwrap(await port.writeRecord({ home, record: RECORD }));
    expect(registers.records.store.writes).toBe(1);
    const error = unwrapErr(
      await port.writeRecord({ home, record: { ...RECORD, propagatedAtIso: "2026-09-28T00:00:00.000Z" } }),
    );
    expect(error.code).toBe("FILE_INVALID");
    expect(error.message).toContain("already recorded with different content");
  });
});

describe("the open batch", () => {
  it("reads as no pass open before any sync joined", async () => {
    expect(unwrap(await memoryPropagationPort().readActiveBatch({ home }))).toBe(undefined);
  });

  it("opens by insert, replaces by compare-and-set, and answers each new revision", async () => {
    const port = memoryPropagationPort();
    expect(unwrap(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }))).toBe(1);
    expect(unwrap(await port.readActiveBatch({ home }))).toEqual({ batch: OPENED, revision: 1 });
    const confirmed = { ...OPENED, doneThrough: 1 };
    expect(unwrap(await port.writeActiveBatch({ batch: confirmed, expectedRevision: 1, home }))).toBe(2);
    expect(unwrap(await port.readActiveBatch({ home }))).toEqual({ batch: confirmed, revision: 2 });
  });

  it("retires a finished batch by stamping retiredAtIso, leaving no pass open", async () => {
    const port = memoryPropagationPort();
    unwrap(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }));
    unwrap(
      await port.retireActiveBatch({
        batch: { ...OPENED, doneThrough: 1 },
        expectedRevision: 1,
        home,
        retiredAtIso: NOW,
      }),
    );
    expect(unwrap(await port.readActiveBatch({ home }))).toBe(undefined);
  });

  it("refuses a retirement whose batch moved under it as BATCH_RETIRE_FAILED, once", async () => {
    const registers = memoryPropagationRegisters();
    const port = memoryPropagationPort({ registers });
    unwrap(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }));
    const before = registers.batches.store.writes;
    const error = unwrapErr(
      await port.retireActiveBatch({ batch: OPENED, expectedRevision: 7, home, retiredAtIso: NOW }),
    );
    expect(error.code).toBe("BATCH_RETIRE_FAILED");
    expect(error.message).toContain("expected revision 7");
    expect(registers.batches.store.writes).toBe(before + 1);
    expect(unwrap(await port.readActiveBatch({ home }))).toEqual({ batch: OPENED, revision: 1 });
  });

  it("refuses a batch write that lost its compare-and-set, once, without retrying", async () => {
    const registers = memoryPropagationRegisters();
    const port = memoryPropagationPort({ registers });
    unwrap(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }));
    const before = registers.batches.store.writes;
    registers.batches.failNext({ code: "revisionConflict" });
    const error = unwrapErr(await port.writeActiveBatch({ batch: OPENED, expectedRevision: 1, home }));
    expect(error.code).toBe("BATCH_REVISION_CONFLICT");
    expect(registers.batches.store.writes).toBe(before + 1);
  });

  it("refuses an open the store will not take as BATCH_ALREADY_OPEN", async () => {
    // The store's partial unique index refuses a second open under a NEW id; the in-memory fake does not model that
    // index, so the same refusal is driven through an id that is already taken.
    const port = memoryPropagationPort();
    unwrap(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }));
    const error = unwrapErr(await port.writeActiveBatch({ batch: OPENED, expectedRevision: null, home }));
    expect(error.code).toBe("BATCH_ALREADY_OPEN");
    expect(error.message).toContain("batch abcdef01 was not opened");
  });
});

describe("the one-time import of live/recipe/propagation/", () => {
  it("imports the records and the open batch once, and a later change to either file is ignored", async () => {
    const recordPath = retiredFile({ relative: `records/${RECORD.propagationId}.json`, text: JSON.stringify(RECORD) });
    const batchPath = retiredFile({ relative: "batch.json", text: JSON.stringify(OPENED) });
    const port = memoryPropagationPort();
    expect(unwrap(await port.readActiveBatch({ home }))).toEqual({ batch: OPENED, revision: 1 });
    expect(unwrap(await port.readRecord({ home, propagationId: RECORD.propagationId }))).toEqual(RECORD);
    writeFileSync(batchPath, JSON.stringify({ ...OPENED, doneThrough: 1 }), "utf8");
    writeFileSync(recordPath, JSON.stringify({ ...RECORD, propagatedAtIso: "2026-12-01T00:00:00.000Z" }), "utf8");
    expect(unwrap(await port.readActiveBatch({ home }))!.batch.doneThrough).toBe(0);
    expect(unwrap(await port.readRecord({ home, propagationId: RECORD.propagationId }))!.propagatedAtIso).toBe(NOW);
  });

  it("imports a retired batch retired at its file's modification time, so no pass reads as open", () => {
    const path = retiredFile({ relative: "batches/abcdef01.json", text: JSON.stringify(OPENED) });
    utimesSync(path, new Date(NOW), new Date(NOW));
    const imported = unwrap(propagationBatchesImport({ home }));
    expect(imported).toEqual({
      records: [{ key: "abcdef01", updatedAt: new Date(NOW), value: { ...OPENED, retiredAtIso: NOW } }],
      state: "present",
    });
  });

  it("reads a corrupt open batch as an ERROR, never as no pass open — that would seat a second pass", async () => {
    retiredFile({ relative: "batch.json", text: "{ not json" });
    const corrupt = unwrapErr(await memoryPropagationPort().readActiveBatch({ home }));
    expect(corrupt.code).toBe("FILE_INVALID");
    expect(corrupt.message).toContain("recipe-propagation-batches row batch.json: not JSON");
  });

  it("reads an absent directory as nothing to import", () => {
    expect(unwrap(propagationRecordsImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(propagationBatchesImport({ home }))).toEqual({ state: "absent" });
  });

  it("answers an outage as the typed refusal and never imports the retired files", async () => {
    retiredFile({ relative: "batch.json", text: JSON.stringify({ ...OPENED, batchId: "fedcba98" }) });
    const registers = memoryPropagationRegisters();
    registers.batches.failNext({ code: "storeUnavailable" });
    const error = unwrapErr(await memoryPropagationPort({ registers }).readActiveBatch({ home }));
    expect(error.code).toBe("PROPAGATION_STORE_UNAVAILABLE");
    expect(registers.batches.store.marker).toBe(undefined);
    expect(registers.batches.store.rows.size).toBe(0);
  });
});
