/**
 * THE DISPATCH REGISTER — the store-backed I/O for `./dispatchRow.ts`: the `machine-dispatches` ledger
 * (`ledger_line`, one row per register line, in `seq` order), and the reads `slopweaver machine dispatches`,
 * `machine capacity --json` and `machine watch` take off it.
 *
 * ## A settlement is an APPEND, never an edit
 *
 * Settling a row appends a new line carrying the same id and a `settled` block; the reader folds the lines by id,
 * last write winning. The lines are stored verbatim, so the fold below — and its sticky settlement and sticky seat —
 * reads exactly the lines the retired file held.
 *
 * ## Imported once, never read again
 *
 * The retired `live/machine/dispatches.jsonl` is imported by the ledger's first operation
 * (`./dispatchHomeImport.ts`), line for line; after that a line an old build appends to the file is lost, the
 * documented upgrade boundary.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every failure is a {@link MachineDispatchStoreError}. Nothing reads the retired file after the import, and nothing
 * here reads a refusal as an empty register.
 *
 * Everything that DECIDES anything about a row is pure and lives in `./dispatchRow.ts` and `./backoff.ts`.
 */
import type { Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";

import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
  type StoredLedgerLine,
} from "../../store/ledgerRegister.js";
import { type MachineDispatchStoreError, MachineDispatchStoreErrors } from "./dispatchErrors.js";
import { machineDispatchImportFiles } from "./dispatchHomeImport.js";
import { type DispatchRow, isOpen, parseDispatchRow } from "./dispatchRow.js";

/** The register is one ledger stream. */
const STREAM = "";

/** Lines per page of a whole-register read: the fold never holds the register as one string. */
const DISPATCH_PAGE_LINES = 500;

/** Where the register lives, as a reader names it: a store address rather than a home path. */
export const DISPATCH_REGISTER_ADDRESS = "store:machine-dispatches";

/**
 * One row's address — what a board row's `--evidence` and `machine dispatches --json` cite.
 *
 * @param id the dispatch row's id
 * @returns `store:machine-dispatches#<id>`
 */
export function dispatchRowAddress({ id }: { id: string }): string {
  return `${DISPATCH_REGISTER_ADDRESS}#${id}`;
}

/** What one whole-register read found. */
export interface MachineDispatchRead {
  /** Every row, folded by id, NEWEST OBSERVATION FIRST. */
  readonly rows: readonly DispatchRow[];
  /** How many lines would not decode into a row — skipped, never failing the read, but counted. */
  readonly unreadable: number;
}

/** The one door every writer and reader of the dispatch register goes through. */
export interface MachineDispatchPort {
  /** Append one row, or one settlement of an existing row (the same id carrying a `settled` block). */
  readonly append: (request: {
    readonly home: string;
    readonly row: DispatchRow;
  }) => Promise<Result<void, MachineDispatchStoreError>>;
  /** Every row, folded by id so the newest write of each wins. */
  readonly readAll: (request: {
    readonly home: string;
  }) => Promise<Result<MachineDispatchRead, MachineDispatchStoreError>>;
}

/** The ledger's failure factories, in this domain's union. */
export const MACHINE_DISPATCH_LEDGER_ERRORS: LedgerErrorFactories<MachineDispatchStoreError> = {
  alreadyAppended: ({ uniqueKey }) => MachineDispatchStoreErrors.lineRefused({ detail: `key ${uniqueKey} is taken` }),
  importUnreadable: MachineDispatchStoreErrors.importUnreadable,
  lineInvalid: MachineDispatchStoreErrors.lineRefused,
  storeUnavailable: MachineDispatchStoreErrors.storeUnavailable,
};

/**
 * One stored line as a row, or `undefined` when it is not one — not UTF-8, not JSON, or not a complete row.
 *
 * @param line the stored line
 * @returns the row, or `undefined`
 */
function rowOfLine({ line }: { line: StoredLedgerLine }): DispatchRow | undefined {
  const text = ledgerLineText({ line: line.line });
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "a machine dispatch row", text });
  } catch {
    return undefined;
  }
  return parseDispatchRow({ value });
}

