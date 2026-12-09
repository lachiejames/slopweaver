/**
 * Why the supervisor stream or one of its named cursors could not be read or written — the store-backed stream's one
 * failure union (`ledger_line` `supervisor-events`, keyed register `supervisor-event-cursors`).
 *
 * The callers branch on it: `events tail` answers an unusable cursor NAME with its usage text and everything else with
 * exit 1, and a publisher narrates any of them and carries on (`./store.ts`'s `publishSupervisorEvent`).
 */

/** The cursor name is not one a register key may be. */
export interface SupervisorCursorNameUnusableError {
  readonly code: "CURSOR_NAME_UNUSABLE";
  readonly message: string;
}

/** The store could not be selected, reached or queried. */
export interface SupervisorEventsStoreUnavailableError {
  readonly code: "SUPERVISOR_EVENTS_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The retired stream file, or one retired cursor file, would not read during the one-time import. */
export interface SupervisorEventsImportUnreadableError {
  readonly code: "SUPERVISOR_EVENTS_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** A stored cursor row, or a line the stream refused to hold, is not what this build can read or write. */
export interface SupervisorCursorInvalidError {
  readonly code: "SUPERVISOR_CURSOR_INVALID";
  readonly message: string;
  readonly name: string;
}

/** Another reader moved the named cursor between this run's read and its write. */
export interface SupervisorCursorRevisionConflictError {
  readonly code: "SUPERVISOR_CURSOR_REVISION_CONFLICT";
  readonly message: string;
  readonly name: string;
}

/** The stream refused a line as one it can never hold — empty, or more than one physical line. */
export interface SupervisorEventLineRefusedError {
  readonly code: "SUPERVISOR_EVENT_LINE_REFUSED";
  readonly message: string;
}

/** Every way the store-backed supervisor stream refuses. */
export type SupervisorEventStoreError =
  | SupervisorCursorInvalidError
  | SupervisorCursorNameUnusableError
  | SupervisorCursorRevisionConflictError
  | SupervisorEventLineRefusedError
  | SupervisorEventsImportUnreadableError
  | SupervisorEventsStoreUnavailableError;

/** The one factory for every {@link SupervisorEventStoreError}. */
export const SupervisorEventStoreErrors = {
  cursorInvalid: ({ name, detail }: { name: string; detail: string }): SupervisorCursorInvalidError => ({
    code: "SUPERVISOR_CURSOR_INVALID",
    message: `the supervisor stream cursor ${JSON.stringify(name)} cannot be used (${detail})`,
    name,
  }),
  cursorRevisionConflict: ({ name }: { name: string }): SupervisorCursorRevisionConflictError => ({
    code: "SUPERVISOR_CURSOR_REVISION_CONFLICT",
    message:
      `the supervisor stream cursor ${JSON.stringify(name)} moved while this run read the stream — another ` +
      "reader drained it; re-run to resume from where that one stopped",
    name,
  }),
  importUnreadable: ({
    source,
    detail,
  }: {
    source: string;
    detail: string;
  }): SupervisorEventsImportUnreadableError => ({
    code: "SUPERVISOR_EVENTS_IMPORT_UNREADABLE",
    message:
      `the supervisor stream's one-time import could not read ${source} (${detail}) — repair or remove that ` +
      "file, then re-run; nothing was imported",
    source,
  }),
  lineRefused: ({ detail }: { detail: string }): SupervisorEventLineRefusedError => ({
    code: "SUPERVISOR_EVENT_LINE_REFUSED",
    message: `the supervisor stream refused the event's line: ${detail}`,
  }),
  nameUnusable: ({ name }: { name: string }): SupervisorCursorNameUnusableError => ({
    code: "CURSOR_NAME_UNUSABLE",
    message:
      `cursor name ${JSON.stringify(name)} is not usable: lowercase letters, digits and hyphens only, ` +
      "starting with a letter or digit, at most 64 characters",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): SupervisorEventsStoreUnavailableError => ({
    code: "SUPERVISOR_EVENTS_STORE_UNAVAILABLE",
    message: `the supervisor stream's store could not ${doing}: ${reason}`,
  }),
} as const;
