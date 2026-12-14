ALTER TABLE "person" ADD COLUMN "hand" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "court_side" text;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_hand_valid" CHECK ("person"."hand" is null or "person"."hand" in ('right', 'left'));--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_court_side_valid" CHECK ("person"."court_side" is null or "person"."court_side" in ('deuce', 'ad', 'both'));