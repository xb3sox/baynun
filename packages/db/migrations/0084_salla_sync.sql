CREATE TYPE "public"."salla_store_event_type" AS ENUM('order_created', 'cart_abandoned');--> statement-breakpoint
CREATE TABLE "salla_resync_request" (
	"source_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "salla_store_event" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"type" "salla_store_event_type" NOT NULL,
	"merchant_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"reference" text,
	"status" text,
	"total" numeric(14, 2),
	"currency" text,
	"item_count" integer,
	"customer_name" text,
	"customer_phone" text,
	"customer_email" text,
	"checkout_url" text,
	"occurred_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "salla_resync_request" ADD CONSTRAINT "salla_resync_request_source_id_data_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."data_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salla_resync_request" ADD CONSTRAINT "salla_resync_request_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salla_store_event" ADD CONSTRAINT "salla_store_event_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "salla_store_event_workspace_resource_idx" ON "salla_store_event" USING btree ("workspace_id","type","resource_id");--> statement-breakpoint
CREATE INDEX "salla_store_event_workspace_occurred_idx" ON "salla_store_event" USING btree ("workspace_id","occurred_at");--> statement-breakpoint
-- Hand-written (issue #99): a Salla store is connected to one workspace at
-- most, the one that connected it last. Before the index below is built, a
-- store connected in several workspaces stays with the newest connection;
-- the others lose their Salla connection (tokens and markers), as a new
-- connect elsewhere now does. Synced sources and store events are new in
-- this migration, so none can exist yet.
WITH "stale" AS (
	SELECT "workspace_id" FROM (
		SELECT "workspace_id", row_number() OVER (
			PARTITION BY "name"
			ORDER BY "created_at" DESC, "workspace_id" DESC
		) AS "rank"
		FROM "workspace_secret"
		WHERE "name" LIKE 'integration:salla:merchant:%'
	) AS "holder"
	WHERE "holder"."rank" > 1
)
DELETE FROM "workspace_secret" WHERE "name" LIKE 'integration:salla:%' AND "workspace_id" IN (SELECT "workspace_id" FROM "stale");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_secret_salla_merchant_idx" ON "workspace_secret" USING btree ("name") WHERE "workspace_secret"."name" like 'integration:salla:merchant:%';