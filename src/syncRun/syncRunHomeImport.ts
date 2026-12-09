/**
 * The sync-run ledger's retired home files, read ONCE by the store's import and never again: one JSONL file per run
 * under `$SLOPWEAVER_HOME/live/sync-runs/<source>/<start stamp>-<runId>.jsonl`.
 *
 * This is the only module that names that directory. Each file becomes one stream of the `sync-runs` ledger, named
 * by its path relative to the directory minus `.jsonl` — the very name a new run's stream takes (`./store.ts`
 * `syncRunStream`), so imported and new runs sort together. The lines themselves are copied verbatim by the ledger
 * import (`src/store/ledgerImport.ts`) and never decoded here.
 */
import { type Dirent, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { LedgerImportFile } from "../store/ledgerRegister.js";
import { type SyncRunStoreError, SyncRunStoreErrors } from "./errors.js";

/** A retired run file's extension; the stream is the name without it. */
const RUN_FILE_SUFFIX = ".jsonl";

/**
 * One directory's entries, an absent directory reading as none.
 *
 * @param home the Slopweaver home, for the relative path a refusal names
 * @param dir the directory to list
 * @returns the entries, or the refusal naming the directory
 */
function entriesOf({ home, dir }: { home: string; dir: string }): Result<readonly Dirent[], SyncRunStoreError> {
  try {
    return ok(readdirSync(dir, { withFileTypes: true }));
  } catch (cause) {
    if (isAbsentError({ error: cause, path: dir })) {
      return ok([]);
    }
    return err(
      SyncRunStoreErrors.importUnreadable({ detail: errorMessage({ error: cause }), source: relative(home, dir) }),
    );
  }
}

/**
 * Every retired run file, as the files the `sync-runs` ledger imports, sorted by their path relative to the home.
 *
 * An entry of the directory that is not itself a directory was never a source this code wrote, so it is passed
 * over; a directory that is there and will not list refuses the import, because reading it as "no runs" would lose
 * every run it held.
 *
 * @param home the Slopweaver home
 * @returns the run files, each in its own stream, or the refusal naming what would not list
 */
export function syncRunImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], SyncRunStoreError> {
  const root = stateHomePaths({ home }).live.syncRunsDir;
  const sources = entriesOf({ dir: root, home });
  if (sources.isErr()) {
    return err(sources.error);
  }
  const files: LedgerImportFile[] = [];
  for (const source of sources.value.filter((entry) => entry.isDirectory())) {
    const dir = join(root, source.name);
    const runs = entriesOf({ dir, home });
    if (runs.isErr()) {
      return err(runs.error);
    }
    for (const run of runs.value.filter((entry) => entry.isFile() && entry.name.endsWith(RUN_FILE_SUFFIX))) {
      const path = join(dir, run.name);
      files.push({
        path,
        relativePath: relative(home, path),
        stream: `${source.name}/${run.name.slice(0, -RUN_FILE_SUFFIX.length)}`,
      });
    }
  }
  return ok(files.toSorted((a, b) => Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath))));
}
