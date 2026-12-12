CREATE TABLE "shopify_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"shop" text NOT NULL,
	"authorized_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shopify_connection" ADD CONSTRAINT "shopify_connection_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_connection_shop_idx" ON "shopify_connection" USING btree ("shop");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_connection_workspace_idx" ON "shopify_connection" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "whatsapp_event_send_event_key_idx" ON "whatsapp_event_send" USING btree ("event_key");--> statement-breakpoint
-- #577 backfill: one owner per shop, the newest authorization keeps it.
-- The shop domain was only kept encrypted (workspace_secret
-- `integration:shopify:shop_domain`, AES-GCM bound to the workspace), which
-- SQL cannot read. Every connect writes that secret in the same transaction
-- as an `integration.shopify_connected` audit event whose resource_id is the
-- shop, and audit rows are append-only while the workspace exists, so the
-- latest such event of a connected workspace names its shop and when it was
-- last authorized (its authorized_at: an uninstall triggered before it is
-- about an earlier install). Of several workspaces on one shop, the most
-- recently authorized one keeps it.
WITH "connected" AS (
	SELECT s."workspace_id", e."shop", e."connected_at", s."updated_at"
	FROM "workspace_secret" s
	CROSS JOIN LATERAL (
		SELECT a."resource_id" AS "shop", a."created_at" AS "connected_at"
		FROM "audit_event" a
		WHERE a."workspace_id" = s."workspace_id"
			AND a."action" = 'integration.shopify_connected'
		ORDER BY a."sequence_number" DESC
		LIMIT 1
	) e
	WHERE s."name" = 'integration:shopify:shop_domain'
		AND e."shop" ~ '^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$'
), "ranked" AS (
	SELECT *, row_number() OVER (
		PARTITION BY "shop"
		ORDER BY "connected_at" DESC, "updated_at" DESC, "workspace_id"
	) AS "rank"
	FROM "connected"
)
INSERT INTO "shopify_connection" ("id", "workspace_id", "shop", "authorized_at", "created_at", "updated_at")
SELECT gen_random_uuid()::text, "workspace_id", "shop", "connected_at", "connected_at", "connected_at"
FROM "ranked"
WHERE "rank" = 1;--> statement-breakpoint
-- Every other Shopify connection is disconnected, as an uninstall does: a
-- workspace that lost its shop to a newer authorization, or whose shop
-- cannot be told (fail closed). Its owner can connect again. No audit event
-- is written here: audit rows are chained and signed by the app, which SQL
-- cannot do.
DELETE FROM "workspace_secret" s
WHERE s."name" LIKE 'integration:shopify:%'
	AND NOT EXISTS (
		SELECT 1 FROM "shopify_connection" c
		WHERE c."workspace_id" = s."workspace_id"
	);