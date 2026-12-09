/**
 * The failures the two resync registers in the STORE report — the ownership record (`recipe-resync-owned`, a
 * `singleton_register` row) and the per-target outcomes (`recipe-resync-state`, `keyed_register` rows): an outage, a
 * write that lost its compare-and-set, an ownership document this build cannot read, and a retired `live/recipe/`
 * file the one-time import could not read. Spread into `./outcome.ts`'s `ResyncErrors`, beside the failures that
 * module authored before the move.
 *
 * A store outage is always a refusal: neither port reads the retired file instead.
 */

/** The two resync registers, by the name a refusal prints. */
export type ResyncStoreRegister = "resync-owned" | "resync-state";

/** The store could not be opened or queried for one resync register; nothing read the retired file instead. */
export interface ResyncStoreUnavailableError {
  readonly code: "RESYNC_OWNED_STORE_UNAVAILABLE" | "RESYNC_STATE_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** Another writer moved the row first; nothing was written and nothing is retried. */
export interface ResyncStoreRevisionConflictError {
  readonly code: "RESYNC_OWNED_REVISION_CONFLICT" | "RESYNC_STATE_REVISION_CONFLICT";
  readonly message: string;
  readonly key: string;
  readonly expectedRevision: number;
}

/** The ownership document (stored or retired) is not `{ schemaVersion: 1, recipeIds: string[] }`. */
export interface ResyncOwnedInvalidError {
  readonly code: "RESYNC_OWNED_INVALID";
  readonly message: string;
  readonly source: string;
  readonly detail: string;
}

/** A retired file the one-time import consults could not be read; nothing was imported. */
export interface ResyncImportUnreadableError {
  readonly code: "RESYNC_OWNED_IMPORT_UNREADABLE" | "RESYNC_STATE_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
  readonly detail: string;
}

/** Every store failure a resync register reports. */
export type ResyncStoreError =
  | ResyncImportUnreadableError
  | ResyncOwnedInvalidError
  | ResyncStoreRevisionConflictError
  | ResyncStoreUnavailableError;

/** Each register's codes. */
const CODES = {
  "resync-owned": {
    conflict: "RESYNC_OWNED_REVISION_CONFLICT",
    importUnreadable: "RESYNC_OWNED_IMPORT_UNREADABLE",
    unavailable: "RESYNC_OWNED_STORE_UNAVAILABLE",
  },
  "resync-state": {
    conflict: "RESYNC_STATE_REVISION_CONFLICT",
    importUnreadable: "RESYNC_STATE_IMPORT_UNREADABLE",
    unavailable: "RESYNC_STATE_STORE_UNAVAILABLE",
  },
} as const;

/** How to raise one — the factory the real code calls, so a test built the same way catches a drift. */
export const ResyncStoreErrors = {
  ownedInvalid: ({ source, detail }: { source: string; detail: string }): ResyncOwnedInvalidError => ({
    code: "RESYNC_OWNED_INVALID",
    detail,
    message:
      `the resync ownership record at ${source} is not one this build reads (${detail}) — so which managed rows ` +
      "`register-resyncs` wrote is unknown, and nothing is delisted or retired from it",
    source,
  }),
  storeImportUnreadable: ({
    register,
    source,
    detail,
  }: {
    register: ResyncStoreRegister;
    source: string;
    detail: string;
  }): ResyncImportUnreadableError => ({
    code: CODES[register].importUnreadable,
    detail,
    message:
      `the retired ${source} could not be imported into the ${register} register (${detail}); nothing was ` +
      "imported — restore its permissions or move it aside, then run the verb again",
    source,
  }),
  storeRevisionConflict: ({
    register,
    key,
    expectedRevision,
  }: {
    register: ResyncStoreRegister;
    key: string;
    expectedRevision: number;
  }): ResyncStoreRevisionConflictError => ({
    code: CODES[register].conflict,
    expectedRevision,
    key,
    message:
      `the ${register} record ${key} moved under this write (expected revision ${String(expectedRevision)}); ` +
      "nothing was written and nothing is retried — another process recorded first, run the verb again",
  }),
  storeUnavailable: ({
    register,
    doing,
    reason,
  }: {
    register: ResyncStoreRegister;
    doing: string;
    reason: string;
  }): ResyncStoreUnavailableError => ({
    code: CODES[register].unavailable,
    message:
      `the store could not ${doing} for the ${register} register: ${reason} — nothing was read from or written ` +
      "to the retired file; run `slopweaver store status`",
    reason,
  }),
} as const;
