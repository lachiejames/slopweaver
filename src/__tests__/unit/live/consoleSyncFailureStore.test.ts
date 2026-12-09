/**
 * The console sync failure ledger's port over the in-memory ledger (`../../consoleSyncFailureFake.ts`): the real port,
 * the real one-time import of the retired `live/console-sync-failures.jsonl`, the database alone swapped.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { ConsoleSyncFailureStoreErrors } from "../../../live/consoleSyncFailureErrors.js";
import { type ConsoleSyncFailure, readConsoleSyncFailures } from "../../../live/consoleSyncFailureStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { inMemoryConsoleSyncFailures } from "../../consoleSyncFailureFake.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";

const FAILURE: ConsoleSyncFailure = {
  failureId: "failure-1",
  slug: "landing",
  startedAtIso: "2026-11-12T09:58:00.000Z",
  title: "slopweaver github landing",
  tookMs: 1_200,
  why: "GitHub answered 502",
};

const HEADER = JSON.stringify({ generation: "0b5c1a3e-7d2f-4c88-9e10-2f6a4b8c9d01" });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "console-sync-store-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Write the retired ledger file, as an older console wrote it.
 *
 * @param bytes the file's whole contents
 * @returns its path
 */
function retiredLedger({ bytes }: { bytes: Buffer | string }): string {
  const path = stateHomePaths({ home }).live.consoleSyncFailuresJsonl;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

describe("the console sync failure port", () => {
  it("reads an empty ledger, with no retired file, as no failures", async () => {
    const { port } = inMemoryConsoleSyncFailures();

    expect(unwrap(await readConsoleSyncFailures({ consoleSyncFailures: port, home }))).toStrictEqual({
      damaged: 0,
      failures: [],
    });
  });

  it("reads the lines the console inserted in seq order, counting one that will not decode", async () => {
    const second = { ...FAILURE, failureId: "failure-2" };
    const { port } = inMemoryConsoleSyncFailures({
      seed: [JSON.stringify(FAILURE), "{not json", HEADER, JSON.stringify(second)],
    });

    // A header-shaped line the console inserted is no retired file's first line, so it is damage like any other.
    expect(unwrap(await port.read({ home }))).toStrictEqual({ damaged: 2, failures: [FAILURE, second] });
  });
});

describe("the one-time import of the retired ledger file", () => {
  it("imports it once, its header skipped and an older row's extra fields ignored, and ignores a later change", async () => {
    const { port, ledger } = inMemoryConsoleSyncFailures();
    const path = retiredLedger({
      bytes: `${HEADER}\n${JSON.stringify({ ...FAILURE, fallbackBytes: 0, fallbackGeneration: "0".repeat(64) })}\n`,
    });

    const first = unwrap(await port.read({ home }));
    writeFileSync(path, `${JSON.stringify({ ...FAILURE, failureId: "late" })}\n`, { flag: "a" });
    const second = unwrap(await port.read({ home }));

    expect(first).toStrictEqual({ damaged: 0, failures: [FAILURE] });
    expect(second).toStrictEqual(first);
    expect(ledger.store.marker).toStrictEqual({ records: 2 });
  });

  it("carries a torn last line and a line that is not UTF-8 across verbatim, each counted", async () => {
    const { port } = inMemoryConsoleSyncFailures();
    retiredLedger({
      bytes: Buffer.concat([
        Buffer.from(`${JSON.stringify(FAILURE)}\n`),
        Buffer.from([0xff, 0x0a]),
        Buffer.from('{"failureId":"torn'),
      ]),
    });

    expect(unwrap(await port.read({ home }))).toStrictEqual({ damaged: 2, failures: [FAILURE] });
  });

  it("refuses a retired path that will not read, naming it, rather than reading no failures", async () => {
    const { port } = inMemoryConsoleSyncFailures();
    mkdirSync(stateHomePaths({ home }).live.consoleSyncFailuresJsonl, { recursive: true });

    const refused = unwrapErr(await port.read({ home }));

    expect(refused.code).toBe("CONSOLE_SYNC_FAILURES_IMPORT_UNREADABLE");
    expect(refused.message).toContain(join("live", "console-sync-failures.jsonl"));
  });

  it("orders a line the console inserted before the first read ahead of the history it then imports", async () => {
    const inserted = { ...FAILURE, failureId: "inserted" };
    const { port } = inMemoryConsoleSyncFailures({ seed: [JSON.stringify(inserted)] });
    retiredLedger({ bytes: `${JSON.stringify(FAILURE)}\n` });

    expect(unwrap(await port.read({ home })).failures.map((failure) => failure.failureId)).toStrictEqual([
      "inserted",
      "failure-1",
    ]);
  });
});

describe("a store outage", () => {
  it("is the typed refusal and never reads the retired file, which is imported once the store answers", async () => {
    const { port, ledger } = inMemoryConsoleSyncFailures();
    retiredLedger({ bytes: `${JSON.stringify(FAILURE)}\n` });
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await port.read({ home }));

    expect(refused).toStrictEqual(
      ConsoleSyncFailureStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(ledger.store.marker).toBe(undefined);
    expect(unwrap(await port.read({ home })).failures).toStrictEqual([FAILURE]);
  });

  it("after the import, refuses rather than reading a DIFFERENT retired file left in place", async () => {
    const { port, ledger } = inMemoryConsoleSyncFailures();
    const path = retiredLedger({ bytes: `${JSON.stringify(FAILURE)}\n` });
    const imported = unwrap(await port.read({ home }));
    writeFileSync(path, `${JSON.stringify({ ...FAILURE, failureId: "different" })}\n`);
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await port.read({ home }));
    const after = unwrap(await port.read({ home }));

    expect(refused.code).toBe("CONSOLE_SYNC_FAILURES_STORE_UNAVAILABLE");
    expect(after).toStrictEqual(imported);
  });
});
