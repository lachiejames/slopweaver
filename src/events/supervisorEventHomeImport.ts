/**
 * The supervisor stream's retired home files, read ONCE by the store's import and never again: the stream
 * (`$SLOPWEAVER_HOME/live/events/stream.jsonl`) and its named byte-offset cursors (`live/events/cursors/<name>.json`).
 *
 * This is the only module that names those paths. The stream's lines are copied verbatim by the ledger import
 * (`src/store/ledgerImport.ts`); each cursor's byte offset becomes the `seq` of the last line it had read inside that
 * same transaction (`offsetCursorRows`), which is why the cursors are the stream ledger's COMPANION rather than an
 * import of their own.
 */
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { decodeCursorRecord } from "#lib/cursorRecord.js";
import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError, readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { KeyedImportRecord } from "../store/keyedRegister.js";
import type { LedgerImportFile, LedgerOffsetCursor } from "../store/ledgerRegister.js";
import type { ImportSource } from "../store/registerImport.js";
import { type SupervisorEventStoreError, SupervisorEventStoreErrors } from "./errors.js";

/** What a retired cursor file's name had to be; a file named otherwise was never a cursor this code wrote. */
const RETIRED_CURSOR_FILE = /^([a-z0-9][a-z0-9-]{0,63})\.json$/;

/**
 * The retired stream file, as the one file the `supervisor-events` ledger imports.
 *
 * @param home the Slopweaver home
 * @returns the stream file, in the single (`''`) stream
 */
export function supervisorEventImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], SupervisorEventStoreError> {
  const path = stateHomePaths({ home }).live.events.streamJsonl;
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}

/**
 * Every retired named cursor, as a byte offset into the retired stream file for the import to translate.
 *
 * A cursor file that is there and will not decode refuses the whole import, naming the file: read as absent it would
 * rewind that reader to the start and re-deliver the whole stream as new, which is the replay the cursor existed to
 * prevent.
 *
 * @param home the Slopweaver home
 * @returns `absent` with no cursor directory, every cursor otherwise, or the file that would not read
 */
export function readRetiredSupervisorCursors({
  home,
}: {
  home: string;
}): Result<ImportSource<LedgerOffsetCursor>, SupervisorEventStoreError> {
  const paths = stateHomePaths({ home }).live.events;
  const streamRelative = relative(home, paths.streamJsonl);
  let names: string[];
  try {
    names = readdirSync(paths.cursorsDir).toSorted();
  } catch (cause) {
    if (isAbsentError({ error: cause, path: paths.cursorsDir })) {
      return ok({ state: "absent" });
    }
    return err(
      SupervisorEventStoreErrors.importUnreadable({
        detail: errorMessage({ error: cause }),
        source: relative(home, paths.cursorsDir),
      }),
    );
  }
  const records: LedgerOffsetCursor[] = [];
  for (const file of names) {
    const record = retiredCursorOf({ file, home, streamRelative });
    if (record.isErr()) {
      return err(record.error);
    }
    if (record.value !== undefined) {
      records.push(record.value);
    }
  }
  return ok({ records, state: "present" });
}

/**
 * One file of the retired cursor directory as the cursor it imports as, or `undefined` for a file that names no
 * cursor or is gone.
 *
 * @param home the Slopweaver home
 * @param file the file's name in the cursor directory
 * @param streamRelative the retired stream file's path relative to the home, which every offset is into
 * @returns the cursor, `undefined`, or the refusal naming the file
 */
function retiredCursorOf({
  home,
  file,
  streamRelative,
}: {
  home: string;
  file: string;
  streamRelative: string;
}): Result<LedgerOffsetCursor | undefined, SupervisorEventStoreError> {
  const name = RETIRED_CURSOR_FILE.exec(file)?.[1];
  if (name === undefined) {
    return ok(undefined);
  }
  const path = join(stateHomePaths({ home }).live.events.cursorsDir, file);
  const source = relative(home, path);
  const text = readStrictFileIfPresent({ operation: "read a retired supervisor stream cursor", path });
  if (text.isErr()) {
    return err(SupervisorEventStoreErrors.importUnreadable({ detail: text.error.message, source }));
  }
  if (text.value === null) {
    return ok(undefined);
  }
  const record = decodeCursorRecord({ positionKey: "offset", text: text.value });
  if (record.isErr()) {
    return err(SupervisorEventStoreErrors.importUnreadable({ detail: record.error.join("; "), source }));
  }
  const { position, recordedAtIso } = record.value;
  return ok({
    document: recordedAtIso === undefined ? {} : { recordedAtIso },
    key: name,
    offset: position,
    relativePath: streamRelative,
  });
}

/**
 * The cursor register's OWN import, which never runs: the stream ledger's import claims this register's marker in its
 * own transaction, and the port reads the ledger first. Reached anyway, it refuses rather than claiming the marker
 * over nothing and stranding the retired cursors.
 *
 * @param home the Slopweaver home
 * @returns the refusal naming the cursor directory
 */
export function refuseCursorImportOutsideStream({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, SupervisorEventStoreError> {
  return err(
    SupervisorEventStoreErrors.importUnreadable({
      detail: "the cursors are imported only by the supervisor stream's own import — read the stream first",
      source: relative(home, stateHomePaths({ home }).live.events.cursorsDir),
    }),
  );
}
