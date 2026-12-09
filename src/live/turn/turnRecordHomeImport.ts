/**
 * The retired `live/slack/` directories of the turn lane's per-ask records, read for their ONE-TIME import into the
 * store: the dispatch records, turn markers and worker sessions (one `<channel>-<messageTs>.json` each), the review,
 * checkpoint and detective directories (one `<channel>-<messageTs>/` each), and the progress logs and turn journals
 * (one `<channel>-<messageTs>.jsonl` each).
 *
 * The ONLY place the turn records touch a legacy path (`stateHomePaths(...).live`): the store consults these readers
 * when a register or ledger has no import marker, and never again.
 *
 * ## One rotten file neither blocks a register nor vanishes
 *
 * A per-key file that is not JSON imports as `{ unparseableImport: <reason> }`, which every turn decoder rejects, so it
 * surfaces later as that one key's `TURN_RECORD_INVALID` — exactly as the corrupt file surfaced for its own ask. A
 * file that will not READ at all (a permission error) refuses the whole import, because its bytes cannot be carried.
 *
 * ## The file's own instant is kept
 *
 * Each record carries its file's modification time, which becomes the row's `created_at`/`updated_at` (a ledger line's
 * `recorded_at`): `turn freeze` windows a record set by when each record was last written, and an import stamped "now"
 * would put every old record inside every window.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { LedgerImportFile } from "../../store/ledgerImport.js";
import type { ImportSource } from "../../store/registerImport.js";
import { type TurnRecordError, TurnRecordErrors, type TurnRecordRegister } from "./turnRecordErrors.js";

/**
 * The retired layout's directories under one root — read by the one-time imports below, and WRITTEN by `turn freeze`,
 * whose fixture keeps this layout as its export format so a committed fixture never has to be re-frozen. A replay
 * materialises the fixture as a home, and the store imports it from exactly these paths.
 */
export interface RetiredTurnLayout {
  readonly asksJsonl: string;
  readonly dispatches: string;
  readonly turnMarkers: string;
  readonly reviews: string;
  readonly checkpoints: string;
  readonly detectives: string;
}

/**
 * The retired turn-record layout under a root.
 *
 * @param home the root — a live home for an import, a freeze's staging directory for an export
 * @returns each retired directory (and the retired ask log) under it
 */
export function retiredTurnLayout({ home }: { home: string }): RetiredTurnLayout {
  const slack = stateHomePaths({ home }).live.slack;
  return {
    asksJsonl: slack.asksJsonl,
    checkpoints: slack.checkpoints,
    detectives: slack.detectives,
    dispatches: slack.dispatches,
    reviews: slack.reviews,
    turnMarkers: slack.turnMarkers,
  };
}

/** A keyed register's import source, or the refusal. */
type KeyedImport = Result<ImportSource<KeyedImportRecord>, TurnRecordError>;

/** How a legacy file's text becomes the document its row holds. */
type DocumentOf = (request: { readonly text: string }) => unknown;

/** One legacy file a keyed register imports. */
interface KeyedFile {
  readonly path: string;
  readonly key: string;
}

/** The field a per-key file that was not JSON imports under; every turn decoder rejects a document carrying it. */
export const UNPARSEABLE_IMPORT_FIELD = "unparseableImport";

/** The current verdict and every superseded one a review directory holds. */
const VERDICT_FILE = /^verdict(?:-superseded-.+)?\.json$/u;
/** A reviewed-answer snapshot's file name. */
const REVIEWED_ANSWER_FILE = /^answer-reviewed-.+\.json$/u;
/** A checkpointed draft's file name. */
const DRAFT_FILE = /^draft-.+\.json$/u;

/**
 * A file's text as the JSON value it holds, or the stand-in its decoder rejects.
 *
 * @param text the file's text
 * @returns the parsed value, or `{ unparseableImport: <reason> }`
 */
function jsonDocument({ text }: { text: string }): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    return { [UNPARSEABLE_IMPORT_FIELD]: `not JSON: ${errorMessage({ error })}` };
  }
}

/**
 * A file's text kept verbatim, as `{ text }`.
 *
 * @param text the file's text
 * @returns the document
 */
function textDocument({ text }: { text: string }): unknown {
  return { text };
}

