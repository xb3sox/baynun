CREATE TABLE "demo_bot" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"claim_token_hash" text NOT NULL,
	"invited_email" text,
	"agent_id" text,
	"store_url" text NOT NULL,
	"domain" text NOT NULL,
	"origin" text NOT NULL,
	"created_by" text,
	"locale" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"first_chatted_at" timestamp,
	"claimed_at" timestamp,
	"claimed_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "demo_bot_token_unique" UNIQUE("token"),
	CONSTRAINT "demo_bot_agentId_unique" UNIQUE("agent_id")
);
--> statement-breakpoint
ALTER TABLE "demo_bot" ADD CONSTRAINT "demo_bot_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_bot" ADD CONSTRAINT "demo_bot_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_bot" ADD CONSTRAINT "demo_bot_claimed_by_user_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demo_bot_expires_at_idx" ON "demo_bot" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "demo_bot_domain_idx" ON "demo_bot" USING btree ("domain","created_at");--> statement-breakpoint
-- Hand-written (issue #580): reserve the shared demo workspace and its slug,
-- so no signup can take "wasil-demo-bots" first ("wasil-demo" is the dev seed's workspace). Idempotent.
INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ('wasil_demo', 'Wasil demo bots', 'wasil-demo-bots', now()) ON CONFLICT DO NOTHING;
