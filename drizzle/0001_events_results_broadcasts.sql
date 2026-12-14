CREATE TABLE "broadcast" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"channels" jsonb NOT NULL,
	"options" jsonb,
	"match_id" uuid,
	"include_schedule" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_for" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broadcast_kind_valid" CHECK ("broadcast"."kind" in ('announcement', 'newsletter', 'survey', 'rsvp')),
	CONSTRAINT "broadcast_status_valid" CHECK ("broadcast"."status" in ('draft', 'scheduled', 'sending', 'sent')),
	CONSTRAINT "broadcast_scheduled_has_time" CHECK ("broadcast"."status" <> 'scheduled' or "broadcast"."scheduled_for" is not null)
);
--> statement-breakpoint
CREATE TABLE "broadcast_recipient" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broadcast_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"channels" jsonb NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone,
	"answer" text,
	"answered_at" timestamp with time zone,
	"pings" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "line_result" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" uuid NOT NULL,
	"line" text NOT NULL,
	"outcome" text NOT NULL,
	"score" text,
	"by_default" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_result_outcome_valid" CHECK ("line_result"."outcome" in ('won', 'lost'))
);
--> statement-breakpoint
CREATE TABLE "lineup_draft" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slots" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "match" ALTER COLUMN "opponent" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "kind" text DEFAULT 'match' NOT NULL;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "price_cents" integer;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "price_note" text;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "capacity" integer;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "leader" text;--> statement-breakpoint
ALTER TABLE "membership" ADD COLUMN "status_note" text;--> statement-breakpoint
ALTER TABLE "membership" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "utr" numeric(4, 2);--> statement-breakpoint
ALTER TABLE "response_token" ADD COLUMN "broadcast_id" uuid;--> statement-breakpoint
ALTER TABLE "broadcast" ADD CONSTRAINT "broadcast_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast" ADD CONSTRAINT "broadcast_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast" ADD CONSTRAINT "broadcast_created_by_person_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ADD CONSTRAINT "broadcast_recipient_broadcast_id_broadcast_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcast"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ADD CONSTRAINT "broadcast_recipient_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_result" ADD CONSTRAINT "line_result_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineup_draft" ADD CONSTRAINT "lineup_draft_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcast_team" ON "broadcast" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "broadcast_recipient_unique" ON "broadcast_recipient" USING btree ("broadcast_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "line_result_match_line" ON "line_result" USING btree ("match_id","line");--> statement-breakpoint
CREATE INDEX "lineup_draft_match" ON "lineup_draft" USING btree ("match_id");--> statement-breakpoint
ALTER TABLE "response_token" ADD CONSTRAINT "response_token_broadcast_id_broadcast_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcast"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_kind_valid" CHECK ("match"."kind" in ('match', 'practice', 'clinic', 'social'));--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_price_nonneg" CHECK ("match"."price_cents" is null or "match"."price_cents" >= 0);--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_capacity_pos" CHECK ("match"."capacity" is null or "match"."capacity" > 0);--> statement-breakpoint
ALTER TABLE "match" ADD CONSTRAINT "match_ends_after_start" CHECK ("match"."ends_at" is null or "match"."ends_at" > "match"."starts_at");