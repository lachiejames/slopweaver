/**
 * Every browser break-glass grant this install recorded — `slopweaver browser break-glass`, and the page waiver
 * `browser aim|act|scroll` read before they touch a page the register holds read-only.
 *
 * The table IS the record (`src/browser/breakGlassPort.ts` is its only reader and writer); the old
 * `ledgers/browser-break-glass.jsonl` is imported once through `./homeFileImport.ts` and never read again. Nothing
 * updates or deletes a row: a grant expires by its own instant, the way the journal's line did.
 *
 * ## Order is the journal's, kept by `seq`
 *
 * A waiver is the NEWEST live grant for its page, so the order rows were written in is observable, and neither the
 * claimed `issued_at_iso` nor the insert instant reproduces it under a hand-edited legacy line or a clock tie. The
 * import inserts in physical line order and every live record after it takes the next `seq`.
 *
 * ## An unreadable legacy line is a placeholder, never its text
 *
 * The rule `./fleet.ts` set: a line of the old file that would not decode is kept as a row carrying only its line
 * number, every grant column null, so the import's count and order stay whole. Its text is NOT kept — a reason is
 * free text somebody typed, and a line that will not decode cannot be shown free of a secret. A live record is
 * always a whole grant, so the CHECK admits the placeholder shape only on an imported row.
 *
 * The instants stay text: they are compared exactly as the grant carried them, and a reason and a session id are
 * private operator text, so the bot is denied the table.
 */
import { sql } from "drizzle-orm";
import { bigint, bigserial, check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/** One grant, or one placeholder for a legacy line that would not decode. */
export const browserBreakGlassGrantTable = pgTable(
  "browser_break_glass_grant",
  {
    /** Insert order — the journal's line order, then every live record. Every read orders by it. */
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    /** The session the grant was issued to; null only on a placeholder. */
    sessionId: text("session_id"),
    /** Why the door could not be used instead, as whoever took the grant wrote it; null only on a placeholder. */
    reason: text("reason"),
    issuedAtIso: text("issued_at_iso"),
    expiresAtIso: text("expires_at_iso"),
    /** The ONE page the grant waives a read-only rule on; null on a session-wide grant and on a placeholder. */
    page: text("page"),
    /**
     * The 1-based line of the legacy journal this row was imported from; null on a live record. A `bigint` because a
     * reader counts lines without a ceiling, and an integer would refuse a whole import past line 2,147,483,647.
     */
    importLine: bigint("import_line", { mode: "number" }),
    insertedAt: timestamp("inserted_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // `seq` is read as a JavaScript number, so a value one cannot hold exactly would misorder the journal.
    check("browser_break_glass_grant_seq_is_safe", sql`seq between 1 and 9007199254740991`),
    // Read back as a JavaScript number, so held to the range one holds exactly, as `seq` is.
    check(
      "browser_break_glass_grant_import_line_positive",
      sql`import_line is null or import_line between 1 and 9007199254740991`,
    ),
    check(
      "browser_break_glass_grant_row_shape",
      sql`(session_id is not null and reason is not null and issued_at_iso is not null and expires_at_iso is not null)
        or (session_id is null and reason is null and issued_at_iso is null and expires_at_iso is null
            and page is null and import_line is not null)`,
    ),
    // Every read is one session's grants in journal order.
    index("idx_browser_break_glass_grant_session").on(table.sessionId, table.seq),
    ...storeTablePolicies({ botRead: sql`false`, table: "browser_break_glass_grant" }),
  ],
);

/** A grant row as the database returns it. */
export type BrowserBreakGlassGrantRow = typeof browserBreakGlassGrantTable.$inferSelect;