/**
 * Fold one decoded row into the rows read so far, keeping the two sticky rules.
 *
 * A settlement is STICKY: a later line for the same id that carries none never re-opens the row. The watch appends a
 * `registered` line before its spawn and the final seat line after it, minutes apart under load, and a settle landing
 * in between would otherwise be undone by the second append. A seat is sticky the same way: a `registered` line
 * never replaces a seat the spawn already reported — a settle that read the row before the final append writes its
 * line carrying the stale `registered`.
 *
 * @param byId the rows folded so far, by id
 * @param row the next row, in register order
 */
function foldRow({ byId, row }: { byId: Map<string, DispatchRow>; row: DispatchRow }): void {
  const prior = byId.get(row.id);
  let merged = row;
  if (row.settled === undefined && prior?.settled !== undefined) {
    merged = { ...merged, settled: prior.settled };
  }
  if (row.seated.kind === "registered" && prior !== undefined && prior.seated.kind !== "registered") {
    merged = { ...merged, seated: prior.seated };
  }
  byId.set(row.id, merged);
}

/** A fold in progress: lines go in one at a time, in seq order, and the read comes out. */
interface DispatchFolder {
  readonly visit: (line: StoredLedgerLine) => void;
  readonly read: () => MachineDispatchRead;
}

/**
 * A fold over the register's lines. A line that will not decode is SKIPPED and counted rather than failing the
 * read: this register is appended to while the machine is in trouble, and one bad line must not blind the gate to
 * every good one.
 *
 * @returns the folder
 */
function dispatchFolder(): DispatchFolder {
  const byId = new Map<string, DispatchRow>();
  let unreadable = 0;
  return {
    read: () => ({
      rows: [...byId.values()].toSorted((a, b) => b.observedIso.localeCompare(a.observedIso)),
      unreadable,
    }),
    visit: (line) => {
      const row = rowOfLine({ line });
      if (row === undefined) {
        unreadable += 1;
        return;
      }
      foldRow({ byId, row });
    },
  };
}

/**
 * Fold the register's lines, in seq order, into its rows — the whole fold over lines already in hand.
 *
 * @param lines the stored lines, in seq order
 * @returns the rows, newest observation first, and how many lines were unreadable
 */
export function foldDispatchLines({ lines }: { lines: readonly StoredLedgerLine[] }): MachineDispatchRead {
  const folder = dispatchFolder();
  for (const line of lines) {
    folder.visit(line);
  }
  return folder.read();
}

/**
 * The port over whichever ledger it is handed — production's or a unit test's in-memory one.
 *
 * @param ledger the `machine-dispatches` ledger
 * @returns the port
 */
export function machineDispatchPortOver({
  ledger,
}: {
  ledger: LedgerOperations<MachineDispatchStoreError>;
}): MachineDispatchPort {
  return {
    append: async ({ home, row }) =>
      (
        await ledger.append({
          home,
          line: safeJsonStringify({ label: "a machine dispatch row", value: row }),
          stream: STREAM,
          uniqueKey: undefined,
        })
      ).map(() => undefined),
    readAll: async ({ home }) => {
      // Page by page, so the register is never one string; the decoded rows are what the fold keeps.
      const folder = dispatchFolder();
      const read = await forEachLedgerPage({
        home,
        ledger,
        pageSize: DISPATCH_PAGE_LINES,
        stream: STREAM,
        visit: (page) => {
          for (const line of page) {
            folder.visit(line);
          }
        },
      });
      return read.map(() => folder.read());
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `machine watch`, `machine dispatches` and `machine capacity` are handed
 */
export function machineDispatchPort(): MachineDispatchPort {
  return machineDispatchPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: MACHINE_DISPATCH_LEDGER_ERRORS,
        importFiles: machineDispatchImportFiles,
        ledger: "machine-dispatches",
      }),
    }),
  });
}

/**
 * Every row in the register, folded by id so the newest write of each wins, NEWEST OBSERVATION FIRST.
 *
 * @param dispatches the register's port
 * @param home the Slopweaver home
 * @returns every row, or the refusal — never an empty register in its place
 */
