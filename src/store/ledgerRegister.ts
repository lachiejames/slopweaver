/**
 * One append-only ledger as store rows — `ledger_line` (`./schema/ledgerLine.ts`), one row per physical line — read in
 * `seq` order, imported ONCE from the JSONL file or files it used to be, and written only by appending.
 *
 * Each domain keeps its own port, its own line decoder and its own error union: this module is generic plumbing and
 * owns NO failure type. Every failure it reports is built by the factories the domain hands it
 * ({@link LedgerErrorFactories}).
 *
 * ## The one-time import, before every operation
 *
 * Every operation opens one connection and first makes sure the ledger's old files were imported
 * (`./registerImport.ts`'s protocol over the ledger's own `home_file_import` marker): with no marker the files the
 * domain lists are read as raw lines (`./ledgerImport.ts`), and the marker and every line commit in ONE transaction
 * that only the marker's winner inserts into. With a marker the files are never opened again — a line an old build
 * appends afterwards is lost, the documented upgrade boundary. Nothing deletes a ledger line, so a marker that
 * imported lines over a ledger now holding none is refused as a loss, never read as an empty ledger.
 *
 * ## At most once, by the database
 *
 * An append that names a `uniqueKey` already taken is the domain's `alreadyAppended`, carrying the seq of the line that
 * took it — the read-then-append race a file could not close, closed by the insert.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every failure to open, query or close is the domain's `storeUnavailable`, and none reads the old files.
 */
import { err, ok, type Result } from "#lib/result.js";

import { connectStore } from "./client.js";
import {
  type LedgerImportFile,
  type LedgerImportLine,
  type LedgerOffsetCursor,
  readLedgerImportLines,
} from "./ledgerImport.js";
import {
  type LedgerCompanionClaim,
  type LedgerRows,
  ledgerRowsOver,
  type StoredLedgerLine,
} from "./ledgerRegisterRows.js";
import { ensureImported, type ImportSource, overConnection, type StoreStepFailure } from "./registerImport.js";
import type { KeyedRegisterId } from "./schema/keyedRegister.js";
import type { LedgerId } from "./schema/ledgerLine.js";

export type { LedgerImportFile, LedgerImportLine, LedgerOffsetCursor } from "./ledgerImport.js";
export type { LedgerCompanionClaim, LedgerRows, StoredLedgerLine } from "./ledgerRegisterRows.js";

/** The failures this module reports, built by the domain so the error stays the domain's. */
export interface LedgerErrorFactories<Failure> {
  /** The store could not be selected, reached or queried; `doing` finishes "the store could not …". */
  readonly storeUnavailable: (request: { readonly doing: string; readonly reason: string }) => Failure;
  /** An append named a `uniqueKey` an earlier line took; `seq` is that line's. */
  readonly alreadyAppended: (request: { readonly uniqueKey: string; readonly seq: number }) => Failure;
  /** A legacy file, or the listing of them, would not read; `source` is relative to the home. */
  readonly importUnreadable: (request: { readonly source: string; readonly detail: string }) => Failure;
  /** A line no ledger can hold as ONE physical line: empty, or carrying a newline. */
  readonly lineInvalid: (request: { readonly detail: string }) => Failure;
}

/**
 * A keyed register whose legacy records are byte-offset cursors over this ledger's files, imported in the ledger's
 * own import transaction because an offset only becomes a `seq` once the lines it counted have one. The companion's
 * marker is claimed there too, so the keyed register never imports those files itself.
 */
export interface LedgerImportCompanion<Failure> {
  readonly register: KeyedRegisterId;
  /** The legacy cursors, consulted only when the LEDGER has no marker; read before the transaction opens. */
  readonly readCursors: (request: { readonly home: string }) => Result<ImportSource<LedgerOffsetCursor>, Failure>;
}

/** Every effect one ledger performs, injected so the orchestration is testable without a database. */
export interface LedgerSeams<Failure> {
  /** Open the store for one home, as this ledger's rows. */
  readonly connect: (request: { readonly home: string }) => Promise<Result<LedgerRows, Failure>>;
  /** Every legacy file of this ledger, with the stream each belongs to. Consulted only with no marker. */
  readonly importFiles: (request: { readonly home: string }) => Result<readonly LedgerImportFile[], Failure>;
  /** The companion keyed register this ledger's import fills, for the one ledger that has one. */
  readonly companion?: LedgerImportCompanion<Failure>;
  readonly errors: LedgerErrorFactories<Failure>;
}

