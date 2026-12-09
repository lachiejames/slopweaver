/**
 * The hand-step register — every step posted for the owner's own hands and every settling of one — as two
 * insert-only tables.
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
 * The bot is denied both tables: a row quotes a credential prompt, an address and a literal the owner pastes.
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
    legacyLineNumber: integer("legacy_line_number"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("hand_step_event_line_nonempty", sql`octet_length(line) > 0`),
    check("hand_step_event_legacy_line_positive", sql`legacy_line_number is null or legacy_line_number > 0`),
    uniqueIndex("hand_step_event_legacy_line_unique").on(table.legacyLineNumber),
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
    legacyOrdinal: integer("legacy_ordinal"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("hand_step_line_retirement_legacy_ordinal_positive", sql`legacy_ordinal is null or legacy_ordinal > 0`),
    uniqueIndex("hand_step_line_retirement_legacy_ordinal_unique").on(table.legacyOrdinal),
    ...storeTablePolicies({ botRead: sql`false`, table: "hand_step_line_retirement" }),
  ],
);

/** A register line as the database returns it. */
export type HandStepEventRow = typeof handStepEventTable.$inferSelect;
