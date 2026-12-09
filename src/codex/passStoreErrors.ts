/**
 * Every way the Codex pass register's store can refuse — the typed union `./passPort.ts` answers in.
 *
 * Folding what the records MEAN stays `./ledger.ts`'s business: this domain answers which bytes exist and whether
 * a write landed. A message never carries the connection string, because `connectStore`'s own refusals are
 * written to be printed and a driver error is reduced to its message.
 */

/** The store could not be opened, queried or closed — selection, connection, a foreign schema or a statement. */
export interface CodexPassStoreUnavailableError {
  readonly code: "CODEX_PASS_STORE_UNAVAILABLE";
  readonly message: string;
}

/** A publish found a row already carrying that artifact id, so nothing was written. */
export interface CodexPassIdTakenError {
  readonly code: "CODEX_PASS_ID_TAKEN";
  readonly message: string;
  readonly artifactId: string;
}

/**
 * A row imported before the exact-byte columns existed: its record is a searchable copy, never the evidence, so no
 * gate may read it until the legacy import fills its bytes.
 */
export interface CodexPassImportRequiredError {
  readonly code: "CODEX_PASS_IMPORT_REQUIRED";
  readonly message: string;
  readonly artifactId: string;
}

/**
 * A byte-less row the legacy import retired because its `state:orchestration/<id>/` directory is gone: no command
 * can fill it, so the refusal names none (`../store/fleet/codexPassSourceGone.ts`).
 */
export interface CodexPassSourceGoneError {
  readonly code: "CODEX_PASS_SOURCE_GONE";
  readonly message: string;
  readonly artifactId: string;
}

/** A record this register cannot turn into a row: it names no instant or no outcome. */
export interface CodexPassUnprojectableError {
  readonly code: "CODEX_PASS_UNPROJECTABLE";
  readonly message: string;
  readonly artifactId: string;
}

/** A row whose exact bytes are not UTF-8 or not a pass record: it exists, so it never reads as "no such pass". */
export interface CodexPassRecordUnreadableError {
  readonly code: "CODEX_PASS_RECORD_UNREADABLE";
  readonly message: string;
  readonly artifactId: string;
}

/** Every failure the Codex pass register's store answers. */
export type CodexPassStoreError =
  | CodexPassStoreUnavailableError
  | CodexPassIdTakenError
  | CodexPassImportRequiredError
  | CodexPassRecordUnreadableError
  | CodexPassSourceGoneError
  | CodexPassUnprojectableError;

/** The legacy import that fills a row's exact bytes, named in every refusal that needs it. */
export const CODEX_PASS_IMPORT_COMMAND = "slopweaver store import-fleet --only codex";

/** The factories every Codex pass store failure is built through. */
export const CodexPassStoreErrors = {
  idTaken: ({ artifactId }: { artifactId: string }): CodexPassIdTakenError => ({
    artifactId,
    code: "CODEX_PASS_ID_TAKEN",
    message: `Codex pass ${artifactId} is already in the store, so nothing was written`,
  }),
  importRequired: ({ artifactId }: { artifactId: string }): CodexPassImportRequiredError => ({
    artifactId,
    code: "CODEX_PASS_IMPORT_REQUIRED",
    message: `Codex pass ${artifactId} has no exact record bytes in the store yet; run \`${CODEX_PASS_IMPORT_COMMAND}\`, which fills it from its legacy directory or retires it when that directory is gone`,
  }),
  recordUnreadable: ({ artifactId }: { artifactId: string }): CodexPassRecordUnreadableError => ({
    artifactId,
    code: "CODEX_PASS_RECORD_UNREADABLE",
    message: `Codex pass ${artifactId} is in the store but its record does not read as one`,
  }),
  sourceGone: ({ artifactId }: { artifactId: string }): CodexPassSourceGoneError => ({
    artifactId,
    code: "CODEX_PASS_SOURCE_GONE",
    message: `Codex pass ${artifactId} was imported without its exact bytes and its legacy directory is gone, so nothing can fill it; no scan counts it`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): CodexPassStoreUnavailableError => ({
    code: "CODEX_PASS_STORE_UNAVAILABLE",
    message: `the store could not ${doing}: ${reason}`,
  }),
  unprojectable: ({ artifactId, reason }: { artifactId: string; reason: string }): CodexPassUnprojectableError => ({
    artifactId,
    code: "CODEX_PASS_UNPROJECTABLE",
    message: `Codex pass ${artifactId} cannot become a store row: ${reason}`,
  }),
} as const;
