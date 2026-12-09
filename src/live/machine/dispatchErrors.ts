/**
 * Why the machine dispatch register could not be read or appended to — the store-backed register's one failure
 * union (`ledger_line` `machine-dispatches`).
 *
 * Every reader branches on it the same way: a refusal is never an empty register. `machine capacity --json` refuses
 * rather than print a dispatch block it never read, so the supervisor's load-dispatch gate BLOCKS the tick as
 * unreadable (`../../supervisor/loadDispatchGate.ts`) — fail closed.
 */

/** The store could not be selected, reached or queried. */
export interface MachineDispatchesStoreUnavailableError {
  readonly code: "MACHINE_DISPATCHES_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The retired register file would not read during the one-time import. */
export interface MachineDispatchesImportUnreadableError {
  readonly code: "MACHINE_DISPATCHES_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The register refused a row's line as one it can never hold — empty, or more than one physical line. */
export interface MachineDispatchLineRefusedError {
  readonly code: "MACHINE_DISPATCH_LINE_REFUSED";
  readonly message: string;
}

/** Every way the store-backed dispatch register refuses. */
export type MachineDispatchStoreError =
  MachineDispatchesImportUnreadableError | MachineDispatchesStoreUnavailableError | MachineDispatchLineRefusedError;

/** The one factory for every {@link MachineDispatchStoreError}. */
export const MachineDispatchStoreErrors = {
  importUnreadable: ({
    source,
    detail,
  }: {
    source: string;
    detail: string;
  }): MachineDispatchesImportUnreadableError => ({
    code: "MACHINE_DISPATCHES_IMPORT_UNREADABLE",
    message:
      `the machine dispatch register's one-time import could not read ${source} (${detail}) — repair or remove ` +
      "that file, then re-run; nothing was imported",
    source,
  }),
  lineRefused: ({ detail }: { detail: string }): MachineDispatchLineRefusedError => ({
    code: "MACHINE_DISPATCH_LINE_REFUSED",
    message: `the machine dispatch register refused the row's line: ${detail}`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): MachineDispatchesStoreUnavailableError => ({
    code: "MACHINE_DISPATCHES_STORE_UNAVAILABLE",
    message: `the machine dispatch register's store could not ${doing}: ${reason}`,
  }),
} as const;
