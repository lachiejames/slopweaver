/**
 * The per-key registers an install keeps — one document per `(register, key)` — in one table.
 *
 * Each register here was a DIRECTORY of small files under `$SLOPWEAVER_HOME/live`, one file per key: a Slack ask's
 * dispatch record, a recipe's definition, a Gmail board draft's receipt. Each file becomes a row keyed by the
 * register's literal id from {@link KEYED_REGISTER_IDS} and the key the file name carried. `src/store/keyedRegister.ts`
 * is the only reader and writer; each domain decodes its own document and names its own failures.
 *
 * ## Why one table rather than one per register
 *
 * The same argument `./singletonRegister.ts` makes for whole documents: every register here has the same columns,
 * the same compare-and-set on a per-row `revision` and the same policies, and no register has a column another lacks.
 * One table is one typed adapter instead of a copy per domain, and adding a register is widening the CHECK. What is
 * given up is a column-level constraint per domain — which the files never had either; each domain's decoder stays
 * the only validation of a document.
 *
 * ## The two document lookups the table indexes
 *
 * A key is the only general address. Two registers are ALSO read by a field inside the document, each by one partial
 * index that names its register, so the lookup is a seek rather than a scan of every row:
 *
 * - `slack-worker-sessions` by `sessionId` — the PreToolUse hook asks which asks a session is the worker of, on
 *   every tool call, so a scan would be paid per call.
 * - `recipe-propagation-batches` by an unset `retiredAtIso` — the ONE open batch. The index is UNIQUE, so a second
 *   open batch is refused by the database rather than resolved by whichever reader looks first.
 *
 * The bot reads none of these: a dispatch record, a review verdict or a draft receipt is fleet machinery, and no
 * Slack-facing answer needs one.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { storeTablePolicies } from "./rls.js";

/**
 * Every per-key register this table holds, spelled once so a reader, the CHECK and the import marker agree. Each id is
 * also the name of its own `home_file_import` marker (`./homeFileImport.ts`).
 *
 * - `supervisor-event-cursors` — each named `events tail` cursor, as a position in `supervisor-events`.
 * - `gmail-triage-cards` — each pinned triage card, create-once.
 * - `gmail-board-draft-receipts` / `gmail-board-draft-claims` — each board draft made, and each one in flight.
 * - `slack-dispatches`, `slack-turn-markers`, `slack-worker-sessions` — one per Slack ask: its dispatch, its latest
 *   turn marker, its worker session.
 * - `slack-checkpoint-drafts` — each checkpointed answer draft, keyed `<askKey>/<draft file>`.
 * - `slack-review-records`, `slack-review-packets`, `slack-review-verdicts`, `slack-reviewed-answers` — one ask's
 *   review: its record, its packet, its verdicts (current and superseded), its reviewed-answer snapshots.
 * - `slack-detective-waves` — each detective wave's `wave.json`, keyed `<askKey>/<wave>`.
 * - `recipe-definitions`, `recipe-slot-attempts`, `recipe-postings`, `recipe-metrics-push`, `recipe-resync-state` —
 *   the automation state that was one file per recipe, firing or day.
 * - `recipe-propagation-records`, `recipe-propagation-batches` — what each corpus sync re-derived, and its batches.
 * - `recipe-finding-debts` — each finding whose board row is still owed.
 * - `talk-boot-refusal-claims` — each register card the courier has woken the chair for, keyed by the card's id
 *   (`src/talk/bootRefusalClaimStore.ts`).
 */
export const KEYED_REGISTER_IDS = [
  "supervisor-event-cursors",
  "gmail-triage-cards",
  "gmail-board-draft-receipts",
  "gmail-board-draft-claims",
  "slack-dispatches",
  "slack-turn-markers",
  "slack-worker-sessions",
  "slack-checkpoint-drafts",
  "slack-review-records",
  "slack-review-packets",
  "slack-review-verdicts",
  "slack-reviewed-answers",
  "slack-detective-waves",
  "recipe-definitions",
  "recipe-slot-attempts",
  "recipe-postings",
  "recipe-metrics-push",
  "recipe-resync-state",
  "recipe-propagation-records",
  "recipe-propagation-batches",
  "recipe-finding-debts",
  "talk-boot-refusal-claims",
] as const;

/** One per-key register's id. */
export type KeyedRegisterId = (typeof KEYED_REGISTER_IDS)[number];

/**
 * One document of one register, beside the revision a compare-and-set pins to.
 *
 * `document` is `unknown` on purpose: `jsonb` is not runtime validation, so every read decodes it with its own
 * domain's parser before anything acts on it.
 */
export const keyedRegisterTable = pgTable(
  "keyed_register",
  {
    register: text("register").notNull(),
    key: text("key").notNull(),
    document: jsonb("document").$type<unknown>().notNull(),
    revision: integer("revision").default(1).notNull(),
    createdAt: timestamp("created_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", precision: 3, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.register, table.key] }),
    check(
      "keyed_register_known_register",
      sql.raw(`register in (${KEYED_REGISTER_IDS.map((id) => `'${id}'`).join(", ")})`),
    ),
    check("keyed_register_key_nonempty", sql`length(key) > 0`),
    check("keyed_register_revision_positive", sql`revision > 0`),
    index("keyed_register_updated").on(table.register, table.updatedAt),
    index("keyed_register_worker_session")
      .on(sql`(document->>'sessionId')`)
      .where(sql`register = 'slack-worker-sessions'`),
    uniqueIndex("keyed_register_one_open_batch")
      .on(table.register)
      .where(sql`register = 'recipe-propagation-batches' and document->>'retiredAtIso' is null`),
    ...storeTablePolicies({ botRead: sql`false`, table: "keyed_register" }),
  ],
);
