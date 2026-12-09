CREATE TABLE "hand_step_event" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hand_step_event_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"line" "bytea" NOT NULL,
	"import_line_number" integer,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hand_step_event_line_nonempty" CHECK (octet_length(line) > 0),
	CONSTRAINT "hand_step_event_import_line_positive" CHECK (import_line_number is null or import_line_number > 0)
);
--> statement-breakpoint
ALTER TABLE "hand_step_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hand_step_line_retirement" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hand_step_line_retirement_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"body" text NOT NULL,
	"import_ordinal" integer,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hand_step_line_retirement_import_ordinal_positive" CHECK (import_ordinal is null or import_ordinal > 0)
);
--> statement-breakpoint
ALTER TABLE "hand_step_line_retirement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "home_file_import" DROP CONSTRAINT "home_file_import_witness_required";--> statement-breakpoint
CREATE UNIQUE INDEX "hand_step_event_import_line_unique" ON "hand_step_event" USING btree ("import_line_number");--> statement-breakpoint
CREATE UNIQUE INDEX "hand_step_line_retirement_import_ordinal_unique" ON "hand_step_line_retirement" USING btree ("import_ordinal");--> statement-breakpoint
ALTER TABLE "home_file_import" ADD CONSTRAINT "home_file_import_witness_required" CHECK (register not in ('standing-asks', 'steer-measurements', 'hand-steps') or source_state = 'absent' or source_sha256 is not null);--> statement-breakpoint
CREATE POLICY "hand_step_event_owner_all" ON "hand_step_event" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "hand_step_event_agent_read" ON "hand_step_event" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "hand_step_event_bot_read" ON "hand_step_event" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);--> statement-breakpoint
CREATE POLICY "hand_step_line_retirement_owner_all" ON "hand_step_line_retirement" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "hand_step_line_retirement_agent_read" ON "hand_step_line_retirement" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "hand_step_line_retirement_bot_read" ON "hand_step_line_retirement" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);