export async function readDispatchRows({
  dispatches,
  home,
}: {
  dispatches: MachineDispatchPort;
  home: string;
}): Promise<Result<readonly DispatchRow[], MachineDispatchStoreError>> {
  return (await dispatches.readAll({ home })).map((read) => read.rows);
}

/**
 * The OPEN rows, newest first — what the gate reads to decide whether a hold has been answered.
 *
 * @param rows every row in the register
 * @returns the rows nobody has settled
 */
export function openDispatches({ rows }: { rows: readonly DispatchRow[] }): readonly DispatchRow[] {
  return rows.filter((row) => isOpen({ row }));
}

/**
 * The open rows that are an INVESTIGATION — what the gate counts, and a strict subset of
 * {@link openDispatches}.
 *
 * An open row means only that nobody has settled it. A row whose `seated` arm is `none` — a seat the
 * backoff suppressed, or a `cmux spawn` that failed — is an unanswered alert, the opposite of coverage.
 * Counting it as coverage made the one case where the fleet TRIED to investigate and could not the case
 * where the gate stopped asking (review pass r2 `gate-cannot-be-satisfied-by-assertion`). A `registered` row
 * does not cover either: its spawn never reported, and a spawn nobody confirmed covers nothing.
 *
 * @param rows every row in the register
 * @returns the unsettled rows that actually seated a visible session
 */
export function coveringDispatches({ rows }: { rows: readonly DispatchRow[] }): readonly DispatchRow[] {
  return rows.filter((row) => isOpen({ row }) && row.seated.kind === "seated");
}

/**
 * How long a `registered` seat — a board row whose `cmux spawn` never reported — still counts as a LIVE
 * investigation. Inside it, a second seat on the signature would duplicate a spawn that may yet boot; past
 * it, the row stops holding the signature and the backoff governs, so a spawn that really died cannot make
 * its signature un-investigable forever (`./backoff.ts`'s promise). Set equal to `machine watch`'s sampling cap
 * (`MAX_WATCH_SECONDS`, `../../cli/commands/machine/watch.ts`) as a first measurement; a seating spawn can run
 * past it, and a killed spawn was re-run and booted inside 280s.
 *
 * The trade, stated: nothing ever promotes a `registered` row to `seated`. When the chair re-spawns it by
 * hand, or the killed watch's spawn booted after all, the signature is released after this window anyway and
 * a later watch may open a second seat on it, rate-limited only by the backoff. Promoting the row would need
 * a second notion of liveness (cmux titles), which the liveness read deliberately does not have.
 */
export const REGISTERED_LIVE_SECONDS = 900;

/**
 * The signatures an investigation is live on right now — what `machine watch` skips rather than seats.
 *
 * Read off the register rather than cmux titles, so liveness has one notion: an unsettled `seated` row, or an
 * unsettled `registered` row younger than {@link REGISTERED_LIVE_SECONDS}.
 *
 * @param rows every row in the register
 * @param nowMs the instant liveness is judged at, epoch milliseconds
 * @returns the live signatures
 */
export function liveDispatchSignatures({
  rows,
  nowMs,
}: {
  rows: readonly DispatchRow[];
  nowMs: number;
}): ReadonlySet<string> {
  return new Set(
    rows
      .filter((row) => {
        if (!isOpen({ row })) {
          return false;
        }
        if (row.seated.kind === "seated") {
          return true;
        }
        if (row.seated.kind === "registered") {
          return nowMs - Date.parse(row.seated.sinceIso) < REGISTERED_LIVE_SECONDS * 1000;
        }
        return false;
      })
      .map((row) => row.signature),
  );
}

/**
 * The rows carrying one signature, newest first — the population `./backoff.ts` counts.
 *
 * @param rows every row in the register
 * @param signature the dedupe key to select
 * @returns that signature's rows
 */
export function rowsForSignature({
  rows,
  signature,
}: {
  rows: readonly DispatchRow[];
  signature: string;
}): readonly DispatchRow[] {
  return rows.filter((row) => row.signature === signature);
}