/** One ledger's operations, as one value a domain port is written over. */
export interface LedgerOperations<Failure> {
  /** Append one line (UTF-8 encoded); with `uniqueKey`, at most once per key. */
  readonly append: (request: {
    readonly home: string;
    readonly stream: string;
    readonly line: string;
    readonly uniqueKey: string | undefined;
  }) => Promise<Result<{ readonly seq: number }, Failure>>;
  /** At most `limit` lines after `afterSeq`, oldest first; every stream when `stream` is undefined. */
  readonly readAfter: (request: {
    readonly home: string;
    readonly stream: string | undefined;
    readonly afterSeq: number;
    readonly limit: number;
  }) => Promise<Result<readonly StoredLedgerLine[], Failure>>;
  /** The newest `limit` lines, returned oldest first. */
  readonly readTail: (request: {
    readonly home: string;
    readonly stream: string | undefined;
    readonly limit: number;
  }) => Promise<Result<readonly StoredLedgerLine[], Failure>>;
  /** Stream names starting with `prefix`, in name (byte) order, newest name first when asked, with their last instant. */
  readonly streams: (request: {
    readonly home: string;
    readonly prefix: string;
    readonly newestFirst: boolean;
    readonly limit: number;
  }) => Promise<Result<readonly { readonly stream: string; readonly lastRecordedAt: Date }[], Failure>>;
  /** The ledger's highest seq, 0 when it holds no line. */
  readonly maxSeq: (request: { readonly home: string }) => Promise<Result<number, Failure>>;
}

/**
 * The import source the protocol consults: the ledger's lines, and the companion's cursors stashed beside them for
 * the claim that follows.
 *
 * @param seams the ledger's effects
 * @param home the home whose files are read
 * @param stash where the companion's cursors are left for the claim
 * @returns the ledger's lines, or the refusal
 */
function readImportSource<Failure>({
  seams,
  home,
  stash,
}: {
  seams: LedgerSeams<Failure>;
  home: string;
  stash: { companion: LedgerCompanionClaim | undefined };
}): Result<ImportSource<LedgerImportLine>, Failure> {
  const files = seams.importFiles({ home });
  if (files.isErr()) {
    return err(files.error);
  }
  const lines = readLedgerImportLines({ files: files.value });
  if (lines.isErr()) {
    return err(seams.errors.importUnreadable({ detail: lines.error.reason, source: lines.error.relativePath }));
  }
  if (seams.companion !== undefined) {
    const cursors = seams.companion.readCursors({ home });
    if (cursors.isErr()) {
      return err(cursors.error);
    }
    stash.companion = { register: seams.companion.register, source: cursors.value };
  }
  return ok(lines.value);
}

/**
 * Run one operation: open a connection, make sure the old files were imported, run the body, always close.
 *
 * @param seams the ledger's effects
 * @param home the home whose store is opened and whose files are imported
 * @param body the operation over the open rows, naming a failed step the domain's way
 * @returns the body's answer, or the refusal
 */
async function overImportedLedger<Failure, Answer>({
  seams,
  home,
  body,
}: {
  seams: LedgerSeams<Failure>;
  home: string;
  body: (request: {
    readonly rows: LedgerRows;
    readonly unavailable: (failure: StoreStepFailure) => Failure;
  }) => Promise<Result<Answer, Failure>>;
}): Promise<Result<Answer, Failure>> {
  const unavailable = (failure: StoreStepFailure): Failure =>
    seams.errors.storeUnavailable({ doing: failure.doing, reason: failure.reason });
  return overConnection({
    body: async (rows: LedgerRows) => {
      const stash: { companion: LedgerCompanionClaim | undefined } = { companion: undefined };
      const imported = await ensureImported({
        readSource: () => readImportSource({ home, seams, stash }),
        rows: { claim: ({ source }) => rows.claimImport({ companion: stash.companion, source }), marker: rows.marker },
        unavailable,
      });
      if (imported.isErr()) {
        return err(imported.error);
      }
      return body({ rows, unavailable });
    },
    connect: () => seams.connect({ home }),
    unavailable,
  });
}

/**
 * Why a line cannot be ONE physical line of a ledger, or undefined when it can.
 *
 * @param line the line a writer handed
 * @returns the reason, or undefined
 */
function lineProblem({ line }: { line: string }): string | undefined {
  if (line === "") {
    return "a ledger line is never empty";
  }
  if (line.includes("\n")) {
    return "a ledger line carries no newline: it is one physical line";
  }
  return undefined;
}

/**
 * Append one line, refusing a taken `uniqueKey` with the seq of the line that took it.
 *
 * @param seams the ledger's effects
 * @returns the append operation
 */
