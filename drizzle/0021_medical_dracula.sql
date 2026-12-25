ALTER TABLE "schedule_notice" DROP CONSTRAINT "schedule_notice_skip_version_positive";--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD COLUMN "owed_person_ids" uuid[];--> statement-breakpoint
ALTER TABLE "schedule_notice" DROP COLUMN "skip_lineup_version";--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_owed_not_empty" CHECK ("schedule_notice"."owed_person_ids" is null or cardinality("schedule_notice"."owed_person_ids") > 0);