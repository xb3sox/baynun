CREATE TYPE "public"."whatsapp_event" AS ENUM('order_created', 'order_fulfilled', 'appointment_booked');--> statement-breakpoint
CREATE TYPE "public"."whatsapp_event_send_status" AS ENUM('queued', 'skipped');--> statement-breakpoint
CREATE TABLE "whatsapp_event_send" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"event" "whatsapp_event" NOT NULL,
	"event_key" text NOT NULL,
	"status" "whatsapp_event_send_status" NOT NULL,
	"reason" text,
	"connection_id" text,
	"contact_id" text,
	"message_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_event_template" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"event" "whatsapp_event" NOT NULL,
	"template_id" text NOT NULL,
	"variables" text[] DEFAULT '{}'::text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "whatsapp_event_send" ADD CONSTRAINT "whatsapp_event_send_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_send" ADD CONSTRAINT "whatsapp_event_send_connection_id_channel_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."channel_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_send" ADD CONSTRAINT "whatsapp_event_send_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_send" ADD CONSTRAINT "whatsapp_event_send_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_template" ADD CONSTRAINT "whatsapp_event_template_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_template" ADD CONSTRAINT "whatsapp_event_template_connection_id_channel_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."channel_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_template" ADD CONSTRAINT "whatsapp_event_template_template_id_whatsapp_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."whatsapp_template"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_event_template" ADD CONSTRAINT "whatsapp_event_template_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_event_send_workspace_key_idx" ON "whatsapp_event_send" USING btree ("workspace_id","event_key");--> statement-breakpoint
CREATE INDEX "whatsapp_event_send_workspace_created_idx" ON "whatsapp_event_send" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_event_send_connection_idx" ON "whatsapp_event_send" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "whatsapp_event_send_contact_idx" ON "whatsapp_event_send" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "whatsapp_event_send_message_idx" ON "whatsapp_event_send" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_event_template_connection_event_idx" ON "whatsapp_event_template" USING btree ("connection_id","event");--> statement-breakpoint
CREATE INDEX "whatsapp_event_template_workspace_event_idx" ON "whatsapp_event_template" USING btree ("workspace_id","event");--> statement-breakpoint
CREATE INDEX "whatsapp_event_template_template_idx" ON "whatsapp_event_template" USING btree ("template_id");