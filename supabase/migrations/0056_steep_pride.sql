CREATE TABLE "hand_step_shot" (
	"sha256" text PRIMARY KEY NOT NULL,
	"body" "bytea" NOT NULL,
	"byte_length" integer NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hand_step_shot_sha256_shape" CHECK (sha256 ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "hand_step_shot_byte_length_matches" CHECK (byte_length = octet_length(body)),
	CONSTRAINT "hand_step_shot_byte_length_range" CHECK (byte_length between 1 and 16777216)
);
--> statement-breakpoint
ALTER TABLE "hand_step_shot" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "home_file_import" DROP CONSTRAINT "home_file_import_witness_required";--> statement-breakpoint
ALTER TABLE "singleton_register" DROP CONSTRAINT "singleton_register_known_id";--> statement-breakpoint
ALTER TABLE "home_file_import" ADD CONSTRAINT "home_file_import_witness_required" CHECK (register not in ('standing-asks', 'steer-measurements', 'hand-steps', 'hand-step-shots') or source_state = 'absent' or source_sha256 is not null);--> statement-breakpoint
ALTER TABLE "singleton_register" ADD CONSTRAINT "singleton_register_known_id" CHECK (id in ('browser-profile', 'gmail-triage-rules', 'stale-seat-notices', 'identity-roster', 'claude-plan-probes', 'alignment-board-projection', 'claude-watch-state', 'hand-push-state', 'hand-snoozes', 'hand-later-presses', 'hand-note-mutes', 'hand-escalation-holds', 'hand-fleet-health-shown'));--> statement-breakpoint
CREATE POLICY "hand_step_shot_owner_all" ON "hand_step_shot" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "hand_step_shot_agent_read" ON "hand_step_shot" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "hand_step_shot_bot_read" ON "hand_step_shot" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);