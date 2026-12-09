/**
 * The production edges of the hand-step register — the `hand_step_*` statements, the connection, and the factory a
 * composition root calls. `./registerPort.ts` owns every decision; this module only speaks SQL.
 *
 * ## One writer at a time, by a lock taken before anything is read
 *
 * A write runs at `read committed` and its FIRST statement takes a transaction-scoped advisory lock, so two writers
 * queue rather than both deciding against the same register, and the read that follows sees everything the previous
 * holder committed — `src/profile/standingAskRows.ts`'s shape, for its reason: `repeatable read` would fix the
 * snapshot at the lock wait itself, so a writer would decide against the register as it stood before the holder it
 * waited on. Reads take one `repeatable read`, `read only` snapshot.
 *
 * Every connection comes from `connectStore`, and every failure becomes `REGISTER_STORE_UNAVAILABLE`, never an empty
 * answer. Only a composition root calls {@link handRegisterPort}: `SLOPWEAVER_STORE_URL` overrides the home's own
 * selection, so a test that forgot to inject a port could otherwise reach a real store.
 */
import { asc, count, isNotNull, sql } from "drizzle-orm";

import { err, ok, type Result } from "#lib/result.js";

import { connectStore, type StoreClient, type StoreReader, type StoreWriter } from "../store/client.js";
import { storeStep } from "../store/registerImport.js";
import { importOnceRegisterOver, markedSourceOf } from "../store/registerImportRows.js";
import { handStepEventTable, handStepLineRetirementTable } from "../store/schema/handSteps.js";
import type { HomeFileImportRegister } from "../store/schema/homeFileImport.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import { type HandImportRecord, readLegacyHandRegister } from "./registerLegacy.js";
import {
  type HandRegisterPort,
  type HandRegisterRows,
  type HandRegisterSeams,
  storeHandRegisterPort,
} from "./registerPort.js";
import { numberedHandLines, type StoredHandRegister } from "./storedRegister.js";

/** The `home_file_import` marker this register's one-time import writes. */
const HAND_STEPS_REGISTER: HomeFileImportRegister = "hand-steps";

/**
 * The advisory-lock key every hand-step write takes: one fixed bigint, so it names this register and nothing else
 * in the database. Its digits are the first eight bytes of `sha256("slopweaver:hand-steps")` read as a signed
 * integer, reproduced by
 * `node -e 'console.log(require("crypto").createHash("sha256").update("slopweaver:hand-steps").digest().readBigInt64BE())'`.
 */
export const HAND_STEPS_WRITE_LOCK = -514_709_953_100_987_187n;

/**
 * Rows per import statement. Postgres binds at most 65,535 parameters in one statement and an imported row binds two,
 * so a register past 32,767 lines inserted whole would fail its import; this leaves wide headroom.
 */
const IMPORT_CHUNK_ROWS = 5_000;

/** The read path's transaction: one snapshot, nothing written through it. */
const HAND_STEPS_READ_SNAPSHOT = { accessMode: "read only", isolationLevel: "repeatable read" } as const;

/**
 * The whole register through one reader, in order.
 *
 * @param reader a connection or a transaction
 * @returns every line, numbered, and every retirement
 */
async function readRegisterOver({ reader }: { reader: StoreReader }): Promise<StoredHandRegister> {
  const lines = await reader.db
    .select({ legacyLineNumber: handStepEventTable.legacyLineNumber, line: handStepEventTable.line })
    .from(handStepEventTable)
    .orderBy(asc(handStepEventTable.seq));
  const retirements = await reader.db
    .select({ body: handStepLineRetirementTable.body })
    .from(handStepLineRetirementTable)
    .orderBy(asc(handStepLineRetirementTable.seq));
  return { lines: numberedHandLines({ rows: lines }), retirements: retirements.map((row) => row.body) };
}

/**
 * Every row the import itself wrote, across both tables — the count a counted marker is checked against. A line the
 * store was handed later never counts, so one cannot stand in for an imported line that was lost.
 *
 * @param tx the reading transaction
 * @returns how many imported rows the tables hold
 */
async function countImportedRows({ tx }: { tx: StoreReader }): Promise<number> {
  const [lines] = await tx.db
    .select({ n: count() })
    .from(handStepEventTable)
    .where(isNotNull(handStepEventTable.legacyLineNumber));
  const [retirements] = await tx.db
    .select({ n: count() })
    .from(handStepLineRetirementTable)
    .where(isNotNull(handStepLineRetirementTable.legacyOrdinal));
  return (lines === undefined ? 0 : lines.n) + (retirements === undefined ? 0 : retirements.n);
}

