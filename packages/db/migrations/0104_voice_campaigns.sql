CREATE TYPE "public"."voice_campaign_contact_status" AS ENUM('queued', 'calling', 'goal_reached', 'follow_up', 'answered', 'no_answer', 'opted_out', 'skipped', 'stopped');--> statement-breakpoint
CREATE TYPE "public"."voice_campaign_status" AS ENUM('running', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "voice_campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"opening_text" text NOT NULL,
	"voice_number_id" text,
	"segment_id" text,
	"max_attempts" integer NOT NULL,
	"retry_after_minutes" integer NOT NULL,
	"calling_start" integer DEFAULT 9 NOT NULL,
	"calling_end" integer DEFAULT 21 NOT NULL,
	"calling_days" integer[] NOT NULL,
	"timezone" text DEFAULT 'Asia/Riyadh' NOT NULL,
	"status" "voice_campaign_status" DEFAULT 'running' NOT NULL,
	"status_reason" text,
	"started_at" timestamp,
	"completed_at" timestamp,
	"contact_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "voice_campaign_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "voice_campaign_limits_check" CHECK ("voice_campaign"."max_attempts" between 1 and 5 and "voice_campaign"."retry_after_minutes" between 15 and 10080 and "voice_campaign"."calling_start" between 0 and 23 and "voice_campaign"."calling_end" between 1 and 24 and "voice_campaign"."calling_start" < "voice_campaign"."calling_end" and cardinality("voice_campaign"."calling_days") between 1 and 7)
);
--> statement-breakpoint
CREATE TABLE "voice_campaign_contact" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"phone" text NOT NULL,
	"status" "voice_campaign_contact_status" DEFAULT 'queued' NOT NULL,
	"status_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"answered" boolean DEFAULT false NOT NULL,
	"next_call_at" timestamp NOT NULL,
	"last_call_id" text,
	"last_called_at" timestamp,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "voice_campaign_contact_attempts_check" CHECK ("voice_campaign_contact"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "voice_opt_out" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"opted_out" boolean DEFAULT true NOT NULL,
	"event_at" timestamp NOT NULL,
	"source" text NOT NULL,
	"call_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_campaign" ADD CONSTRAINT "voice_campaign_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign" ADD CONSTRAINT "voice_campaign_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign" ADD CONSTRAINT "voice_campaign_number_fk" FOREIGN KEY ("voice_number_id") REFERENCES "public"."voice_number"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign_contact" ADD CONSTRAINT "voice_campaign_contact_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign_contact" ADD CONSTRAINT "voice_campaign_contact_last_call_id_voice_call_id_fk" FOREIGN KEY ("last_call_id") REFERENCES "public"."voice_call"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign_contact" ADD CONSTRAINT "voice_campaign_contact_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_campaign_contact" ADD CONSTRAINT "voice_campaign_contact_campaign_workspace_fk" FOREIGN KEY ("campaign_id","workspace_id") REFERENCES "public"."voice_campaign"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_opt_out" ADD CONSTRAINT "voice_opt_out_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_opt_out" ADD CONSTRAINT "voice_opt_out_call_id_voice_call_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."voice_call"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_opt_out" ADD CONSTRAINT "voice_opt_out_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_campaign_workspace_created_idx" ON "voice_campaign" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "voice_campaign_status_started_idx" ON "voice_campaign" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "voice_campaign_number_idx" ON "voice_campaign" USING btree ("voice_number_id");--> statement-breakpoint
CREATE INDEX "voice_campaign_segment_idx" ON "voice_campaign" USING btree ("segment_id");--> statement-breakpoint
CREATE INDEX "voice_campaign_created_by_idx" ON "voice_campaign" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_campaign_contact_campaign_contact_idx" ON "voice_campaign_contact" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "voice_campaign_contact_status_next_idx" ON "voice_campaign_contact" USING btree ("status","next_call_at");--> statement-breakpoint
CREATE INDEX "voice_campaign_contact_campaign_status_idx" ON "voice_campaign_contact" USING btree ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "voice_campaign_contact_contact_idx" ON "voice_campaign_contact" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_campaign_contact_last_call_idx" ON "voice_campaign_contact" USING btree ("last_call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_opt_out_workspace_contact_idx" ON "voice_opt_out" USING btree ("workspace_id","contact_id");--> statement-breakpoint
CREATE INDEX "voice_opt_out_contact_idx" ON "voice_opt_out" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "voice_opt_out_call_idx" ON "voice_opt_out" USING btree ("call_id");--> statement-breakpoint
ALTER TABLE "voice_campaign" ADD CONSTRAINT "voice_campaign_segment_workspace_fk" FOREIGN KEY ("segment_id","workspace_id") REFERENCES "public"."contact_segment"("id","workspace_id") ON DELETE SET NULL ("segment_id") ON UPDATE no action;
