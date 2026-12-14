CREATE TYPE "public"."abandoned_cart_platform" AS ENUM('shopify', 'salla');--> statement-breakpoint
CREATE TYPE "public"."abandoned_cart_status" AS ENUM('pending', 'reminded', 'skipped', 'ordered', 'recovered');--> statement-breakpoint
ALTER TYPE "public"."whatsapp_event" ADD VALUE 'cart_abandoned';--> statement-breakpoint
CREATE TABLE "abandoned_cart" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"platform" "abandoned_cart_platform" NOT NULL,
	"store" text NOT NULL,
	"cart_id" text NOT NULL,
	"status" "abandoned_cart_status" DEFAULT 'pending' NOT NULL,
	"reason" text,
	"phone" text,
	"customer_name" text,
	"cart_url" text,
	"language" text,
	"total" numeric(14, 2),
	"currency" text,
	"abandoned_at" timestamp with time zone NOT NULL,
	"reminded_at" timestamp with time zone,
	"order_id" text,
	"order_total" numeric(14, 2),
	"order_currency" text,
	"ordered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "abandoned_cart_setting" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"delay_minutes" integer NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "abandoned_cart_setting_delay_check" CHECK ("abandoned_cart_setting"."delay_minutes" between 15 and 10080)
);
--> statement-breakpoint
ALTER TABLE "abandoned_cart" ADD CONSTRAINT "abandoned_cart_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abandoned_cart_setting" ADD CONSTRAINT "abandoned_cart_setting_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abandoned_cart_setting" ADD CONSTRAINT "abandoned_cart_setting_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "abandoned_cart_workspace_cart_idx" ON "abandoned_cart" USING btree ("workspace_id","platform","store","cart_id");--> statement-breakpoint
CREATE INDEX "abandoned_cart_pending_idx" ON "abandoned_cart" USING btree ("abandoned_at") WHERE "abandoned_cart"."status" = 'pending';