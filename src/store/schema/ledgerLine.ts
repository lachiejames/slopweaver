/**
 * The append-only ledgers an install keeps — one row per physical line, its exact bytes, in `seq` order — in one
 * table.
 *
 * Each ledger here was a JSONL file (or a directory of them) under `$SLOPWEAVER_HOME/live`: the Slack ask lifecycle,
 * the supervisor event stream, every sync run. Each line becomes a row under the ledger's literal id from
 * {@link LEDGER_IDS}. `src/store/ledgerRegister.ts` is the only reader and writer.
 *
 * ## Lines, not decoded rows
 *
 * A ledger's readers fold its lines in file order, tolerate or refuse a torn line each by its own rule, and decode
 * with parsers that already exist. Keeping the LINE keeps all of that unchanged: `seq` replaces file order, a torn
 * tail imports as the one unreadable row it is, and every reader decodes exactly what it decoded before. Bytes, not
 * text (`./handSteps.ts`'s precedent): a line cut inside a multibyte character is not UTF-8, and it is kept as the
 * bytes it was so it still reads as unreadable rather than as repaired words nobody wrote.
 *
 * ## Streams
 *
 * A ledger that was a directory of files keeps each file as a `stream` within it — a Slack ask's progress log, one
 * sync run — so a reader of one ask or one run reads one stream in order. A single-file ledger writes `''`.
 *
 * ## At most once, by the database
 *
 * A writer that must append at most once per key (an ask's `captured` line, a supersession intent) sets
 * `unique_key`, and the partial unique index refuses the second append: a read-then-append race no file lock closed
 * is closed by the insert itself.
 *
 * The bot reads none of these: every ledger is fleet machinery, and some quote an owner's words verbatim.
 */
import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { bytea } from "./bytea.js";
import { storeTablePolicies } from "./rls.js";

/**
 * Every ledger this table holds, spelled once so a reader, the CHECK and the import marker agree. Each id is also the
 * name of its own `home_file_import` marker (`./homeFileImport.ts`).
 *
 * - `supervisor-events` — the supervisor event stream every `events tail` reads.
 * - `sync-runs` — every sync run's events, one stream per run.
 * - `console-sync-failures` — each sync the console started that failed.
 * - `machine-dispatches` — each `machine watch` dispatch and its settlement.
 * - `github-hold-ledger` — each merge hold placed, released or gone stale.
 * - `listener-arms`, `listener-captures` — the standing listener's arm events, and each tag it captured.
 * - `slack-asks`, `slack-supersessions`, `slack-placements`, `slack-witness-outcomes`, `slack-ignored-asks`,
 *   `slack-ignored-conversations` — the Slack ask lifecycle and the journals beside it.
 * - `slack-checkpoint-log`, `slack-progress`, `slack-turn-journal` — one stream per ask: its checkpoints, its progress,
 *   its answer edits.
 * - `recipe-repairs`, `recipe-failure-explanations`, `recipe-switches` — the automation journals.
 */
export const LEDGER_IDS = [
  "supervisor-events",
  "sync-runs",
  "console-sync-failures",
  "machine-dispatches",
  "github-hold-ledger",
  "listener-arms",
  "listener-captures",
  "slack-asks",
  "slack-supersessions",
  "slack-placements",
  "slack-witness-outcomes",
  "slack-ignored-asks",
  "slack-ignored-conversations",
  "slack-checkpoint-log",
  "slack-progress",
  "slack-turn-journal",
  "recipe-repairs",
  "recipe-failure-explanations",
  "recipe-switches",
] as const;

/** One ledger's id. */
export type LedgerId = (typeof LEDGER_IDS)[number];

/** One physical line of one ledger. */
export const ledgerLineTable = pgTable(
  "ledger_line",
  {
    /** The order every reader folds in. Gaps from a rolled-back insert are harmless: order is the contract. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    ledger: text("ledger").notNull(),
    /** Sub-stream within a ledger: an ask key, a sync run; `''` for a single-stream ledger. */
    stream: text("stream").default("").notNull(),
    /** The line's exact bytes, without its newline. */
    line: bytea("line").notNull(),
    /** Set by a writer that must append at most once per key; null otherwise. */
    uniqueKey: text("unique_key"),
    /** The legacy file the line came from, relative to the home; null on a line the store itself was handed. */
    importSource: text("import_source"),
    /** The line's number in that file, counting blank lines; null on a line the store itself was handed. */
    importLineNumber: integer("import_line_number"),
    recordedAt: timestamp("recorded_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ledger_line_known_ledger", sql.raw(`ledger in (${LEDGER_IDS.map((id) => `'${id}'`).join(", ")})`)),
    check("ledger_line_line_nonempty", sql`octet_length(line) > 0`),
    check("ledger_line_import_pair", sql`(import_source is null) = (import_line_number is null)`),
    check("ledger_line_import_line_positive", sql`import_line_number is null or import_line_number > 0`),
    index("ledger_line_stream").on(table.ledger, table.stream, table.seq),
    uniqueIndex("ledger_line_unique_key")
      .on(table.ledger, table.uniqueKey)
      .where(sql`unique_key is not null`),
    uniqueIndex("ledger_line_import_line")
      .on(table.ledger, table.importSource, table.importLineNumber)
      .where(sql`import_line_number is not null`),
    ...storeTablePolicies({ botRead: sql`false`, table: "ledger_line" }),
  ],
);

/** One ledger line as the database returns it. */
export type LedgerLineRow = typeof ledgerLineTable.$inferSelect;
