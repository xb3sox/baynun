-- Issue #648: missions on Telegram, Messenger and Instagram, and the
-- opt-out list of those channels (`channel_opt_out`).
-- Hand-ordered: the UNIQUE (id, workspace_id) targets must exist before the
-- composite FKs that reference them (drizzle-kit emits them after).
-- Backfill: `channel` is added NOT NULL DEFAULT 'whatsapp', so every existing
-- mission (WhatsApp, slice 1) is a WhatsApp mission with its number kept.
ALTER TABLE "meta_channel" ADD CONSTRAINT "meta_channel_id_workspace_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
ALTER TABLE "telegram_channel" ADD CONSTRAINT "telegram_channel_id_workspace_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
CREATE TYPE "public"."channel_opt_out_channel" AS ENUM('telegram', 'messenger', 'instagram');--> statement-breakpoint
CREATE TYPE "public"."mission_channel" AS ENUM('whatsapp', 'telegram', 'messenger', 'instagram');--> statement-breakpoint
CREATE TABLE "channel_opt_out" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel" "channel_opt_out_channel" NOT NULL,
	"telegram_channel_id" text,
	"meta_channel_id" text,
	"contact_id" text NOT NULL,
	"opted_out" boolean DEFAULT true NOT NULL,
	"event_at" timestamp NOT NULL,
	"keyword" text,
	"source_message_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "channel_opt_out_target_check" CHECK (("channel_opt_out"."channel" = 'telegram' and "channel_opt_out"."telegram_channel_id" is not null and "channel_opt_out"."meta_channel_id" is null)
        or ("channel_opt_out"."channel" in ('messenger', 'instagram') and "channel_opt_out"."meta_channel_id" is not null and "channel_opt_out"."telegram_channel_id" is null))
);
--> statement-breakpoint
ALTER TABLE "mission" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mission" ALTER COLUMN "template_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mission" ALTER COLUMN "template_language" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mission" ADD COLUMN "channel" "mission_channel" DEFAULT 'whatsapp' NOT NULL;--> statement-breakpoint
ALTER TABLE "mission" ADD COLUMN "telegram_channel_id" text;--> statement-breakpoint
ALTER TABLE "mission" ADD COLUMN "meta_channel_id" text;--> statement-breakpoint
ALTER TABLE "mission" ADD COLUMN "opening_text" text;--> statement-breakpoint
ALTER TABLE "channel_opt_out" ADD CONSTRAINT "channel_opt_out_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_opt_out" ADD CONSTRAINT "channel_opt_out_telegram_channel_workspace_fk" FOREIGN KEY ("telegram_channel_id","workspace_id") REFERENCES "public"."telegram_channel"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_opt_out" ADD CONSTRAINT "channel_opt_out_meta_channel_workspace_fk" FOREIGN KEY ("meta_channel_id","workspace_id") REFERENCES "public"."meta_channel"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_opt_out" ADD CONSTRAINT "channel_opt_out_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_opt_out_target_contact_idx" ON "channel_opt_out" USING btree ("channel",coalesce("telegram_channel_id", "meta_channel_id"),"contact_id");--> statement-breakpoint
CREATE INDEX "channel_opt_out_workspace_idx" ON "channel_opt_out" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "channel_opt_out_telegram_channel_idx" ON "channel_opt_out" USING btree ("telegram_channel_id");--> statement-breakpoint
CREATE INDEX "channel_opt_out_meta_channel_idx" ON "channel_opt_out" USING btree ("meta_channel_id");--> statement-breakpoint
CREATE INDEX "channel_opt_out_contact_idx" ON "channel_opt_out" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_telegram_channel_workspace_fk" FOREIGN KEY ("telegram_channel_id","workspace_id") REFERENCES "public"."telegram_channel"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_meta_channel_workspace_fk" FOREIGN KEY ("meta_channel_id","workspace_id") REFERENCES "public"."meta_channel"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mission_telegram_channel_idx" ON "mission" USING btree ("telegram_channel_id");--> statement-breakpoint
CREATE INDEX "mission_meta_channel_idx" ON "mission" USING btree ("meta_channel_id");--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_target_check" CHECK (("mission"."channel" = 'whatsapp' and "mission"."connection_id" is not null and "mission"."template_name" is not null and "mission"."template_language" is not null and "mission"."telegram_channel_id" is null and "mission"."meta_channel_id" is null)
        or ("mission"."channel" = 'telegram' and "mission"."telegram_channel_id" is not null and "mission"."opening_text" is not null and "mission"."connection_id" is null and "mission"."meta_channel_id" is null)
        or ("mission"."channel" in ('messenger', 'instagram') and "mission"."meta_channel_id" is not null and "mission"."opening_text" is not null and "mission"."connection_id" is null and "mission"."telegram_channel_id" is null));