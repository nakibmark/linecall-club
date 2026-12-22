ALTER TABLE "line_result" ADD COLUMN "completion" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "stage" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "membership" ADD COLUMN "eligibility_status" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "line_result" ADD CONSTRAINT "line_result_completion_valid" CHECK ("line_result"."completion" in ('completed', 'retired', 'default'));--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_stage_valid" CHECK ("match"."stage" in ('local', 'district', 'sectional', 'national'));--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_eligibility_status_valid" CHECK ("membership"."eligibility_status" in ('normal', 'early_start_bumped', 'clearly_above', 'dynamic_dq'));--> statement-breakpoint
UPDATE "line_result" SET "completion" = 'default' WHERE "by_default" = true;
