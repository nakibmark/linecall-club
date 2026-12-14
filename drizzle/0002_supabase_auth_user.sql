ALTER TABLE "person" ADD COLUMN "auth_user_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "person_auth_user_id_key" ON "person" USING btree ("auth_user_id");