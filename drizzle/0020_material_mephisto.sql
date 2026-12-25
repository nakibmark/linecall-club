ALTER TABLE "schedule_notice" ADD COLUMN "lineup_reset" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD COLUMN "skip_lineup_version" integer;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_skip_version_positive" CHECK ("schedule_notice"."skip_lineup_version" is null or "schedule_notice"."skip_lineup_version" > 0);