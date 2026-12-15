-- Deleting an event must never erase its answers, lineup or results. This
-- trigger is the single source of truth for that rule; deleteEvent in
-- src/lib/schedule.ts translates restrict_violation (23001) into a user error.
-- Deleting a whole team still cascades: by the time the cascade reaches its
-- events, the team row is already gone.
CREATE FUNCTION "public"."match_keep_history"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."team" WHERE "id" = OLD."team_id") AND (
    EXISTS (SELECT 1 FROM "public"."availability" WHERE "match_id" = OLD."id")
    OR EXISTS (SELECT 1 FROM "public"."availability_event" WHERE "match_id" = OLD."id")
    OR EXISTS (SELECT 1 FROM "public"."line_result" WHERE "match_id" = OLD."id")
    OR EXISTS (
      SELECT 1 FROM "public"."lineup" l
      WHERE l."match_id" = OLD."id"
        AND (
          l."published_at" IS NOT NULL
          OR EXISTS (SELECT 1 FROM "public"."lineup_slot" s WHERE s."lineup_id" = l."id")
        )
    )
  ) THEN
    RAISE EXCEPTION 'event % has answers, a lineup or results; cancel it instead of deleting it', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."match_keep_history"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "match_keep_history" BEFORE DELETE ON "public"."match"
FOR EACH ROW EXECUTE FUNCTION "public"."match_keep_history"();