/**
 * Insert the old files' records, inside the import's own transaction, in file order so `seq` keeps that order.
 *
 * @param tx the transaction that won the marker
 * @param records the import records
 */
async function insertImported({
  tx,
  records,
}: {
  tx: StoreWriter;
  records: readonly HandImportRecord[];
}): Promise<void> {
  const lines = records.flatMap((record) =>
    record.kind === "line" ? [{ legacyLineNumber: record.lineNumber, line: record.line }] : [],
  );
  const retirements = records.flatMap((record) =>
    record.kind === "retirement" ? [{ body: record.body, legacyOrdinal: record.ordinal }] : [],
  );
  // In chunks, in order: one statement binds at most 65,535 parameters, and each row binds two.
  for (let at = 0; at < lines.length; at += IMPORT_CHUNK_ROWS) {
    await tx
      .insert(handStepEventTable)
      .values(lines.slice(at, at + IMPORT_CHUNK_ROWS))
      .onConflictDoNothing();
  }
  for (let at = 0; at < retirements.length; at += IMPORT_CHUNK_ROWS) {
    await tx
      .insert(handStepLineRetirementTable)
      .values(retirements.slice(at, at + IMPORT_CHUNK_ROWS))
      .onConflictDoNothing();
  }
}

/**
 * The message of whatever a transaction threw.
 *
 * @param cause what was thrown
 * @returns its message, or a fixed sentence for a non-Error throw
 */
function thrownReason({ cause }: { cause: unknown }): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  return "unknown failure";
}

/**
 * The row operations over one open client.
 *
 * @param client the open store connection
 * @returns the operations, and the close the caller owns
 */
export function handRegisterRowsOver({ client }: { client: StoreClient }): HandRegisterRows {
  return {
    ...importOnceRegisterOver<HandImportRecord>({
      client,
      insertRecords: insertImported,
      probeImportedRows: countImportedRows,
      register: HAND_STEPS_REGISTER,
    }),
    close: () => client.close(),
    markedSource: () =>
      storeStep({
        doing: "read what the hand-step import recorded of its files",
        statement: () => markedSourceOf({ reader: client, register: HAND_STEPS_REGISTER }),
      }),
    readAll: () =>
      storeStep({
        doing: "read the hand-step register",
        statement: () =>
          client.db.transaction(async (tx) => readRegisterOver({ reader: { db: tx } }), HAND_STEPS_READ_SNAPSHOT),
      }),
    write: async ({ decide }) => {
      try {
        return ok(
          await client.db.transaction(async (tx) => {
            // Spelled as a literal: a constant of this module, never input, and a bigint the driver need not bind.
            await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(HAND_STEPS_WRITE_LOCK.toString())})`);
            const decided = decide(await readRegisterOver({ reader: { db: tx } }));
            if (decided.isErr()) {
              return err(decided.error);
            }
            const { answer, lines, retirements } = decided.value;
            if (lines.length > 0) {
              await tx.insert(handStepEventTable).values(lines.map((line) => ({ line: Buffer.from(line, "utf8") })));
            }
            if (retirements.length > 0) {
              await tx.insert(handStepLineRetirementTable).values(retirements.map((body) => ({ body })));
            }
            return ok(answer);
          }),
        );
      } catch (cause) {
        return err({ doing: "record a hand-step write", reason: thrownReason({ cause }) });
      }
    },
  };
}

/**
 * Open the store a home selects, as the register's row operations.
 *
 * @param home the Slopweaver home whose store selection is read
 * @returns the row operations, or the store's own refusal
 */
async function connectHandRegisterRows({ home }: { home: string }): Promise<Result<HandRegisterRows, HandStepError>> {
  const client = await connectStore({ home });
  if (client.isErr()) {
    return err(HandStepErrors.registerStoreUnavailable({ doing: "be opened", reason: client.error.message }));
  }
  return ok(handRegisterRowsOver({ client: client.value }));
}

/**
 * The production seams: the real store and the real old files.
 *
 * @returns the seams {@link handRegisterPort} runs over
 */
export function productionHandRegisterSeams(): HandRegisterSeams {
  return { connect: connectHandRegisterRows, readLegacy: readLegacyHandRegister };
}

/**
 * The port this install's hand-step register is reached through: the store. Composition roots only.
 *
 * @returns the port every production reader and writer uses
 */
export function handRegisterPort(): HandRegisterPort {
  return storeHandRegisterPort({ seams: productionHandRegisterSeams() });
}
