/**
 * The receipt the apply's guard phase leaves: which exact statements it last ran to completion on this store.
 *
 * The guard phase (`../migrate.ts` `postMigrationStatements`) installs triggers, functions, enum labels and grants
 * that no migration file carries, so a landing that changes only those statements leaves the migration journal
 * reading `current`. One landing did exactly that: it added the Queue's 21 notify triggers to the guard phase, the journal
 * stayed current, no verb re-ran the guards, and the console's store listener sat down for five days until a
 * hand-run `slopweaver store push`. This row is how a store says which guard phase it has, so a verb can tell that
 * one is owed (`../guardPhase.ts`).
 *
 * One row, keyed by the phase. The apply writes it after the last guard statement succeeds, under the apply's advisory
 * lock, and removes it only when a guard statement fails, so a failed apply leaves no receipt rather than an old one
 * that would read current. It is never removed BEFORE the guards run: a verb reading in that window would find no
 * receipt on a store whose guards are all in place. An apply killed mid-phase keeps the receipt it had, the residue
 * `docs/store/lifecycle-and-schema.md` names.
 *
 * The bot is denied the table: nothing Slack-facing reads it.
 */
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/** The one phase a receipt is kept for. */
export const GUARD_PHASE_RECEIPT_ID = "post-migration";

/** The guard phase's receipt. */
export const storeGuardPhaseTable = pgTable(
  "store_guard_phase",
  {
    /** The phase, always {@link GUARD_PHASE_RECEIPT_ID}. */
    phase: text("phase").primaryKey(),
    /** The `sha256:` fingerprint of the statements the phase ran (`../guardPhase.ts` `guardPhaseFingerprint`). */
    fingerprint: text("fingerprint").notNull(),
    appliedAt: timestamp("applied_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  () => [
    check("store_guard_phase_phase_known", sql`phase = 'post-migration'`),
    check("store_guard_phase_fingerprint_shape", sql`fingerprint ~ '^sha256:[0-9a-f]{64}$'`),
    ...storeTablePolicies({ botRead: sql`false`, table: "store_guard_phase" }),
  ],
);

/** A receipt row as the database returns it. */
export type StoreGuardPhaseRow = typeof storeGuardPhaseTable.$inferSelect;
