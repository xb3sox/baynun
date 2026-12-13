ALTER TYPE "public"."conversation_channel" ADD VALUE 'chatwoot';--> statement-breakpoint
CREATE TABLE "chatwoot_bot_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"status" "channel_connection_status" DEFAULT 'connected' NOT NULL,
	"base_url" text NOT NULL,
	"chatwoot_account_id" text NOT NULL,
	"inbound_token_hash" text NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"webhook_secret_encrypted" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chatwoot_bot_connection" ADD CONSTRAINT "chatwoot_bot_connection_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatwoot_bot_connection" ADD CONSTRAINT "chatwoot_bot_connection_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatwoot_bot_connection" ADD CONSTRAINT "chatwoot_bot_connection_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chatwoot_bot_connection_inbound_token_hash_idx" ON "chatwoot_bot_connection" USING btree ("inbound_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "chatwoot_bot_connection_workspace_account_idx" ON "chatwoot_bot_connection" USING btree ("workspace_id","base_url","chatwoot_account_id");--> statement-breakpoint
CREATE INDEX "chatwoot_bot_connection_workspace_idx" ON "chatwoot_bot_connection" USING btree ("workspace_id");