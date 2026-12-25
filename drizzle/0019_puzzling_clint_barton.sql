CREATE TABLE "schedule_notice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"venue" text,
	"home_away" text NOT NULL,
	"kind" text NOT NULL,
	"title" text,
	"opponent" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"first_changed_at" timestamp with time zone NOT NULL,
	"last_changed_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"send_attempts" integer DEFAULT 0 NOT NULL,
	"retry_after" timestamp with time zone,
	CONSTRAINT "schedule_notice_match" UNIQUE("match_id"),
	CONSTRAINT "schedule_notice_kind_valid" CHECK ("schedule_notice"."kind" in ('match', 'practice', 'clinic', 'social')),
	CONSTRAINT "schedule_notice_home_away_valid" CHECK ("schedule_notice"."home_away" in ('home', 'away')),
	CONSTRAINT "schedule_notice_status_valid" CHECK ("schedule_notice"."status" in ('scheduled', 'played', 'cancelled')),
	CONSTRAINT "schedule_notice_ends_after_start" CHECK ("schedule_notice"."ends_at" is null or "schedule_notice"."ends_at" > "schedule_notice"."starts_at"),
	CONSTRAINT "schedule_notice_changed_order" CHECK ("schedule_notice"."last_changed_at" >= "schedule_notice"."first_changed_at"),
	CONSTRAINT "schedule_notice_due_order" CHECK ("schedule_notice"."due_at" >= "schedule_notice"."first_changed_at"),
	CONSTRAINT "schedule_notice_send_attempts_valid" CHECK ("schedule_notice"."send_attempts" >= 0),
	CONSTRAINT "schedule_notice_retry_has_attempts" CHECK ("schedule_notice"."retry_after" is null or "schedule_notice"."send_attempts" > 0)
);
--> statement-breakpoint
ALTER TABLE "schedule_notice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_match_id_team_id_match_id_team_id_fk" FOREIGN KEY ("match_id","team_id") REFERENCES "public"."match"("id","team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_notice_team" ON "schedule_notice" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "schedule_notice_due" ON "schedule_notice" USING btree (coalesce("retry_after", "due_at")) WHERE "schedule_notice"."send_attempts" < 8;