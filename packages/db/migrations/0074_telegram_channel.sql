ALTER TYPE "public"."conversation_channel" ADD VALUE 'telegram';--> statement-breakpoint
CREATE TABLE "telegram_channel" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"bot_username" text,
	"bot_token_encrypted" text NOT NULL,
	"webhook_secret_hash" text NOT NULL,
	"status" "channel_connection_status" DEFAULT 'pending' NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telegram_channel" ADD CONSTRAINT "telegram_channel_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_channel" ADD CONSTRAINT "telegram_channel_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_channel" ADD CONSTRAINT "telegram_channel_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_channel_bot_id_idx" ON "telegram_channel" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "telegram_channel_workspace_idx" ON "telegram_channel" USING btree ("workspace_id");