/**
 * A file's text kept verbatim, as `{ markdown }`.
 *
 * @param text the file's text
 * @returns the document
 */
function markdownDocument({ text }: { text: string }): unknown {
  return { markdown: text };
}

/**
 * The refusal for a legacy path that exists and would not read.
 *
 * @param error what the read threw
 * @param path the path
 * @param register the register importing it
 * @param home the state home, so the refusal names the path relative to it
 * @returns the refusal
 */
function unreadable({
  error,
  path,
  register,
  home,
}: {
  error: unknown;
  path: string;
  register: TurnRecordRegister;
  home: string;
}): TurnRecordError {
  return TurnRecordErrors.importUnreadable({ detail: errorMessage({ error }), register, source: relative(home, path) });
}

/**
 * The entries of a directory, sorted. An absent directory holds none: the home never wrote that record.
 *
 * @param dir the directory
 * @param register the register importing it
 * @param home the state home
 * @returns the entry names, or the refusal
 */
function entriesOf({
  dir,
  register,
  home,
}: {
  dir: string;
  register: TurnRecordRegister;
  home: string;
}): Result<readonly string[], TurnRecordError> {
  try {
    return ok(readdirSync(dir).toSorted());
  } catch (error) {
    if (isAbsentError({ error, path: dir })) {
      return ok([]);
    }
    return err(unreadable({ error, home, path: dir, register }));
  }
}

/**
 * Read a set of legacy files into keyed records, each stamped with its file's modification time.
 *
 * @param files each file's path and the key it imports under
 * @param documentOf how a file's text becomes its document
 * @param register the register importing them
 * @param home the state home
 * @returns every record, `absent` when there were none, or the first file that would not read
 */
function recordsOf({
  files,
  documentOf,
  register,
  home,
}: {
  files: readonly KeyedFile[];
  documentOf: DocumentOf;
  register: TurnRecordRegister;
  home: string;
}): KeyedImport {
  const records: KeyedImportRecord[] = [];
  for (const file of files) {
    try {
      const text = readFileSync(file.path, "utf8");
      records.push({ key: file.key, updatedAt: statSync(file.path).mtime, value: documentOf({ text }) });
    } catch (error) {
      return err(unreadable({ error, home, path: file.path, register }));
    }
  }
  return ok(records.length === 0 ? { state: "absent" } : { records, state: "present" });
}

/**
 * A flat directory of `<askKey>.json` files as keyed records, each under its file name's stem.
 *
 * @param dir the directory
 * @param register the register importing it
 * @param home the state home
 * @returns the records, or the refusal
 */
function flatJsonImport({
  dir,
  register,
  home,
}: {
  dir: string;
  register: TurnRecordRegister;
  home: string;
}): KeyedImport {
  const names = entriesOf({ dir, home, register });
  if (names.isErr()) {
    return err(names.error);
  }
  const files = names.value
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ key: name.slice(0, -".json".length), path: join(dir, name) }));
  return recordsOf({ documentOf: jsonDocument, files, home, register });
}

/**
 * The files of every ask's directory that one register holds.
 *
 * @param root the per-ask directories' parent
 * @param register the register importing them
 * @param home the state home
 * @param match which files of an ask's directory the register holds
 * @param keyOf the key a matched file imports under
 * @returns the files, or the refusal
 */
function perAskFiles({
  root,
  register,
  home,
  match,
  keyOf,
}: {
  root: string;
  register: TurnRecordRegister;
  home: string;
  match: (name: string) => boolean;
  keyOf: (request: { readonly askKey: string; readonly name: string }) => string;
}): Result<readonly KeyedFile[], TurnRecordError> {
  const asks = entriesOf({ dir: root, home, register });
  if (asks.isErr()) {
    return err(asks.error);
  }
  const files: KeyedFile[] = [];
  for (const askKey of asks.value) {
    const names = entriesOf({ dir: join(root, askKey), home, register });
    if (names.isErr()) {
      return err(names.error);
    }
    for (const name of names.value.filter(match)) {
      files.push({ key: keyOf({ askKey, name }), path: join(root, askKey, name) });
    }
  }
  return ok(files);
}

/**
 * Per-ask files imported as keyed records.
 *
 * @param root the per-ask directories' parent
 * @param register the register importing them
 * @param home the state home
 * @param match which files the register holds
 * @param keyOf the key a file imports under
 * @param documentOf how a file's text becomes its document
 * @returns the records, or the refusal
 */
