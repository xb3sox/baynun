CREATE TYPE "public"."email_mailbox_provider" AS ENUM('gmail', 'outlook');--> statement-breakpoint
CREATE TABLE "email_mailbox" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"email_channel_id" text NOT NULL,
	"provider" "email_mailbox_provider" NOT NULL,
	"account_email" text NOT NULL,
	"account_id" text NOT NULL,
	"tokens_encrypted" text NOT NULL,
	"access_token_expires_at" timestamp NOT NULL,
	"scope" text NOT NULL,
	"push_subscription_id" text,
	"push_client_state_hash" text,
	"push_expires_at" timestamp,
	"sync_cursor" text,
	"status" "channel_connection_status" DEFAULT 'connected' NOT NULL,
	"disabled_reason" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_mailbox" ADD CONSTRAINT "email_mailbox_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_mailbox" ADD CONSTRAINT "email_mailbox_email_channel_id_email_channel_id_fk" FOREIGN KEY ("email_channel_id") REFERENCES "public"."email_channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_mailbox" ADD CONSTRAINT "email_mailbox_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_mailbox_email_channel_idx" ON "email_mailbox" USING btree ("email_channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "email_mailbox_provider_account_idx" ON "email_mailbox" USING btree ("provider","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "email_mailbox_push_subscription_idx" ON "email_mailbox" USING btree ("push_subscription_id");--> statement-breakpoint
CREATE INDEX "email_mailbox_workspace_idx" ON "email_mailbox" USING btree ("workspace_id");