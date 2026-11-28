/**
 * The running list's two files: `$home/talk/running-list.json` (`0600`), read whole and rewritten whole under its lock,
 * and `$home/talk/running-list-removals.jsonl` (`0600`), the journal a removal appends to under that same lock. What the
 * list holds and what an append does to it is `./runningList.ts`, what a removal row is `./runningListRemovals.ts`;
 * this is only where they live.
 *
 * A read is the stored list less every item a removal row names, so the next add rewrites the file without it. The
 * lock is held across the read, the duplicate-id check, the numbering and the replace, and across a removal's read and
 * its append, so two writers — the console route and a fleet session's verb, say — never number two items the same,
 * drop one another's item, or remove an item another writer is putting back.
 */
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { appendLines } from "#lib/appendSeparator.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";
import { writeFileAtomic } from "#lib/writeAtomic.js";

import { readJsonlLines } from "../corpus/corpusStore.js";
import { stateHomePaths } from "../stateHome.js";

import { CALL_LOCK_WAIT_MS, holdCallLock } from "./callLock.js";
import { processStartOf, type StartOf } from "./relayLease.js";
import {
  EMPTY_RUNNING_LIST,
  type RunningListDocument,
  type RunningListDraft,
  type RunningListItem,
  runningListDocumentOf,
  withRunningListItem,
} from "./runningList.js";
import { type RunningListError, RunningListErrors } from "./runningListErrors.js";
import {
  type RunningListRemoval,
  type RunningListRemover,
  removableRunningListItem,
  removalOfRequest,
  runningListRemovalLine,
  runningListRemovalOf,
  runningListRemovalProblem,
  withoutRemovedItems,
} from "./runningListRemovals.js";

/** The talk directory's mode: the owner's alone, like every other private directory in the home. */
const DIR_MODE = 0o700;

/** The list file's mode, and the removals journal's: what the owner pasted is theirs alone. */
const FILE_MODE = 0o600;

/**
 * Read the stored list file alone, before any removal applies. A home that has never held an item reads as the empty
 * list; a file that is there and will not read or decode is an error, never an empty list.
 *
 * @returns the stored list, or why it could not be read
 */
function readStoredRunningList({ home }: { home: string }): Result<RunningListDocument, RunningListError> {
  const path = stateHomePaths({ home }).talkRunningListJson;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause: unknown) {
    if (isAbsentError({ error: cause, path })) {
      return ok(EMPTY_RUNNING_LIST);
    }
    return err(RunningListErrors.storeIo({ cause, path }));
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "the running list", text });
  } catch (cause: unknown) {
    return err(
      RunningListErrors.storeUnreadable({ path, why: cause instanceof Error ? cause.message : String(cause) }),
    );
  }
  return runningListDocumentOf({ path, value });
}

/**
 * Every removal row the journal holds, in order — none when there is no journal yet. Refused whole on any damage: a
 * line the verb did not write, a blank interior line, or a last line with no newline.
 *
 * @param home the state home
 * @returns the rows, or why the journal cannot be trusted
 */
export function readRunningListRemovals({
  home,
}: {
  home: string;
}): Result<readonly RunningListRemoval[], RunningListError> {
  const path = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
  const rows: RunningListRemoval[] = [];
  let blankAt: number | undefined;
  let last = "";
  let damage: RunningListError | undefined;
  try {
    readJsonlLines({
      noFollow: true,
      onLine: ({ line, index }) => {
        last = line;
        if (damage !== undefined) {
          return;
        }
        // Only the slice after the final newline may be empty, so a second blank, or a row after one, is damage.
        if (blankAt !== undefined) {
          damage = RunningListErrors.removalsUnreadable({ path, why: `line ${String(blankAt + 1)} is blank` });
          return;
        }
        if (line === "") {
          blankAt = index;
          return;
        }
        const row = runningListRemovalOf({ line, lineNumber: index + 1, path });
        if (row.isErr()) {
          damage = row.error;
          return;
        }
        rows.push(row.value);
      },
      path,
      strictUtf8: true,
    });
  } catch (cause: unknown) {
    if (isAbsentError({ error: cause, path })) {
      return ok([]);
    }
    return err(
      RunningListErrors.removalsUnreadable({ path, why: cause instanceof Error ? cause.message : String(cause) }),
    );
  }
  if (damage !== undefined) {
    return err(damage);
  }
  if (last !== "") {
    return err(
      RunningListErrors.removalsUnreadable({
        path,
        why:
          "its last line has no newline, so a removal was cut off mid-write and did not take; delete that unfinished " +
          "last line to repair it, and remove the item again if the list still shows it",
      }),
    );
  }
  return ok(rows);
}

/**
 * Read the list as every reader sees it: the stored file less every item a removal row names. A home that has never
 * held an item reads as the empty list; a list file or a removals journal that is there and will not read is an error,
 * never an empty list or a removal forgotten.
 *
 * @param home the state home
 * @returns the list, or why it could not be read
 */
export function readRunningList({ home }: { home: string }): Result<RunningListDocument, RunningListError> {
  return readListAndRemovals({ home }).map(({ document }) => document);
}

/** The list as every reader sees it, and the journal rows it was read through. */
function readListAndRemovals({
  home,
}: {
  home: string;
}): Result<
  { readonly document: RunningListDocument; readonly removals: readonly RunningListRemoval[] },
  RunningListError
> {
  const stored = readStoredRunningList({ home });
  if (stored.isErr()) {
    return err(stored.error);
  }
  const removals = readRunningListRemovals({ home });
  if (removals.isErr()) {
    return err(removals.error);
  }
  return ok({
    document: withoutRemovedItems({ document: stored.value, removals: removals.value }),
    removals: removals.value,
  });
}

