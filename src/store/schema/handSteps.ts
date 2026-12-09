/**
 * The hand-step register — every step posted for the owner's own hands and every settling of one — as two
 * insert-only tables, beside a third holding the pictures its postings name.
 *
 * `src/hand/registerPort.ts` owns every decision; these tables are only where the register LIVES. The old
 * `hand-steps/steps.jsonl` and its `unreadable-retirements.jsonl` sidecar are imported once, witnessed
 * (`./homeFileImport.ts` § A witnessed register), and never read as the register again.
 *
 * ## One row per physical line, kept as bytes
 *
 * {@link handStepEventTable} holds one row per nonblank line the register would have held, in `seq` order, the
 * line's exact bytes in `line`. A line, not a decoded row: a re-cut is ONE line that reads back as a posting
 * carrying its settling, and keeping the line keeps that atomicity and the reader's own rules
 * (`src/hand/row.ts`) the single definition of a row. Bytes, not text: the file register reported a line that
 * was not UTF-8 as unreadable rather than repairing it into words nobody wrote, and an imported line of that
 * kind is kept so it is still reported. An imported line carries the line number it had in the file, so a
 * retirement written against that number still names it.
 *
 * ## Retirements are lines too
 *
 * {@link handStepLineRetirementTable} holds the sidecar's lines verbatim, in order. A retirement holds only while
 * it still matches both lines it names (`src/hand/lineRetirement.ts`), so an ineffective one is kept exactly as
 * the sidecar kept it and stays ineffective.
 *
 * ## A step's picture is a row too
 *
 * {@link handStepShotTable} holds each picture a posting names, by its bytes' SHA-256. The old
 * `hand-steps/shots/` blobs a register line names are imported once (`src/hand/shotHomeImport.ts`, the
 * `hand-step-shots` marker) and never read again.
 *
 * The bot is denied all three tables: a row quotes a credential prompt, an address and a literal the owner pastes,
 * and a picture of a provider page can carry an account name or a key's prefix.
 */
import { sql } from "drizzle-orm";
import { bigint, check, customType, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/** Postgres `bytea`, which Drizzle has no builder for. postgres.js returns it as a `Buffer`. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** One line of the register: a posting, a settling, or a re-cut carrying both. */
export const handStepEventTable = pgTable(
  "hand_step_event",
  {
    /** The register's order. Gaps from a rolled-back insert are harmless: order is the contract, not contiguity. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    /** The line's exact bytes, without its newline. */
    line: bytea("line").notNull(),
    /** The line's number in the imported `steps.jsonl`; null on a line the store itself was handed. */
    importLineNumber: integer("import_line_number"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("hand_step_event_line_nonempty", sql`octet_length(line) > 0`),
    check("hand_step_event_import_line_positive", sql`import_line_number is null or import_line_number > 0`),
    uniqueIndex("hand_step_event_import_line_unique").on(table.importLineNumber),
    ...storeTablePolicies({ botRead: sql`false`, table: "hand_step_event" }),
  ],
);

/** One line of the old retirement sidecar, or one retirement `hand line-retire` recorded since. */
export const handStepLineRetirementTable = pgTable(
  "hand_step_line_retirement",
  {
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    /** The retirement's JSON line, verbatim. */
    body: text("body").notNull(),
    /** The line's position in the imported sidecar; null on a retirement the store itself was handed. */
    importOrdinal: integer("import_ordinal"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("hand_step_line_retirement_import_ordinal_positive", sql`import_ordinal is null or import_ordinal > 0`),
    uniqueIndex("hand_step_line_retirement_import_ordinal_unique").on(table.importOrdinal),
    ...storeTablePolicies({ botRead: sql`false`, table: "hand_step_line_retirement" }),
  ],
);

/** The largest picture a step carries, in bytes — `src/hand/shotStore.ts`'s cap, held by the CHECK too. */
const HAND_STEP_SHOT_BYTES_CAP = 16 * 1024 * 1024;

/**
 * A step's picture, by the SHA-256 of its exact bytes — what a posting's `shot.sha256` names and the console's
 * `/api/hand-shot/<sha256>` serves.
 *
 * Bytes in the row, not an object store beside it: the posting and its picture commit in ONE transaction
 * (`src/hand/registerStore.ts`), so a row never names a picture that is not there and a refused posting leaves
 * none behind. Identical bytes are one row backing every step that shows them. The digest is checked by the
 * application before the insert and again before serving, so Postgres needs no digest extension for it.
 */
export const handStepShotTable = pgTable(
  "hand_step_shot",
  {
    /** The lowercase-hex SHA-256 of {@link handStepShotTable.body}. */
    sha256: text("sha256").primaryKey(),
    /** The PNG's exact bytes. */
    body: bytea("body").notNull(),
    byteLength: integer("byte_length").notNull(),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  () => [
    check("hand_step_shot_sha256_shape", sql`sha256 ~ '^[0-9a-f]{64}$'`),
    check("hand_step_shot_byte_length_matches", sql`byte_length = octet_length(body)`),
    check("hand_step_shot_byte_length_range", sql.raw(`byte_length between 1 and ${String(HAND_STEP_SHOT_BYTES_CAP)}`)),
    ...storeTablePolicies({ botRead: sql`false`, table: "hand_step_shot" }),
  ],
);
