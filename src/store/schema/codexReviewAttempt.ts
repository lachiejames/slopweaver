/**
 * The two attempts a ledger-contracted Codex review may take over one diff and one property, claimed in the
 * store. The decision is `src/codex/reviewAttempts.ts`'s; `src/codex/reviewAttemptStorePort.ts` is its shell.
 *
 * ## Why the store, and not the runtime directory
 *
 * A claim bounds how many reviews a diff may buy, so it is contract state. A reboot empties the runtime
 * directory, and a bound that a reboot resets admits a third attempt. So the claims live here, beside the
 * `codex_pass` rows whose verdicts they settle on.
 *
 * ## One row per claim, never replaced in place
 *
 * A slot's state is its highest-`generation` row, and a claim is an insert of the next generation that does
 * nothing on a conflict. That is the whole race argument, carried over from the file register it replaces: two
 * claimers that read the same state compute the same next generation, so exactly one insert lands and the other
 * reads as running, whether the state they read was empty or an abandoned claim. Replacing an abandoned claim in
 * place could not say that. Settling updates the holding claim's own row; releasing deletes it, so the slot reads
 * as the claim before it.
 *
 * `claim` is the claim document whole, decoded field by field by the port, so a row the port did not write is
 * refused rather than admitted. The bot is denied the table: a property id names private code.
 */
import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/** One claim on one slot of one diff and property. */
export const codexReviewAttemptTable = pgTable(
  "codex_review_attempt",
  {
    diffSha256: text("diff_sha256").notNull(),
    propertyId: text("property_id").notNull(),
    /** `initial` or `incomplete-retry`, the two slots `src/codex/reviewAttempts.ts` admits. */
    slot: text("slot").notNull(),
    /** The claim's place in its slot's sequence; the highest is the slot's state. */
    generation: integer("generation").notNull(),
    /** The claim document, with its settlement once one is recorded. */
    claim: jsonb("claim").$type<Readonly<Record<string, unknown>>>().notNull(),
    insertedAt: timestamp("inserted_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.diffSha256, table.propertyId, table.slot, table.generation],
      name: "codex_review_attempt_pkey",
    }),
    check("codex_review_attempt_slot_shape", sql`slot in ('initial', 'incomplete-retry')`),
    check("codex_review_attempt_generation_non_negative", sql`generation >= 0`),
    ...storeTablePolicies({ botRead: sql`false`, table: "codex_review_attempt" }),
  ],
);
