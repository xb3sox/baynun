-- Hand-written (#945): the last old-brand identifiers that live in SQL.
-- Applied migrations are immutable, so this one replaces what they defined.
--
-- 1. Audit purge flag (0040): `wasil.audit_purge` -> `baynun.audit_purge`.
CREATE OR REPLACE FUNCTION "public"."audit_event_reject_change"()
RETURNS TRIGGER AS $$
BEGIN
  -- The one exception: the retention purge (audit/service.ts) deletes the
  -- rows of a workspace that no longer exists, after exporting them, with
  -- this flag set for its own transaction only. A live workspace's rows are
  -- never deleted, and UPDATE is never allowed.
  IF TG_OP = 'DELETE'
    AND current_setting('baynun.audit_purge', true) = 'on'
    AND NOT EXISTS (
      SELECT 1 FROM "public"."organization" WHERE "id" = OLD."workspace_id"
    ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit events are append-only (% on %)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
-- 2. Automation loop guard (0078): `wasil.automation_chain` / `_root` ->
-- `baynun.automation_chain` / `_root`.
CREATE OR REPLACE FUNCTION "public"."automation_enqueue_event"(
	p_workspace_id text,
	p_conversation_id text,
	p_message_id text,
	p_event "public"."automation_event_type"
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF p_workspace_id IS NULL OR NOT EXISTS (
		SELECT 1 FROM "public"."automation_rule" r
		WHERE r."workspace_id" = p_workspace_id
			AND r."event" = p_event
			AND r."enabled"
	) OR NOT EXISTS (
		SELECT 1 FROM "public"."organization" o WHERE o."id" = p_workspace_id
	) THEN
		RETURN;
	END IF;
	INSERT INTO "public"."automation_event"
		("workspace_id", "conversation_id", "message_id", "event", "rule_chain",
			"root_event_id")
	VALUES (
		p_workspace_id,
		p_conversation_id,
		p_message_id,
		p_event,
		coalesce(
			string_to_array(
				nullif(current_setting('baynun.automation_chain', true), ''),
				','
			),
			'{}'::text[]
		),
		nullif(current_setting('baynun.automation_root', true), '')
	)
	ON CONFLICT ("conversation_id", "tx_id", "rule_chain")
		WHERE "message_id" IS NULL
	DO NOTHING;
END;
$$;--> statement-breakpoint
-- 3. Shared demo workspace (0092): `wasil_demo` / `wasil-demo-bots` ->
-- `baynun_demo` / `baynun-demo-bots`. Only unclaimed demo bots live there
-- (they expire; claimed ones were moved to their owner's workspace), so the
-- old row and its cascade go; the new row is reserved like 0092 did.
DELETE FROM "organization" WHERE "id" = 'wasil_demo';--> statement-breakpoint
INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ('baynun_demo', 'Baynun demo bots', 'baynun-demo-bots', now()) ON CONFLICT DO NOTHING;
