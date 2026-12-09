CREATE TABLE "browser_break_glass_grant" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"session_id" text,
	"reason" text,
	"issued_at_iso" text,
	"expires_at_iso" text,
	"page" text,
	"import_line" bigint,
	"inserted_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_break_glass_grant_seq_is_safe" CHECK (seq between 1 and 9007199254740991),
	CONSTRAINT "browser_break_glass_grant_import_line_positive" CHECK (import_line is null or import_line between 1 and 9007199254740991),
	CONSTRAINT "browser_break_glass_grant_row_shape" CHECK ((session_id is not null and reason is not null and issued_at_iso is not null and expires_at_iso is not null)
        or (session_id is null and reason is null and issued_at_iso is null and expires_at_iso is null
            and page is null and import_line is not null))
);
--> statement-breakpoint
ALTER TABLE "browser_break_glass_grant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "idx_browser_break_glass_grant_session" ON "browser_break_glass_grant" USING btree ("session_id","seq");--> statement-breakpoint
CREATE POLICY "browser_break_glass_grant_owner_all" ON "browser_break_glass_grant" AS PERMISSIVE FOR ALL TO "slopweaver_owner" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "browser_break_glass_grant_agent_read" ON "browser_break_glass_grant" AS PERMISSIVE FOR SELECT TO "slopweaver_agent" USING (true);--> statement-breakpoint
CREATE POLICY "browser_break_glass_grant_bot_read" ON "browser_break_glass_grant" AS PERMISSIVE FOR SELECT TO "slopweaver_bot" USING (false);