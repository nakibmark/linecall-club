ALTER TABLE "delivery" ADD COLUMN "unsubscribe_hash" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "opted_out_email" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "email_opt_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "auto_asks_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_unsubscribe_hash_unique" UNIQUE("unsubscribe_hash");--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_email_opt_out_dated" CHECK (("person"."opted_out_email" is null) = ("person"."email_opt_out_at" is null));--> statement-breakpoint
-- Demo teams are sandboxes and keep simulating requests. Real teams start with them off until a captain approves.
UPDATE "team" SET "auto_asks_since" = now() WHERE "demo";
