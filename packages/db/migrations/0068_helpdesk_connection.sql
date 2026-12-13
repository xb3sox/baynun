CREATE TYPE "public"."helpdesk_provider" AS ENUM('zendesk', 'hubspot', 'freshdesk');--> statement-breakpoint
CREATE TABLE "helpdesk_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"provider" "helpdesk_provider" NOT NULL,
	"account_id" text NOT NULL,
	"credentials_encrypted" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "helpdesk_ticket" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"external_ticket_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "helpdesk_connection" ADD CONSTRAINT "helpdesk_connection_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_connection" ADD CONSTRAINT "helpdesk_connection_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket" ADD CONSTRAINT "helpdesk_ticket_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket" ADD CONSTRAINT "helpdesk_ticket_connection_id_helpdesk_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."helpdesk_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket" ADD CONSTRAINT "helpdesk_ticket_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_connection_workspace_idx" ON "helpdesk_connection" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_ticket_conversation_idx" ON "helpdesk_ticket" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_ticket_connection_ticket_idx" ON "helpdesk_ticket" USING btree ("connection_id","external_ticket_id");--> statement-breakpoint
CREATE INDEX "helpdesk_ticket_workspace_idx" ON "helpdesk_ticket" USING btree ("workspace_id");