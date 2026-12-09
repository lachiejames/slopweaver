/**
 * Every reason `automation edit` refuses an invocation or leaves the store as it stood, apart from the edit's own
 * refusals (`../../../live/automation/definitionEditErrors.ts`, carried whole). A caller branches on `code` and
 * displays `message`; each message says what was and was not written.
 */
import type { DefinitionEditError } from "../../../live/automation/definitionEditErrors.js";

/** The argv tail is not an edit: a bad flag, no recipe id, no change asked for, or an anchor that is half of one. */
interface EditUsageError {
  readonly code: "EDIT_USAGE";
  readonly message: string;
}

/** The planned edit was refused before anything was written. */
interface EditPlanRefusedError {
  readonly code: "EDIT_REFUSED";
  readonly message: string;
  readonly refusal: DefinitionEditError;
}

/** The register holds no row for the recipe. */
interface EditRowAbsentError {
  readonly code: "ROW_ABSENT";
  readonly message: string;
}

/** The store could not be read or written; nothing read a retired file instead. */
interface EditStoreUnavailableError {
  readonly code: "STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another write landed on the row between this run's read and its one compare-and-set, which is never retried. */
interface EditRevisionConflictError {
  readonly code: "REVISION_CONFLICT";
  readonly message: string;
}

/** The write was refused for another reason the store named, or the hold lock could not be taken. */
interface EditWriteFailedError {
  readonly code: "WRITE_FAILED";
  readonly message: string;
}

/** Every reason an edit run wrote nothing. */
export type AutomationEditError =
  | EditUsageError
  | EditPlanRefusedError
  | EditRowAbsentError
  | EditStoreUnavailableError
  | EditRevisionConflictError
  | EditWriteFailedError;

/** The one factory for every {@link AutomationEditError}. */
export const AutomationEditErrors = {
  lockBusy: ({ detail }: { detail: string }): EditWriteFailedError => ({
    code: "WRITE_FAILED",
    message: `the definition hold lock is busy, nothing changed: ${detail}`,
  }),
  planRefused: ({ refusal }: { refusal: DefinitionEditError }): EditPlanRefusedError => ({
    code: "EDIT_REFUSED",
    message: refusal.message,
    refusal,
  }),
  revisionConflict: ({ recipeId, revision }: { recipeId: string; revision: number }): EditRevisionConflictError => ({
    code: "REVISION_CONFLICT",
    message:
      `another write landed on recipe '${recipeId}' first (this edit read revision ${String(revision)}); nothing was ` +
      "written and nothing is retried — run the edit again to judge it against the row as it stands now",
  }),
  rowAbsent: ({ recipeId }: { recipeId: string }): EditRowAbsentError => ({
    code: "ROW_ABSENT",
    message:
      `the store's recipe-definitions register holds no row '${recipeId}', so there is nothing to edit — a declared ` +
      "row is written by `slopweaver automation register-standing`; nothing changed",
  }),
  storeUnavailable: ({ cause }: { cause: string }): EditStoreUnavailableError => ({
    code: "STORE_UNAVAILABLE",
    message: `${cause} — nothing changed`,
  }),
  usage: ({ why }: { why: string }): EditUsageError => ({ code: "EDIT_USAGE", message: `automation edit ${why}` }),
  writeFailed: ({ cause }: { cause: string }): EditWriteFailedError => ({
    code: "WRITE_FAILED",
    message: `the row did not write (${cause}) — nothing changed`,
  }),
} as const;