/**
 * Run one write under the list's lock, its directory made first: the lock is released however the write ends, and a
 * throw inside it is the store's I/O error.
 *
 * @param write the work done while the lock is held
 * @param waitMs how long to wait for another writer
 * @param startOf a pid's start time, so a dead lock holder is a fixture
 * @returns what the write answered, or why the lock or the directory could not be had
 */
function underListLock<T>({
  home,
  write,
  waitMs,
  startOf,
}: {
  home: string;
  write: () => Result<T, RunningListError>;
  waitMs: number;
  startOf: StartOf;
}): Result<T, RunningListError> {
  const path = stateHomePaths({ home }).talkRunningListJson;
  try {
    mkdirSync(dirname(path), { mode: DIR_MODE, recursive: true });
  } catch (cause: unknown) {
    return err(RunningListErrors.storeIo({ cause, path: dirname(path) }));
  }
  let release: () => void;
  try {
    release = holdCallLock({ path, pid: process.pid, startOf, waitMs });
  } catch (cause: unknown) {
    return err(RunningListErrors.lockHeld({ cause, path: `${path}.lock` }));
  }
  try {
    return write();
  } catch (cause: unknown) {
    return err(RunningListErrors.storeIo({ cause, path }));
  } finally {
    release();
  }
}

/**
 * Add one draft to the list under its lock: a retry of an id the list still holds answers with that item and writes
 * nothing, and an id a removal row names is refused as removed and writes nothing; otherwise the item goes on top, the
 * oldest past ten falls off, and the file is replaced atomically, without any item a removal row names.
 *
 * @param draft a draft `runningListDraftOf` accepted
 * @param nowIso the instant the list takes it, read inside the lock
 * @param waitMs how long to wait for another writer, 10 s unless a test narrows it
 * @param startOf a pid's start time, injected so a dead lock holder is a fixture
 * @returns the item and whether it was added, or why it could not be
 */
export function appendRunningList({
  home,
  draft,
  nowIso,
  waitMs = CALL_LOCK_WAIT_MS,
  startOf = (candidate) => processStartOf({ pid: candidate }),
}: {
  home: string;
  draft: RunningListDraft;
  nowIso: () => string;
  waitMs?: number;
  startOf?: StartOf;
}): Result<{ readonly item: RunningListItem; readonly appended: boolean }, RunningListError> {
  const path = stateHomePaths({ home }).talkRunningListJson;
  return underListLock({
    home,
    startOf,
    waitMs,
    write: () => {
      const read = readListAndRemovals({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      const removed = removalOfRequest({ id: draft.id, removals: read.value.removals });
      if (removed !== undefined) {
        return err(RunningListErrors.itemRemoved({ id: draft.id, seq: removed.item.seq }));
      }
      const next = withRunningListItem({ atIso: nowIso(), document: read.value.document, draft });
      if (next.appended) {
        writeFileAtomic({
          contents: `${safeJsonStringify({ label: "the running list", space: 2, value: next.document })}\n`,
          dirMode: DIR_MODE,
          fileMode: FILE_MODE,
          path,
        });
      }
      return ok({ appended: next.appended, item: next.item });
    },
  });
}

/**
 * Remove one voice or fleet item by its number, under the list's lock: the list is read as every reader sees it, the
 * item checked there, and one durable row naming it whole appended to the removals journal — that row is the removal,
 * and the list file itself is not touched. The owner's own item, or a number the list does not hold, writes nothing.
 *
 * @param seq the number of the item to remove
 * @param removedBy who ran the removal, as the verb observed it
 * @param nowIso the instant the row records, read inside the lock
 * @param waitMs how long to wait for another writer, 10 s unless a test narrows it
 * @param startOf a pid's start time, injected so a dead lock holder is a fixture
 * @returns the row written and the journal's path, or why nothing was
 */
export function removeFromRunningList({
  home,
  seq,
  removedBy,
  nowIso,
  waitMs = CALL_LOCK_WAIT_MS,
  startOf = (candidate) => processStartOf({ pid: candidate }),
}: {
  home: string;
  seq: number;
  removedBy: RunningListRemover;
  nowIso: () => string;
  waitMs?: number;
  startOf?: StartOf;
}): Result<{ readonly removal: RunningListRemoval; readonly journalPath: string }, RunningListError> {
  const journalPath = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
  return underListLock({
    home,
    startOf,
    waitMs,
    write: () => {
      const read = readRunningList({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      const item = removableRunningListItem({ document: read.value, seq });
      if (item.isErr()) {
        return err(item.error);
      }
      const removal: RunningListRemoval = { item: item.value, removedAtIso: nowIso(), removedBy };
      const problem = runningListRemovalProblem({ removal });
      if (problem !== undefined) {
        return err(RunningListErrors.removalsUnreadable({ path: journalPath, why: problem }));
      }
      // The append's mode applies only when it creates the file, so a journal already there is brought back to it first;
      // the read above refused a journal that is a link, so this never reaches another file.
      try {
        chmodSync(journalPath, FILE_MODE);
      } catch (cause: unknown) {
        if (!isAbsentError({ error: cause, path: journalPath })) {
          return err(RunningListErrors.storeIo({ cause, path: journalPath }));
        }
      }
      try {
        appendLines({
          durable: true,
          mode: FILE_MODE,
          noFollow: true,
          path: journalPath,
          text: `${runningListRemovalLine({ removal })}\n`,
        });
      } catch (cause: unknown) {
        return err(RunningListErrors.storeIo({ cause, path: journalPath }));
      }
      return ok({ journalPath, removal });
    },
  });
}
