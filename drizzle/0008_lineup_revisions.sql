ALTER TABLE "lineup" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "lineup_draft" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "lineup" ADD CONSTRAINT "lineup_version_nonneg" CHECK ("lineup"."version" >= 0);--> statement-breakpoint
ALTER TABLE "lineup" ADD CONSTRAINT "lineup_revision_positive" CHECK ("lineup"."revision" > 0);--> statement-breakpoint
ALTER TABLE "lineup_draft" ADD CONSTRAINT "lineup_draft_revision_positive" CHECK ("lineup_draft"."revision" > 0);