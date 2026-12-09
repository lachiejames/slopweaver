/**
 * The Claude drawdown journal: every plan-limit reading `claude watch` has taken and every investigation it opened
 * off one, as an append-only table. The detector's baseline IS this history (`../../claude/drawdownAnomaly.ts`), and
 * the forecast, the capacity readers and the `host-week-runs-out` monitor read it whole.
 *
 * It replaces `$SLOPWEAVER_HOME/claude-accounts/drawdown.jsonl`, imported ONCE through `home_file_import`
 * (`../registerImport.ts`); after that the table is the authority and the file is never read again
 * (`../../claude/drawdownJournalStoreRows.ts`).
 *
 * ## Order is the identity column, never time
 *
 * Two readings in one tick share an instant, and an investigation's own instant is a string its writer spelled. The
 * order every reader replays is `ordinal`: the retired file's physical line order on import, append order after.
 *
 * ## A malformed line is kept, never dropped
 *
 * The journal counted a line it could not parse rather than dropping it, because a lost sample is a wrong baseline.
 * The import keeps that line as an `unreadable` row holding its exact text, so the count survives the move.
 *
 * ## One investigation per incident, settled by the database
 *
 * The unique partial index on a LIVE attempt's `incident_id` is the claim: two watches deciding to investigate the
 * same episode in the same instant both try to insert the attempt, and exactly one row goes in. It covers `written:`
 * rows only, never imported ones: the retired file may hold two attempts for one incident (its admission was a read
 * then an append), and the import keeps every line — an index over imported rows would drop the second and leave the
 * import marker counting a row the table never got. An imported attempt still suppresses a new one, through the
 * history check the tick makes before it claims (`../../claude/drawdownJournal.ts`'s `admitDrawdownInvestigation`).
 */
import { sql } from "drizzle-orm";
import { bigint, check, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/** Every kind a row may be: the journal's four event kinds and the import's kept malformed line. */
const CLAUDE_DRAWDOWN_ROW_KINDS = [
  "sample",
  "investigation-attempted",
  "investigation-opened",
  "investigation-failed",
  "unreadable",
] as const;

/** One row's kind. */
type ClaudeDrawdownRowKind = (typeof CLAUDE_DRAWDOWN_ROW_KINDS)[number];

/** One journal event, or one malformed line the import kept. */
export const claudeDrawdownEventTable = pgTable(
  "claude_drawdown_event",
  {
    /** `import:<line>:<sha256>` for an imported line, `written:<uuid>` for a live append: the idempotency key. */
    importKey: text("import_key").primaryKey(),
    /** The replay order: the file's physical order on import, append order after. */
    ordinal: bigint("ordinal", { mode: "number" }).generatedAlwaysAsIdentity().notNull().unique(),
    kind: text("kind").$type<ClaudeDrawdownRowKind>().notNull(),
    /** The event, decoded by the journal's own rules on every read; null only on an unreadable row. */
    event: jsonb("event").$type<unknown>(),
    /** The exact text of a malformed imported line; null on every other row. */
    rawLine: text("raw_line"),
    /** The event's own instant as its writer spelled it: a sample's observation, an investigation's record. */
    occurredAt: text("occurred_at"),
    planAlias: text("plan_alias"),
    /** `plan_window`, never `window`: that is a reserved word in Postgres. */
    window: text("plan_window"),
    incidentId: text("incident_id"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "claude_drawdown_event_kind",
      sql.raw(`kind in (${CLAUDE_DRAWDOWN_ROW_KINDS.map((kind) => `'${kind}'`).join(", ")})`),
    ),
    check("claude_drawdown_event_key_present", sql`import_key <> ''`),
    check(
      "claude_drawdown_event_unreadable_shape",
      sql`(kind = 'unreadable') = (event is null and raw_line is not null)`,
    ),
    check("claude_drawdown_event_kind_matches", sql`kind = 'unreadable' or kind = event->>'kind'`),
    check(
      "claude_drawdown_event_sample_shape",
      sql`kind <> 'sample' or (occurred_at is not null and plan_alias is not null and plan_window in ('five-hour', 'seven-day', 'fable-seven-day') and incident_id is null)`,
    ),
    check(
      "claude_drawdown_event_investigation_shape",
      sql`kind not like 'investigation-%' or (occurred_at is not null and incident_id is not null and plan_alias is null and plan_window is null)`,
    ),
    uniqueIndex("uq_claude_drawdown_event_attempt")
      .on(table.incidentId)
      .where(sql`kind = 'investigation-attempted' and import_key like 'written:%'`),
    ...storeTablePolicies({ botRead: sql`false`, table: "claude_drawdown_event" }),
  ],
);

/** A journal row as the database returns it. */
export type ClaudeDrawdownEventRow = typeof claudeDrawdownEventTable.$inferSelect;