function appendOperation<Failure>({ seams }: { seams: LedgerSeams<Failure> }): LedgerOperations<Failure>["append"] {
  return ({ home, stream, line, uniqueKey }) => {
    const problem = lineProblem({ line });
    if (problem !== undefined) {
      return Promise.resolve(err(seams.errors.lineInvalid({ detail: problem })));
    }
    return overImportedLedger({
      body: async ({ rows, unavailable }) => {
        const appended = await rows.append({ line: Buffer.from(line, "utf8"), stream, uniqueKey });
        if (appended.isErr()) {
          return err(unavailable(appended.error));
        }
        if (appended.value !== undefined) {
          return ok(appended.value);
        }
        const taken = uniqueKey === undefined ? ok(undefined) : await rows.seqOfUniqueKey({ uniqueKey });
        if (taken.isErr()) {
          return err(unavailable(taken.error));
        }
        if (uniqueKey === undefined || taken.value === undefined) {
          return err(
            unavailable({ doing: "append the line", reason: "the insert was refused and no line holds its key" }),
          );
        }
        return err(seams.errors.alreadyAppended({ seq: taken.value, uniqueKey }));
      },
      home,
      seams,
    });
  };
}

/**
 * One ledger whose authority is its store rows, over whichever seams it is handed.
 *
 * @param seams the effects — production's come from {@link productionLedgerSeams}
 * @returns the ledger's append and reads
 */
export function ledgerRegister<Failure>({ seams }: { seams: LedgerSeams<Failure> }): LedgerOperations<Failure> {
  const step = <Answer>({
    home,
    run,
  }: {
    home: string;
    run: (rows: LedgerRows) => Promise<Result<Answer, StoreStepFailure>>;
  }): Promise<Result<Answer, Failure>> =>
    overImportedLedger({
      body: async ({ rows, unavailable }) => (await run(rows)).mapErr(unavailable),
      home,
      seams,
    });
  return {
    append: appendOperation({ seams }),
    maxSeq: ({ home }) => step({ home, run: (rows) => rows.maxSeq() }),
    readAfter: ({ home, stream, afterSeq, limit }) =>
      step({ home, run: (rows) => rows.readAfter({ afterSeq, limit, stream }) }),
    readTail: ({ home, stream, limit }) => step({ home, run: (rows) => rows.readTail({ limit, stream }) }),
    streams: ({ home, prefix, newestFirst, limit }) =>
      step({ home, run: (rows) => rows.streams({ limit, newestFirst, prefix }) }),
  };
}

/**
 * The production seams for one ledger: the real store a home selects, and the domain's own listing of its old files.
 *
 * @param ledger which ledger's rows
 * @param importFiles the domain's listing of its old files, kept in a `*HomeImport.ts` module
 * @param errors the domain's failure factories
 * @param companion the keyed register of byte-offset cursors this ledger's import fills, when it has one
 * @returns the seams {@link ledgerRegister} runs over
 */
export function productionLedgerSeams<Failure>({
  companion,
  errors,
  importFiles,
  ledger,
}: {
  companion?: LedgerImportCompanion<Failure>;
  errors: LedgerErrorFactories<Failure>;
  importFiles: LedgerSeams<Failure>["importFiles"];
  ledger: LedgerId;
}): LedgerSeams<Failure> {
  return {
    connect: async ({ home }) => {
      const client = await connectStore({ home });
      if (client.isErr()) {
        return err(errors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
      }
      return ok(ledgerRowsOver({ client: client.value, ledger }));
    },
    errors,
    importFiles,
    ...(companion === undefined ? {} : { companion }),
  };
}

/**
 * Every line of a ledger (or one stream), page by page in seq order — the shape a whole-log fold reads, never one
 * string of the whole ledger.
 *
 * @param ledger the ledger's operations
 * @param home the home whose store is read
 * @param stream one stream, or undefined for every stream
 * @param pageSize lines per page; a page shorter than it is the last
 * @param visit called with each page in order
 * @returns nothing once every page was visited, or the first refusal
 */
export async function forEachLedgerPage<Failure>({
  ledger,
  home,
  stream,
  pageSize,
  visit,
}: {
  ledger: LedgerOperations<Failure>;
  home: string;
  stream: string | undefined;
  pageSize: number;
  visit: (page: readonly StoredLedgerLine[]) => void;
}): Promise<Result<void, Failure>> {
  let afterSeq = 0;
  for (;;) {
    const page = await ledger.readAfter({ afterSeq, home, limit: pageSize, stream });
    if (page.isErr()) {
      return err(page.error);
    }
    if (page.value.length > 0) {
      visit(page.value);
    }
    const last = page.value.at(-1);
    if (last === undefined || page.value.length < pageSize) {
      return ok(undefined);
    }
    afterSeq = last.seq;
  }
}

/** Strict UTF-8, so a torn multibyte line reads as unreadable rather than as repaired text. */
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * One stored line as text: the decode every ledger reader applies before its own parser. A line that is not UTF-8 —
 * a torn multibyte tail — has no text, and a reader counts it exactly as it counts a line that will not parse.
 *
 * @param line the line's bytes
 * @returns the text, or undefined when the bytes are not UTF-8
 */
export function ledgerLineText({ line }: { line: Buffer }): string | undefined {
  try {
    return STRICT_UTF8.decode(line);
  } catch {
    return undefined;
  }
}
