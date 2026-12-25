ALTER TABLE "broadcast" ADD COLUMN "send_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "broadcast" ADD COLUMN "retry_after" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "broadcast_due" ON "broadcast" USING btree (coalesce("retry_after", "scheduled_for")) WHERE "broadcast"."status" = 'scheduled';--> statement-breakpoint
ALTER TABLE "broadcast" ADD CONSTRAINT "broadcast_send_attempts_valid" CHECK ("broadcast"."send_attempts" >= 0);