CREATE TYPE "public"."whatsapp_campaign_recipient_status" AS ENUM('pending', 'queued', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."whatsapp_campaign_status" AS ENUM('scheduled', 'running', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "whatsapp_campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"connection_id" text NOT NULL,
	"template_id" text,
	"template_name" text NOT NULL,
	"template_language" text NOT NULL,
	"parameters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"segment_id" text,
	"status" "whatsapp_campaign_status" DEFAULT 'scheduled' NOT NULL,
	"scheduled_at" timestamp NOT NULL,
	"started_at" timestamp,
	"completed_at" timestamp,
	"status_reason" text,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_campaign_recipient" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"status" "whatsapp_campaign_recipient_status" DEFAULT 'pending' NOT NULL,
	"skip_reason" text,
	"message_id" text,
	"queued_at" timestamp,
	"replied_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "whatsapp_send_job_status_next_idx";--> statement-breakpoint
ALTER TABLE "channel_connection" ADD COLUMN "messaging_limit" integer DEFAULT 250;--> statement-breakpoint
ALTER TABLE "whatsapp_send_job" ADD COLUMN "bulk" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign" ADD CONSTRAINT "whatsapp_campaign_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign" ADD CONSTRAINT "whatsapp_campaign_connection_id_channel_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."channel_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign" ADD CONSTRAINT "whatsapp_campaign_template_id_whatsapp_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."whatsapp_template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign" ADD CONSTRAINT "whatsapp_campaign_segment_id_contact_segment_id_fk" FOREIGN KEY ("segment_id") REFERENCES "public"."contact_segment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign" ADD CONSTRAINT "whatsapp_campaign_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign_recipient" ADD CONSTRAINT "whatsapp_campaign_recipient_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign_recipient" ADD CONSTRAINT "whatsapp_campaign_recipient_campaign_id_whatsapp_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."whatsapp_campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign_recipient" ADD CONSTRAINT "whatsapp_campaign_recipient_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_campaign_recipient" ADD CONSTRAINT "whatsapp_campaign_recipient_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_workspace_created_idx" ON "whatsapp_campaign" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_status_scheduled_idx" ON "whatsapp_campaign" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_connection_idx" ON "whatsapp_campaign" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_template_idx" ON "whatsapp_campaign" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_segment_idx" ON "whatsapp_campaign" USING btree ("segment_id");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_created_by_idx" ON "whatsapp_campaign" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_campaign_recipient_campaign_contact_idx" ON "whatsapp_campaign_recipient" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_recipient_campaign_status_idx" ON "whatsapp_campaign_recipient" USING btree ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_recipient_workspace_queued_idx" ON "whatsapp_campaign_recipient" USING btree ("workspace_id","queued_at");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_recipient_contact_idx" ON "whatsapp_campaign_recipient" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "whatsapp_campaign_recipient_message_idx" ON "whatsapp_campaign_recipient" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "whatsapp_send_job_status_next_idx" ON "whatsapp_send_job" USING btree ("status","bulk","next_attempt_at");