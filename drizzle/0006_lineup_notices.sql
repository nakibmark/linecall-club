CREATE TABLE "lineup_notice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lineup_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lineup_notice_recipient" UNIQUE("lineup_id","version","person_id"),
	CONSTRAINT "notice_version_positive" CHECK ("lineup_notice"."version" > 0),
	CONSTRAINT "notice_kind_valid" CHECK ("lineup_notice"."kind" in ('assignment', 'removal', 'info')),
	CONSTRAINT "notice_status_valid" CHECK ("lineup_notice"."status" in ('queued', 'sending', 'sent', 'outbox', 'failed', 'unknown', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "lineup_notice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lineup_notice" ADD CONSTRAINT "lineup_notice_lineup_id_lineup_id_fk" FOREIGN KEY ("lineup_id") REFERENCES "public"."lineup"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineup_notice" ADD CONSTRAINT "lineup_notice_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;