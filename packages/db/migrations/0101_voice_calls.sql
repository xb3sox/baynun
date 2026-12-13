CREATE TYPE "public"."voice_call_status" AS ENUM('ringing', 'in_progress', 'completed', 'rejected', 'failed');--> statement-breakpoint
ALTER TYPE "public"."conversation_channel" ADD VALUE 'voice';--> statement-breakpoint
CREATE TABLE "voice_call" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"voice_number_id" text,
	"conversation_id" text,
	"contact_id" text,
	"direction" text DEFAULT 'inbound' NOT NULL,
	"provider" text NOT NULL,
	"provider_call_id" text NOT NULL,
	"from_number" text NOT NULL,
	"to_number" text NOT NULL,
	"status" "voice_call_status" DEFAULT 'ringing' NOT NULL,
	"end_reason" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"answered_at" timestamp,
	"ended_at" timestamp,
	"duration_seconds" integer DEFAULT 0 NOT NULL,
	"allowed_minutes" integer DEFAULT 0 NOT NULL,
	"billed_minutes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "voice_call_usage_check" CHECK ("voice_call"."duration_seconds" >= 0 and "voice_call"."billed_minutes" >= 0 and "voice_call"."allowed_minutes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "voice_number" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"phone_number" text NOT NULL,
	"provider" text NOT NULL,
	"status" "channel_connection_status" DEFAULT 'connected' NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_call" ADD CONSTRAINT "voice_call_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_call" ADD CONSTRAINT "voice_call_voice_number_id_voice_number_id_fk" FOREIGN KEY ("voice_number_id") REFERENCES "public"."voice_number"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_call" ADD CONSTRAINT "voice_call_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_call" ADD CONSTRAINT "voice_call_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_number" ADD CONSTRAINT "voice_number_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_number" ADD CONSTRAINT "voice_number_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_number" ADD CONSTRAINT "voice_number_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "voice_call_provider_call_idx" ON "voice_call" USING btree ("provider","provider_call_id");--> statement-breakpoint
CREATE INDEX "voice_call_workspace_started_idx" ON "voice_call" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "voice_call_conversation_idx" ON "voice_call" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_number_phone_idx" ON "voice_number" USING btree ("phone_number");--> statement-breakpoint
CREATE INDEX "voice_number_workspace_idx" ON "voice_number" USING btree ("workspace_id");