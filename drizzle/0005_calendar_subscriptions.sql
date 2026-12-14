CREATE TABLE "calendar_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"person_id" uuid NOT NULL,
	"team_id" uuid,
	"scope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calendar_subscription_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "calendar_owner_scope" UNIQUE NULLS NOT DISTINCT("person_id","team_id","scope"),
	CONSTRAINT "calendar_scope_valid" CHECK ("calendar_subscription"."scope" in ('team', 'matches', 'other', 'all-teams', 'player-team', 'personal')),
	CONSTRAINT "calendar_team_required" CHECK (("calendar_subscription"."scope" = 'all-teams') = ("calendar_subscription"."team_id" is null)),
	CONSTRAINT "calendar_positive_lifetime" CHECK ("calendar_subscription"."expires_at" > "calendar_subscription"."created_at")
);
--> statement-breakpoint
ALTER TABLE "calendar_subscription" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "match" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "response_token" ADD COLUMN "calendar_access_hash" text;--> statement-breakpoint
ALTER TABLE "calendar_subscription" ADD CONSTRAINT "calendar_subscription_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_subscription" ADD CONSTRAINT "calendar_subscription_team_id_person_id_membership_team_id_person_id_fk" FOREIGN KEY ("team_id","person_id") REFERENCES "public"."membership"("team_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_team_person" ON "calendar_subscription" USING btree ("team_id","person_id");