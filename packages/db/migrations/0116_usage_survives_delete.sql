CREATE TABLE "deleted_usage" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"period" text NOT NULL,
	"conversations" integer NOT NULL,
	"credits" numeric NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deleted_usage" ADD CONSTRAINT "deleted_usage_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deleted_usage_workspace_period_idx" ON "deleted_usage" USING btree ("workspace_id","period");--> statement-breakpoint
-- Hand-written from here (#1026): deleting content never gives usage back.
-- Triggers, so every path is covered: cascades, contact erase, the retention
-- sweep, and the previous release while both run. Additive only.
-- Rollback (the previous release also works with all of this in place):
--   DROP FUNCTION "keep_conversation_usage"() CASCADE;
--   DROP FUNCTION "keep_message_usage"() CASCADE;
--   DROP FUNCTION "deleted_reply_credits"(jsonb);
--   DROP FUNCTION "detach_agent_cost_events"() CASCADE;
--   DROP FUNCTION "detach_cost_event_of_deleted_agent"() CASCADE;
--   DROP TABLE "deleted_usage";
--
-- A reply's credits: `replyCredits` in billing/entitlements.ts, and 0 for a
-- stored quota notice. Change both together (usage-on-delete.test.ts).
CREATE FUNCTION "public"."deleted_reply_credits"(p_metadata jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
	SELECT CASE
		WHEN p_metadata->>'quotaExceeded' = 'true' THEN 0
		WHEN jsonb_typeof(p_metadata->'creditMultiplier') = 'number'
			AND (p_metadata->>'creditMultiplier')::numeric > 0
		THEN (p_metadata->>'creditMultiplier')::numeric
		ELSE 1
	END
$$;--> statement-breakpoint
-- One row per UTC month the AI replied in. BEFORE DELETE: the row is locked
-- (a reply being stored is waited for, a later one fails its foreign key) and
-- its messages still exist. No row when the workspace itself is going.
CREATE FUNCTION "public"."keep_conversation_usage"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "public"."deleted_usage"
		("workspace_id", "period", "conversations", "credits")
	SELECT
		OLD."workspace_id",
		to_char(m."created_at", 'YYYY-MM'),
		max(CASE
			WHEN jsonb_typeof(m."metadata"->'creditMultiplier') = 'number' THEN 1
			ELSE 0
		END),
		sum("public"."deleted_reply_credits"(m."metadata"))
	FROM "public"."message" m
	WHERE m."conversation_id" = OLD."id"
		AND m."sender_type" = 'agent'
		AND EXISTS (
			SELECT 1 FROM "public"."organization" o WHERE o."id" = OLD."workspace_id"
		)
	GROUP BY 2;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "conversation_usage_kept"
BEFORE DELETE ON "public"."conversation"
FOR EACH ROW
EXECUTE FUNCTION "public"."keep_conversation_usage"();--> statement-breakpoint
-- A message deleted on its own (store event templates). In a conversation's
-- cascade its conversation is already gone, so nothing is kept twice. Credits
-- only: the conversation still counts while another model reply is in it.
CREATE FUNCTION "public"."keep_message_usage"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	v_workspace_id text;
BEGIN
	-- The lock makes a concurrent delete of the conversation wait, so it does
	-- not count this message too.
	SELECT c."workspace_id" INTO v_workspace_id
	FROM "public"."conversation" c
	WHERE c."id" = OLD."conversation_id"
	FOR KEY SHARE;
	IF v_workspace_id IS NOT NULL THEN
		INSERT INTO "public"."deleted_usage"
			("workspace_id", "period", "conversations", "credits")
		VALUES (
			v_workspace_id,
			to_char(OLD."created_at", 'YYYY-MM'),
			0,
			"public"."deleted_reply_credits"(OLD."metadata")
		);
	END IF;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "message_usage_kept"
BEFORE DELETE ON "public"."message"
FOR EACH ROW
WHEN (OLD."sender_type" = 'agent')
EXECUTE FUNCTION "public"."keep_message_usage"();--> statement-breakpoint
-- AI spend stays when its agent goes: the link is cleared before the foreign
-- key would cascade.
CREATE FUNCTION "public"."detach_agent_cost_events"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	UPDATE "public"."ai_cost_event" SET "agent_id" = NULL
	WHERE "agent_id" = OLD."id";
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "ai_cost_event_agent_deleted"
BEFORE DELETE ON "public"."agent"
FOR EACH ROW
EXECUTE FUNCTION "public"."detach_agent_cost_events"();--> statement-breakpoint
-- Spend of a turn that ends after its agent was deleted: recorded without the
-- agent instead of refused by the foreign key. Takes the lock the foreign key
-- takes anyway, so it waits for a delete that is running.
CREATE FUNCTION "public"."detach_cost_event_of_deleted_agent"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM 1 FROM "public"."agent" WHERE "id" = NEW."agent_id" FOR KEY SHARE;
	IF NOT FOUND THEN
		NEW."agent_id" := NULL;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "ai_cost_event_late_insert"
BEFORE INSERT ON "public"."ai_cost_event"
FOR EACH ROW
WHEN (NEW."agent_id" IS NOT NULL)
EXECUTE FUNCTION "public"."detach_cost_event_of_deleted_agent"();
