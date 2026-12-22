ALTER TABLE "line_result" ADD COLUMN "completion" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "stage" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "membership" ADD COLUMN "eligibility_status" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "line_result" ADD CONSTRAINT "line_result_completion_valid" CHECK ("line_result"."completion" in ('completed', 'retired', 'default'));--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_stage_valid" CHECK ("match"."stage" in ('local', 'district', 'sectional', 'national'));--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_eligibility_status_valid" CHECK ("membership"."eligibility_status" in ('normal', 'early_start_bumped', 'clearly_above', 'dynamic_dq'));--> statement-breakpoint
-- The old checkbox meant "decided by default or retirement". A default is scored 6-0 6-0 or left
-- blank, so any other score was a match that started and ended in a retirement, which counts as played.
UPDATE "line_result" SET "completion" = 'retired', "by_default" = false WHERE "by_default" = true AND trim(coalesce("score", '')) <> '' AND trim("score") !~ '^(6-0([ ,]+6-0)?|0-6([ ,]+0-6)?)$';--> statement-breakpoint
UPDATE "line_result" SET "completion" = 'default' WHERE "by_default" = true;
