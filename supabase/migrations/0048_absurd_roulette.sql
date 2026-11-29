CREATE TABLE "store_guard_phase" (
	"phase" text PRIMARY KEY NOT NULL,
	"fingerprint" text NOT NULL,
	"applied_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_guard_phase_phase_known" CHECK (phase = 'post-migration'),
	CONSTRAINT "store_guard_phase_fingerprint_shape" CHECK (fingerprint ~ '^sha256:[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "store_guard_phase" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "store_guard_phase_owner_all" ON "store_guard_phase" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "store_guard_phase_agent_read" ON "store_guard_phase" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "store_guard_phase_bot_read" ON "store_guard_phase" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);