ALTER TYPE "public"."conversation_channel" ADD VALUE 'messenger';--> statement-breakpoint
ALTER TYPE "public"."conversation_channel" ADD VALUE 'instagram';--> statement-breakpoint
CREATE TABLE "meta_channel" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"page_id" text NOT NULL,
	"page_name" text,
	"instagram_account_id" text,
	"instagram_username" text,
	"page_token_encrypted" text NOT NULL,
	"status" "channel_connection_status" DEFAULT 'pending' NOT NULL,
	"disabled_reason" text,
	"sandbox" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_oauth_selection" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"pages_encrypted" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meta_channel" ADD CONSTRAINT "meta_channel_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_channel" ADD CONSTRAINT "meta_channel_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_channel" ADD CONSTRAINT "meta_channel_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_oauth_selection" ADD CONSTRAINT "meta_oauth_selection_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_oauth_selection" ADD CONSTRAINT "meta_oauth_selection_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_oauth_selection" ADD CONSTRAINT "meta_oauth_selection_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meta_channel_page_id_idx" ON "meta_channel" USING btree ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meta_channel_instagram_account_id_idx" ON "meta_channel" USING btree ("instagram_account_id");--> statement-breakpoint
CREATE INDEX "meta_channel_workspace_idx" ON "meta_channel" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "meta_oauth_selection_workspace_idx" ON "meta_oauth_selection" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "meta_oauth_selection_expires_idx" ON "meta_oauth_selection" USING btree ("expires_at");