CREATE TABLE "spot_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"captain_id" uuid NOT NULL,
	"told_out_version" integer,
	"changed_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	CONSTRAINT "spot_alert_captain" UNIQUE("match_id","person_id","captain_id"),
	CONSTRAINT "spot_alert_waiting" CHECK (("spot_alert"."changed_at" is null) = ("spot_alert"."due_at" is null)),
	CONSTRAINT "spot_alert_due_later" CHECK ("spot_alert"."due_at" > "spot_alert"."changed_at"),
	CONSTRAINT "spot_alert_version_positive" CHECK ("spot_alert"."told_out_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "spot_alert" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- The foreign key below needs this first, so it was moved up from the end.
CREATE UNIQUE INDEX "match_id_team" ON "match" USING btree ("id","team_id");--> statement-breakpoint
ALTER TABLE "spot_alert" ADD CONSTRAINT "spot_alert_match_id_team_id_match_id_team_id_fk" FOREIGN KEY ("match_id","team_id") REFERENCES "public"."match"("id","team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spot_alert" ADD CONSTRAINT "spot_alert_team_id_person_id_membership_team_id_person_id_fk" FOREIGN KEY ("team_id","person_id") REFERENCES "public"."membership"("team_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spot_alert" ADD CONSTRAINT "spot_alert_team_id_captain_id_membership_team_id_person_id_fk" FOREIGN KEY ("team_id","captain_id") REFERENCES "public"."membership"("team_id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "spot_alert_player" ON "spot_alert" USING btree ("team_id","person_id");--> statement-breakpoint
CREATE INDEX "spot_alert_team_captain" ON "spot_alert" USING btree ("team_id","captain_id");--> statement-breakpoint
CREATE INDEX "spot_alert_due" ON "spot_alert" USING btree ("due_at") WHERE "spot_alert"."due_at" is not null;