function perAskImport({
  root,
  register,
  home,
  match,
  keyOf,
  documentOf,
}: {
  root: string;
  register: TurnRecordRegister;
  home: string;
  match: (name: string) => boolean;
  keyOf: (request: { readonly askKey: string; readonly name: string }) => string;
  documentOf: DocumentOf;
}): KeyedImport {
  const files = perAskFiles({ home, keyOf, match, register, root });
  if (files.isErr()) {
    return err(files.error);
  }
  return recordsOf({ documentOf, files: files.value, home, register });
}

/** A per-ask file keyed `<askKey>/<file name>`. */
const askAndName = ({ askKey, name }: { readonly askKey: string; readonly name: string }): string =>
  `${askKey}/${name}`;
/** A per-ask file keyed by its ask alone. */
const askOnly = ({ askKey }: { readonly askKey: string }): string => askKey;

/**
 * The retired dispatch records, `live/slack/dispatches/<askKey>.json`.
 *
 * @param home the state home
 * @returns each record under its ask key, or the refusal
 */
export function dispatchesImport({ home }: { home: string }): KeyedImport {
  return flatJsonImport({ dir: stateHomePaths({ home }).live.slack.dispatches, home, register: "slack-dispatches" });
}

/**
 * The retired turn markers, `live/slack/turn-markers/<askKey>.json`.
 *
 * @param home the state home
 * @returns each marker under its ask key, or the refusal
 */
export function turnMarkersImport({ home }: { home: string }): KeyedImport {
  return flatJsonImport({ dir: stateHomePaths({ home }).live.slack.turnMarkers, home, register: "slack-turn-markers" });
}

/**
 * The retired worker-session records, `live/slack/worker-sessions/<askKey>.json`.
 *
 * @param home the state home
 * @returns each record under its ask key, or the refusal
 */
export function workerSessionsImport({ home }: { home: string }): KeyedImport {
  return flatJsonImport({
    dir: stateHomePaths({ home }).live.slack.workerSessions,
    home,
    register: "slack-worker-sessions",
  });
}

/**
 * The retired review records, `live/slack/reviews/<askKey>/record.json`, each under its ask key.
 *
 * @param home the state home
 * @returns each record, or the refusal
 */
export function reviewRecordsImport({ home }: { home: string }): KeyedImport {
  return perAskImport({
    documentOf: jsonDocument,
    home,
    keyOf: askOnly,
    match: (name) => name === "record.json",
    register: "slack-review-records",
    root: stateHomePaths({ home }).live.slack.reviews,
  });
}

/**
 * The retired review packets, `live/slack/reviews/<askKey>/packet.md`, each as `{ markdown }` under its ask key.
 *
 * @param home the state home
 * @returns each packet, or the refusal
 */
export function reviewPacketsImport({ home }: { home: string }): KeyedImport {
  return perAskImport({
    documentOf: markdownDocument,
    home,
    keyOf: askOnly,
    match: (name) => name === "packet.md",
    register: "slack-review-packets",
    root: stateHomePaths({ home }).live.slack.reviews,
  });
}

/**
 * The retired verdicts — the current `verdict.json` and every `verdict-superseded-*.json` — each as `{ text }` under
 * `<askKey>/<file name>`. A `verdict-claim-*` file is a claim a crashed process held mid-move and is not imported.
 *
 * @param home the state home
 * @returns each verdict, or the refusal
 */
export function reviewVerdictsImport({ home }: { home: string }): KeyedImport {
  return perAskImport({
    documentOf: textDocument,
    home,
    keyOf: askAndName,
    match: (name) => VERDICT_FILE.test(name),
    register: "slack-review-verdicts",
    root: stateHomePaths({ home }).live.slack.reviews,
  });
}

/**
 * The retired reviewed-answer snapshots, `answer-reviewed-<digest>.json`, each under `<askKey>/<file name>`.
 *
 * @param home the state home
 * @returns each snapshot, or the refusal
 */
export function reviewedAnswersImport({ home }: { home: string }): KeyedImport {
  return perAskImport({
    documentOf: jsonDocument,
    home,
    keyOf: askAndName,
    match: (name) => REVIEWED_ANSWER_FILE.test(name),
    register: "slack-reviewed-answers",
    root: stateHomePaths({ home }).live.slack.reviews,
  });
}

