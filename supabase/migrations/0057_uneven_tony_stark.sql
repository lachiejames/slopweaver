CREATE TABLE "keyed_register" (
	"register" text NOT NULL,
	"key" text NOT NULL,
	"document" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "keyed_register_register_key_pk" PRIMARY KEY("register","key"),
	CONSTRAINT "keyed_register_known_register" CHECK (register in ('supervisor-event-cursors', 'gmail-triage-cards', 'gmail-board-draft-receipts', 'gmail-board-draft-claims', 'slack-dispatches', 'slack-turn-markers', 'slack-worker-sessions', 'slack-checkpoint-drafts', 'slack-review-records', 'slack-review-packets', 'slack-review-verdicts', 'slack-reviewed-answers', 'slack-detective-waves', 'recipe-definitions', 'recipe-slot-attempts', 'recipe-postings', 'recipe-metrics-push', 'recipe-resync-state', 'recipe-propagation-records', 'recipe-propagation-batches', 'recipe-finding-debts')),
	CONSTRAINT "keyed_register_key_nonempty" CHECK (length(key) > 0),
	CONSTRAINT "keyed_register_revision_positive" CHECK (revision > 0)
);
--> statement-breakpoint
ALTER TABLE "keyed_register" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ledger_line" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledger_line_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ledger" text NOT NULL,
	"stream" text DEFAULT '' NOT NULL,
	"line" "bytea" NOT NULL,
	"unique_key" text,
	"import_source" text,
	"import_line_number" integer,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_line_known_ledger" CHECK (ledger in ('supervisor-events', 'sync-runs', 'console-sync-failures', 'machine-dispatches', 'github-hold-ledger', 'listener-arms', 'listener-captures', 'slack-asks', 'slack-supersessions', 'slack-placements', 'slack-witness-outcomes', 'slack-ignored-asks', 'slack-ignored-conversations', 'slack-checkpoint-log', 'slack-progress', 'slack-turn-journal', 'recipe-repairs', 'recipe-failure-explanations', 'recipe-switches')),
	CONSTRAINT "ledger_line_line_nonempty" CHECK (octet_length(line) > 0),
	CONSTRAINT "ledger_line_import_pair" CHECK ((import_source is null) = (import_line_number is null)),
	CONSTRAINT "ledger_line_import_line_positive" CHECK (import_line_number is null or import_line_number > 0)
);
--> statement-breakpoint
ALTER TABLE "ledger_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "singleton_register" DROP CONSTRAINT "singleton_register_known_id";--> statement-breakpoint
CREATE INDEX "keyed_register_updated" ON "keyed_register" USING btree ("register","updated_at");--> statement-breakpoint
CREATE INDEX "keyed_register_worker_session" ON "keyed_register" USING btree ((document->>'sessionId')) WHERE register = 'slack-worker-sessions';--> statement-breakpoint
CREATE UNIQUE INDEX "keyed_register_one_open_batch" ON "keyed_register" USING btree ("register") WHERE register = 'recipe-propagation-batches' and document->>'retiredAtIso' is null;--> statement-breakpoint
CREATE INDEX "ledger_line_stream" ON "ledger_line" USING btree ("ledger","stream","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_line_unique_key" ON "ledger_line" USING btree ("ledger","unique_key") WHERE unique_key is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_line_import_line" ON "ledger_line" USING btree ("ledger","import_source","import_line_number") WHERE import_line_number is not null;--> statement-breakpoint
ALTER TABLE "singleton_register" ADD CONSTRAINT "singleton_register_known_id" CHECK (id in ('browser-profile', 'gmail-triage-rules', 'stale-seat-notices', 'identity-roster', 'claude-plan-probes', 'alignment-board-projection', 'claude-watch-state', 'hand-push-state', 'hand-snoozes', 'hand-later-presses', 'hand-note-mutes', 'hand-escalation-holds', 'hand-fleet-health-shown', 'machine-disk-limits', 'github-merge-holds', 'listener-connections', 'slack-witness-state', 'slack-recovery-sweep', 'vuln-reviewers', 'vuln-not-a-bump', 'recipe-definition-runs', 'recipe-resync-owned', 'recipe-team-repositories', 'recipe-own-repositories', 'recipe-retirements'));--> statement-breakpoint
CREATE POLICY "keyed_register_owner_all" ON "keyed_register" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "keyed_register_agent_read" ON "keyed_register" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "keyed_register_bot_read" ON "keyed_register" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);--> statement-breakpoint
CREATE POLICY "ledger_line_owner_all" ON "ledger_line" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "ledger_line_agent_read" ON "ledger_line" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "ledger_line_bot_read" ON "ledger_line" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);