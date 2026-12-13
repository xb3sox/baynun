CREATE TYPE "public"."email_reply_mode" AS ENUM('draft', 'auto');--> statement-breakpoint
CREATE TABLE "email_channel" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"address" text NOT NULL,
	"inbound_token_hash" text NOT NULL,
	"reply_mode" "email_reply_mode" DEFAULT 'draft' NOT NULL,
	"status" "channel_connection_status" DEFAULT 'connected' NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_channel" ADD CONSTRAINT "email_channel_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_channel" ADD CONSTRAINT "email_channel_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_channel" ADD CONSTRAINT "email_channel_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_channel_workspace_address_idx" ON "email_channel" USING btree ("workspace_id","address");--> statement-breakpoint
CREATE UNIQUE INDEX "email_channel_inbound_token_hash_idx" ON "email_channel" USING btree ("inbound_token_hash");--> statement-breakpoint
CREATE INDEX "email_channel_workspace_idx" ON "email_channel" USING btree ("workspace_id");