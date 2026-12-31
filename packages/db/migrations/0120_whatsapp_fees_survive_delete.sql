CREATE TABLE "deleted_template_send" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"period" text NOT NULL,
	"category" text,
	"count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deleted_template_send" ADD CONSTRAINT "deleted_template_send_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deleted_template_send_workspace_period_idx" ON "deleted_template_send" USING btree ("workspace_id","period");--> statement-breakpoint
CREATE INDEX "deleted_template_send_period_idx" ON "deleted_template_send" USING btree ("period");--> statement-breakpoint
-- Hand-written from here (#1101): deleting content never lowers the month's
-- WhatsApp fees. Triggers, as in 0116, so every path is covered: cascades,
-- contact erase, the retention sweep, and the previous release while both run.
-- Additive only.
-- Rollback (the previous release also works with all of this in place):
--   DROP FUNCTION "keep_conversation_template_sends"() CASCADE;
--   DROP FUNCTION "keep_message_template_sends"() CASCADE;
--   DROP TABLE "deleted_template_send";
--
-- What counts as charged, and its category, is `countWhatsAppTemplates` in
-- admin/margins/queries.ts. Change both together
-- (whatsapp-fees-on-delete.test.ts).
--
-- One row per UTC month and category. BEFORE DELETE: the messages still
-- exist. No row when the workspace itself is going.
CREATE FUNCTION "public"."keep_conversation_template_sends"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	-- A receipt being stored right now commits first, so the count sees it.
	-- Send job, then message: the order the receipt handler locks in.
	PERFORM 1 FROM "public"."whatsapp_send_job" j
	JOIN "public"."message" m ON m."id" = j."message_id"
	WHERE m."conversation_id" = OLD."id"
	FOR UPDATE OF j;
	PERFORM 1 FROM "public"."message" m
	WHERE m."conversation_id" = OLD."id" AND m."metadata" ? 'whatsappTemplate'
	FOR UPDATE;
	INSERT INTO "public"."deleted_template_send"
		("workspace_id", "period", "category", "count")
	SELECT
		OLD."workspace_id",
		to_char(m."created_at", 'YYYY-MM'),
		coalesce(
			m."metadata"->'whatsappTemplate'->>'category',
			t."category"::text
		),
		count(*)
	FROM "public"."message" m
	LEFT JOIN "public"."whatsapp_template" t
		ON t."id" = m."metadata"->'whatsappTemplate'->>'templateId'
		AND t."workspace_id" = OLD."workspace_id"
	WHERE m."conversation_id" = OLD."id"
		AND m."metadata" ? 'whatsappTemplate'
		AND m."delivery_status" IN ('delivered', 'read')
		AND EXISTS (
			SELECT 1 FROM "public"."organization" o WHERE o."id" = OLD."workspace_id"
		)
	GROUP BY 2, 3;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "conversation_template_sends_kept"
BEFORE DELETE ON "public"."conversation"
FOR EACH ROW
WHEN (OLD."channel" = 'whatsapp')
EXECUTE FUNCTION "public"."keep_conversation_template_sends"();--> statement-breakpoint
-- A message deleted on its own (store event templates). In a conversation's
-- cascade its conversation is already gone, so nothing is kept twice. The
-- lock makes a concurrent delete of the conversation wait, so it does not
-- count this message too.
CREATE FUNCTION "public"."keep_message_template_sends"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	v_workspace_id text;
BEGIN
	SELECT c."workspace_id" INTO v_workspace_id
	FROM "public"."conversation" c
	WHERE c."id" = OLD."conversation_id" AND c."channel" = 'whatsapp'
	FOR KEY SHARE;
	IF v_workspace_id IS NOT NULL THEN
		INSERT INTO "public"."deleted_template_send"
			("workspace_id", "period", "category", "count")
		VALUES (
			v_workspace_id,
			to_char(OLD."created_at", 'YYYY-MM'),
			coalesce(
				OLD."metadata"->'whatsappTemplate'->>'category',
				(
					SELECT t."category"::text FROM "public"."whatsapp_template" t
					WHERE t."id" = OLD."metadata"->'whatsappTemplate'->>'templateId'
						AND t."workspace_id" = v_workspace_id
				)
			),
			1
		);
	END IF;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "message_template_sends_kept"
BEFORE DELETE ON "public"."message"
FOR EACH ROW
WHEN (
	OLD."metadata" ? 'whatsappTemplate'
	AND OLD."delivery_status" IN ('delivered', 'read')
)
EXECUTE FUNCTION "public"."keep_message_template_sends"();
