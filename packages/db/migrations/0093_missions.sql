-- Hand-ordered: the UNIQUE (id, workspace_id) targets must exist before the
-- composite FKs that reference them (drizzle-kit emits them after).
ALTER TABLE "channel_connection" ADD CONSTRAINT "channel_connection_id_workspace_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
ALTER TABLE "whatsapp_template" ADD CONSTRAINT "whatsapp_template_id_workspace_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
ALTER TABLE "contact_segment" ADD CONSTRAINT "contact_segment_id_workspace_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
CREATE TYPE "public"."mission_approval" AS ENUM('none', 'ai_drafts', 'all');--> statement-breakpoint
CREATE TYPE "public"."mission_contact_status" AS ENUM('active', 'awaiting_approval', 'goal_reached', 'declined', 'opted_out', 'limit_reached', 'stopped', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."mission_draft_kind" AS ENUM('template', 'text');--> statement-breakpoint
CREATE TYPE "public"."mission_status" AS ENUM('running', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "mission" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"connection_id" text NOT NULL,
	"template_id" text,
	"template_name" text NOT NULL,
	"template_language" text NOT NULL,
	"parameters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"segment_id" text,
	"max_attempts" integer NOT NULL,
	"follow_up_after_hours" integer NOT NULL,
	"approval" "mission_approval" DEFAULT 'none' NOT NULL,
	"quiet_start" integer DEFAULT 21 NOT NULL,
	"quiet_end" integer DEFAULT 9 NOT NULL,
	"timezone" text DEFAULT 'Asia/Riyadh' NOT NULL,
	"status" "mission_status" DEFAULT 'running' NOT NULL,
	"status_reason" text,
	"started_at" timestamp,
	"completed_at" timestamp,
	"contact_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mission_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "mission_limits_check" CHECK ("mission"."max_attempts" between 1 and 10 and "mission"."follow_up_after_hours" between 1 and 720 and "mission"."quiet_start" between 0 and 23 and "mission"."quiet_end" between 0 and 23)
);
--> statement-breakpoint
CREATE TABLE "mission_contact" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"mission_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"status" "mission_contact_status" DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"judge_failures" integer DEFAULT 0 NOT NULL,
	"next_action_at" timestamp NOT NULL,
	"draft_kind" "mission_draft_kind",
	"draft_text" text,
	"draft_approved" boolean DEFAULT false NOT NULL,
	"last_message_id" text,
	"conversation_id" text,
	"last_sent_at" timestamp,
	"evaluated_at" timestamp,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mission_contact_attempts_check" CHECK ("mission_contact"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_connection_workspace_fk" FOREIGN KEY ("connection_id","workspace_id") REFERENCES "public"."channel_connection"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_contact" ADD CONSTRAINT "mission_contact_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_contact" ADD CONSTRAINT "mission_contact_last_message_id_message_id_fk" FOREIGN KEY ("last_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_contact" ADD CONSTRAINT "mission_contact_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_contact" ADD CONSTRAINT "mission_contact_mission_workspace_fk" FOREIGN KEY ("mission_id","workspace_id") REFERENCES "public"."mission"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mission_workspace_created_idx" ON "mission" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "mission_status_started_idx" ON "mission" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "mission_connection_idx" ON "mission" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "mission_template_idx" ON "mission" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "mission_segment_idx" ON "mission" USING btree ("segment_id");--> statement-breakpoint
CREATE INDEX "mission_created_by_idx" ON "mission" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "mission_contact_mission_contact_idx" ON "mission_contact" USING btree ("mission_id","contact_id");--> statement-breakpoint
CREATE INDEX "mission_contact_status_next_idx" ON "mission_contact" USING btree ("status","next_action_at");--> statement-breakpoint
CREATE INDEX "mission_contact_mission_status_idx" ON "mission_contact" USING btree ("mission_id","status");--> statement-breakpoint
CREATE INDEX "mission_contact_workspace_contact_idx" ON "mission_contact" USING btree ("workspace_id","contact_id");--> statement-breakpoint
CREATE INDEX "mission_contact_contact_idx" ON "mission_contact" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "mission_contact_message_idx" ON "mission_contact" USING btree ("last_message_id");--> statement-breakpoint
CREATE INDEX "mission_contact_conversation_idx" ON "mission_contact" USING btree ("conversation_id");--> statement-breakpoint
-- Hand-written (not expressible in drizzle): tenant-qualified references that
-- clear only their own column when the target is deleted.
ALTER TABLE "mission" ADD CONSTRAINT "mission_template_workspace_fk" FOREIGN KEY ("template_id","workspace_id") REFERENCES "public"."whatsapp_template"("id","workspace_id") ON DELETE SET NULL ("template_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission" ADD CONSTRAINT "mission_segment_workspace_fk" FOREIGN KEY ("segment_id","workspace_id") REFERENCES "public"."contact_segment"("id","workspace_id") ON DELETE SET NULL ("segment_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_contact" ADD CONSTRAINT "mission_contact_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE SET NULL ("conversation_id") ON UPDATE no action;
