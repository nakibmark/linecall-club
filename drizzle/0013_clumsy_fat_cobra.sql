ALTER TABLE "availability_event" ALTER COLUMN "response" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "availability_event" ADD COLUMN "previous_note" text;--> statement-breakpoint
ALTER TABLE "availability_event" ADD COLUMN "previous_source" text;--> statement-breakpoint
ALTER TABLE "availability_event" ADD COLUMN "previous_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "availability_event" ADD COLUMN "gave_up_confirmation" text;