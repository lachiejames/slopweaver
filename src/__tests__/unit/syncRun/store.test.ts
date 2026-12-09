/**
 * The sync-run ledger's port over the in-memory ledger (`../../syncRunFake.ts`): the real port, the real one-time
 * import of the retired `live/sync-runs/<source>/<run>.jsonl` files, the database alone swapped.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { SyncRunStoreErrors } from "../../../syncRun/errors.js";
import { type SyncRunEvent, syncRunEventLine } from "../../../syncRun/event.js";
import { readRecentSyncRuns, syncRunStream } from "../../../syncRun/store.js";
import { syncRunImportFiles } from "../../../syncRun/syncRunHomeImport.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";
import { inMemorySyncRuns } from "../../syncRunFake.js";

const started = ({ runId }: { runId: string }): SyncRunEvent => ({
  atIso: "2026-10-03T00:00:00.000Z",
  pid: 77,
  runId,
  since: "2026-10-01",
  source: "slack",
  type: "started",
  until: "2026-10-04",
  v: 1,
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-syncstore-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Write one retired run file under the home, as the file ledger wrote it.
 *
 * @param source the source directory
 * @param name the file name, without `.jsonl`
 * @param bytes the file's whole contents
 * @returns the file's path
 */
function retiredRun({ source, name, bytes }: { source: string; name: string; bytes: Buffer | string }): string {
  const dir = join(stateHomePaths({ home }).live.syncRunsDir, source);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.jsonl`);
  writeFileSync(path, bytes);
  return path;
}

const OLD_RUN = "2026-10-01T00-00-00-000Z-oldrun01";
const NEW_RUN = "2026-10-02T00-00-00-000Z-newrun02";

describe("syncRunStream", () => {
  it("names a run by its source, its compact start instant and its id — the retired file's path minus .jsonl", () => {
    expect(syncRunStream({ runId: "newrun02", source: "slack", startedAtIso: "2026-10-02T00:00:00.000Z" })).toBe(
      `slack/${NEW_RUN}`,
    );
  });
});

describe("the sync-run port", () => {
  it("reads no runs, not an error, for a source never synced", async () => {
    const { port } = inMemorySyncRuns();

    expect(unwrap(await readRecentSyncRuns({ home, limit: 3, source: "slack", syncRuns: port }))).toEqual([]);
  });

  it("appends a run's rows to its stream and reads the newest runs first, up to the limit", async () => {
    const { port } = inMemorySyncRuns();
    unwrap(await port.append({ event: started({ runId: "oldrun01" }), home, runStream: `slack/${OLD_RUN}` }));
    unwrap(await port.append({ event: started({ runId: "newrun02" }), home, runStream: `slack/${NEW_RUN}` }));
    unwrap(await port.append({ event: started({ runId: "linear01" }), home, runStream: `linear/${NEW_RUN}` }));

    const runs = unwrap(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(runs).toEqual([
      {
        events: [started({ runId: "newrun02" })],
        malformedLines: 0,
        runId: "newrun02",
        source: "slack",
        stream: `slack/${NEW_RUN}`,
      },
    ]);
    expect(unwrap(await port.sources({ home }))).toEqual(["linear", "slack"]);
  });

  it("keeps only the newest progress rows of a long run, and every other row", async () => {
    const { port } = inMemorySyncRuns();
    const stream = `slack/${NEW_RUN}`;
    unwrap(await port.append({ event: started({ runId: "newrun02" }), home, runStream: stream }));
    for (let done = 1; done <= 70; done += 1) {
      const progress: SyncRunEvent = {
        atIso: "2026-10-03T00:00:00.000Z",
        done,
        metrics: {},
        phase: "channel",
        runId: "newrun02",
        type: "progress",
        v: 1,
      };
      unwrap(await port.append({ event: progress, home, runStream: stream }));
    }

    const [run] = unwrap(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(run!.events.length).toBe(65);
    expect(run!.events[0]!.type).toBe("started");
    expect(run!.events[1]).toMatchObject({ done: 7 });
  });
});

describe("the one-time import of the retired run files", () => {
  it("imports every run file into the stream its path names, once, and ignores a later change to a file", async () => {
    const { port, ledger } = inMemorySyncRuns();
    retiredRun({
      bytes: `${syncRunEventLine({ event: started({ runId: "oldrun01" }) })}\n`,
      name: OLD_RUN,
      source: "slack",
    });
    const newer = retiredRun({
      bytes: `${syncRunEventLine({ event: started({ runId: "newrun02" }) })}\n`,
      name: NEW_RUN,
      source: "slack",
    });

    const first = unwrap(await port.recentRuns({ home, limit: 5, source: "slack" }));
    writeFileSync(newer, `${syncRunEventLine({ event: started({ runId: "changed9" }) })}\n`, { flag: "a" });
    retiredRun({
      bytes: `${syncRunEventLine({ event: started({ runId: "late0001" }) })}\n`,
      name: NEW_RUN,
      source: "linear",
    });
    const second = unwrap(await port.recentRuns({ home, limit: 5, source: "slack" }));

    expect(first.map((run) => [run.stream, run.runId, run.events.length])).toEqual([
      [`slack/${NEW_RUN}`, "newrun02", 1],
      [`slack/${OLD_RUN}`, "oldrun01", 1],
    ]);
    expect(second).toEqual(first);
    expect(unwrap(await port.sources({ home }))).toEqual(["slack"]);
    expect(ledger.store.marker).toEqual({ records: 2 });
  });

  it("carries a torn last line and a line that is not UTF-8 across verbatim, each counted, the run kept", async () => {
    const { port } = inMemorySyncRuns();
    const [before, after] = syncRunEventLine({ event: started({ runId: "neMARKw" }) }).split("MARK");
    retiredRun({
      bytes: Buffer.concat([
        Buffer.from(`${syncRunEventLine({ event: started({ runId: "newrun02" }) })}\n`),
        Buffer.from(before!),
        Buffer.from([0xff]),
        Buffer.from(`${after!}\n`),
        Buffer.from('{"v":1,"type":"fin'),
      ]),
      name: NEW_RUN,
      source: "slack",
    });

    const runs = unwrap(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(runs.map((run) => [run.runId, run.events.length, run.malformedLines])).toEqual([["newrun02", 1, 2]]);
  });

  it("refuses a ledger directory that is a file, naming it, rather than reading no runs", async () => {
    const { port } = inMemorySyncRuns();
    mkdirSync(join(home, "live"), { recursive: true });
    writeFileSync(stateHomePaths({ home }).live.syncRunsDir, "");

    const error = unwrapErr(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(error.code).toBe("SYNC_RUN_IMPORT_UNREADABLE");
    expect(error.message).toContain("live/sync-runs");
  });

  it("passes over an entry of the directory that is not a source directory, and a file that is not a run", () => {
    retiredRun({ bytes: "{}\n", name: NEW_RUN, source: "slack" });
    writeFileSync(join(stateHomePaths({ home }).live.syncRunsDir, "stray.jsonl"), "{}\n");
    writeFileSync(join(stateHomePaths({ home }).live.syncRunsDir, "slack", "notes.txt"), "x");

    const files = unwrap(syncRunImportFiles({ home }));

    expect(files.map((file) => [file.relativePath, file.stream])).toEqual([
      [join("live", "sync-runs", "slack", `${NEW_RUN}.jsonl`), `slack/${NEW_RUN}`],
    ]);
  });
});

describe("a store outage", () => {
  it("is the typed refusal and never reads the retired files, which are imported once the store answers", async () => {
    const { port, ledger } = inMemorySyncRuns();
    retiredRun({
      bytes: `${syncRunEventLine({ event: started({ runId: "newrun02" }) })}\n`,
      name: NEW_RUN,
      source: "slack",
    });
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(refused).toEqual(
      SyncRunStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(ledger.store.marker).toBe(undefined);
    expect(ledger.store.lines).toEqual([]);
  });

  it("after the import, refuses rather than reading a DIFFERENT retired file left in place", async () => {
    const { port, ledger } = inMemorySyncRuns();
    const path = retiredRun({
      bytes: `${syncRunEventLine({ event: started({ runId: "newrun02" }) })}\n`,
      name: NEW_RUN,
      source: "slack",
    });
    const imported = unwrap(await port.recentRuns({ home, limit: 1, source: "slack" }));
    writeFileSync(path, `${syncRunEventLine({ event: started({ runId: "differ01" }) })}\n`);
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await port.recentRuns({ home, limit: 1, source: "slack" }));
    const after = unwrap(await port.recentRuns({ home, limit: 1, source: "slack" }));

    expect(refused.code).toBe("SYNC_RUN_STORE_UNAVAILABLE");
    expect(after).toEqual(imported);
    expect(after[0]!.runId).toBe("newrun02");
  });

  it("refuses an append the same way, writing nothing", async () => {
    const { port, ledger } = inMemorySyncRuns();
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(
      await port.append({ event: started({ runId: "newrun02" }), home, runStream: `slack/${NEW_RUN}` }),
    );

    expect(refused.code).toBe("SYNC_RUN_STORE_UNAVAILABLE");
    expect(ledger.store.lines).toEqual([]);
  });
});
