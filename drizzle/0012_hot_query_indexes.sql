DROP INDEX "person_email_idx";--> statement-breakpoint
CREATE INDEX "delivery_team_idx" ON "delivery" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "membership_person_idx" ON "membership" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_email_lower_idx" ON "person" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "response_token_match_idx" ON "response_token" USING btree ("match_id") WHERE "response_token"."match_id" is not null;