/**
 * The retired checkpointed drafts, `live/slack/checkpoints/<askKey>/draft-<digest>.json`, each as `{ text }` — the
 * worker's own bytes — under `<askKey>/<file name>`.
 *
 * @param home the state home
 * @returns each draft, or the refusal
 */
export function checkpointDraftsImport({ home }: { home: string }): KeyedImport {
  return perAskImport({
    documentOf: textDocument,
    home,
    keyOf: askAndName,
    match: (name) => DRAFT_FILE.test(name),
    register: "slack-checkpoint-drafts",
    root: stateHomePaths({ home }).live.slack.checkpoints,
  });
}

/**
 * The retired detective wave records, `live/slack/detectives/<askKey>/<wave>/wave.json`, each under `<askKey>/<wave>`.
 * The briefs and reports beside them were a running wave's working files and are not imported.
 *
 * @param home the state home
 * @returns each wave record, or the refusal
 */
export function detectiveWavesImport({ home }: { home: string }): KeyedImport {
  const root = stateHomePaths({ home }).live.slack.detectives;
  const register: TurnRecordRegister = "slack-detective-waves";
  const waves = perAskFiles({ home, keyOf: askAndName, match: () => true, register, root });
  if (waves.isErr()) {
    return err(waves.error);
  }
  const files: KeyedFile[] = [];
  for (const wave of waves.value) {
    const names = entriesOf({ dir: wave.path, home, register });
    if (names.isErr()) {
      return err(names.error);
    }
    if (names.value.includes("wave.json")) {
      files.push({ key: wave.key, path: join(wave.path, "wave.json") });
    }
  }
  return recordsOf({ documentOf: jsonDocument, files, home, register });
}

/**
 * Ledger import files, each stamped with its modification time.
 *
 * @param files each file's path and stream
 * @param register the ledger importing them
 * @param home the state home
 * @returns the files, or the first that would not stat
 */
function ledgerFiles({
  files,
  register,
  home,
}: {
  files: readonly { readonly path: string; readonly stream: string }[];
  register: TurnRecordRegister;
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const listed: LedgerImportFile[] = [];
  for (const { path, stream } of files) {
    try {
      listed.push({ path, recordedAt: statSync(path).mtime, relativePath: relative(home, path), stream });
    } catch (error) {
      return err(unreadable({ error, home, path, register }));
    }
  }
  return ok(listed);
}

/**
 * A directory of `<askKey>.jsonl` files as ledger import files, one stream per ask.
 *
 * @param dir the directory
 * @param register the ledger importing it
 * @param home the state home
 * @returns the files, or the refusal
 */
function perAskJsonlFiles({
  dir,
  register,
  home,
}: {
  dir: string;
  register: TurnRecordRegister;
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const names = entriesOf({ dir, home, register });
  if (names.isErr()) {
    return err(names.error);
  }
  const files = names.value
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => ({ path: join(dir, name), stream: name.slice(0, -".jsonl".length) }));
  return ledgerFiles({ files, home, register });
}

/**
 * The retired progress logs, `live/slack/progress/<askKey>.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function progressImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], TurnRecordError> {
  return perAskJsonlFiles({ dir: stateHomePaths({ home }).live.slack.progress, home, register: "slack-progress" });
}

/**
 * The retired turn journals, `live/slack/turn-journal/<askKey>.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function turnJournalImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  return perAskJsonlFiles({
    dir: stateHomePaths({ home }).live.slack.turnJournal,
    home,
    register: "slack-turn-journal",
  });
}

/**
 * The retired checkpoint logs, `live/slack/checkpoints/<askKey>/log.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function checkpointLogImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const register: TurnRecordRegister = "slack-checkpoint-log";
  const logs = perAskFiles({
    home,
    keyOf: askOnly,
    match: (name) => name === "log.jsonl",
    register,
    root: stateHomePaths({ home }).live.slack.checkpoints,
  });
  if (logs.isErr()) {
    return err(logs.error);
  }
  return ledgerFiles({ files: logs.value.map((log) => ({ path: log.path, stream: log.key })), home, register });
}
