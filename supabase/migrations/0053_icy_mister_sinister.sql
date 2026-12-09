CREATE TABLE "claude_drawdown_event" (
	"import_key" text PRIMARY KEY NOT NULL,
	"ordinal" bigint GENERATED ALWAYS AS IDENTITY (sequence name "claude_drawdown_event_ordinal_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"event" jsonb,
	"raw_line" text,
	"occurred_at" text,
	"plan_alias" text,
	"plan_window" text,
	"incident_id" text,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claude_drawdown_event_ordinal_unique" UNIQUE("ordinal"),
	CONSTRAINT "claude_drawdown_event_kind" CHECK (kind in ('sample', 'investigation-attempted', 'investigation-opened', 'investigation-failed', 'unreadable')),
	CONSTRAINT "claude_drawdown_event_key_present" CHECK (import_key <> ''),
	CONSTRAINT "claude_drawdown_event_unreadable_shape" CHECK ((kind = 'unreadable') = (event is null and raw_line is not null)),
	CONSTRAINT "claude_drawdown_event_kind_matches" CHECK (kind = 'unreadable' or kind = event->>'kind'),
	CONSTRAINT "claude_drawdown_event_sample_shape" CHECK (kind <> 'sample' or (occurred_at is not null and plan_alias is not null and plan_window in ('five-hour', 'seven-day', 'fable-seven-day') and incident_id is null)),
	CONSTRAINT "claude_drawdown_event_investigation_shape" CHECK (kind not like 'investigation-%' or (occurred_at is not null and incident_id is not null and plan_alias is null and plan_window is null))
);
--> statement-breakpoint
ALTER TABLE "claude_drawdown_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "singleton_register" DROP CONSTRAINT "singleton_register_known_id";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_claude_drawdown_event_attempt" ON "claude_drawdown_event" USING btree ("incident_id") WHERE kind = 'investigation-attempted' and import_key like 'written:%';--> statement-breakpoint
ALTER TABLE "singleton_register" ADD CONSTRAINT "singleton_register_known_id" CHECK (id in ('browser-profile', 'gmail-triage-rules', 'stale-seat-notices', 'identity-roster', 'claude-plan-probes', 'alignment-board-projection', 'claude-watch-state'));--> statement-breakpoint
CREATE POLICY "claude_drawdown_event_owner_all" ON "claude_drawdown_event" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "claude_drawdown_event_agent_read" ON "claude_drawdown_event" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "claude_drawdown_event_bot_read" ON "claude_drawdown_event" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);