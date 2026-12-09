CREATE TABLE "codex_review_attempt" (
	"diff_sha256" text NOT NULL,
	"property_id" text NOT NULL,
	"slot" text NOT NULL,
	"generation" integer NOT NULL,
	"claim" jsonb NOT NULL,
	"inserted_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "codex_review_attempt_pkey" PRIMARY KEY("diff_sha256","property_id","slot","generation"),
	CONSTRAINT "codex_review_attempt_slot_shape" CHECK (slot in ('initial', 'incomplete-retry')),
	CONSTRAINT "codex_review_attempt_generation_non_negative" CHECK (generation >= 0)
);
--> statement-breakpoint
ALTER TABLE "codex_review_attempt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "codex_pass" ADD COLUMN "record_bytes" "bytea";--> statement-breakpoint
ALTER TABLE "codex_pass" ADD COLUMN "artifact_bytes" "bytea";--> statement-breakpoint
CREATE POLICY "codex_review_attempt_owner_all" ON "codex_review_attempt" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "codex_review_attempt_agent_read" ON "codex_review_attempt" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "codex_review_attempt_bot_read" ON "codex_review_attempt" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);