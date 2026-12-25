ALTER TABLE "schedule_notice" ADD COLUMN "partly_told" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- A notice already owed to only some players has told the others.
UPDATE "schedule_notice" SET "partly_told" = true WHERE "owed_person_ids" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_owed_is_partly_told" CHECK ("schedule_notice"."owed_person_ids" is null or "schedule_notice"."partly_told");