CREATE TYPE "public"."sla_event_kind" AS ENUM('near_breach', 'breached', 'met');--> statement-breakpoint
CREATE TYPE "public"."sla_target" AS ENUM('first_response', 'next_response', 'resolution');--> statement-breakpoint
CREATE TABLE "conversation_sla" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"policy_id" text,
	"policy_name" text NOT NULL,
	"first_response_minutes" integer,
	"next_response_minutes" integer,
	"resolution_minutes" integer,
	"business_hours_only" boolean NOT NULL,
	"started_at" timestamp NOT NULL,
	"answered_at" timestamp,
	"ended_at" timestamp,
	"checked_at" timestamp,
	"settled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_sla_id_workspace_unique" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "sla_event" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"conversation_sla_id" text NOT NULL,
	"target" "sla_target" NOT NULL,
	"kind" "sla_event_kind" NOT NULL,
	"target_started_at" timestamp NOT NULL,
	"due_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sla_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"first_response_minutes" integer,
	"next_response_minutes" integer,
	"resolution_minutes" integer,
	"business_hours_only" boolean DEFAULT true NOT NULL,
	"priorities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"label_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sla_policy_has_target_check" CHECK (coalesce("sla_policy"."first_response_minutes", "sla_policy"."next_response_minutes", "sla_policy"."resolution_minutes") is not null)
);
--> statement-breakpoint
ALTER TABLE "conversation_sla" ADD CONSTRAINT "conversation_sla_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_sla" ADD CONSTRAINT "conversation_sla_policy_id_sla_policy_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."sla_policy"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_sla" ADD CONSTRAINT "conversation_sla_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_event" ADD CONSTRAINT "sla_event_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_event" ADD CONSTRAINT "sla_event_cycle_workspace_fk" FOREIGN KEY ("conversation_sla_id","workspace_id") REFERENCES "public"."conversation_sla"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policy" ADD CONSTRAINT "sla_policy_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_sla_open_idx" ON "conversation_sla" USING btree ("conversation_id") WHERE "conversation_sla"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "conversation_sla_unsettled_idx" ON "conversation_sla" USING btree ("checked_at") WHERE "conversation_sla"."settled_at" is null;--> statement-breakpoint
CREATE INDEX "conversation_sla_workspace_started_idx" ON "conversation_sla" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "conversation_sla_conversation_idx" ON "conversation_sla" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "conversation_sla_policy_idx" ON "conversation_sla" USING btree ("policy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sla_event_instance_kind_idx" ON "sla_event" USING btree ("conversation_sla_id","target","target_started_at","kind");--> statement-breakpoint
CREATE INDEX "sla_event_workspace_kind_created_idx" ON "sla_event" USING btree ("workspace_id","kind","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policy_workspace_name_idx" ON "sla_policy" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "sla_policy_workspace_position_idx" ON "sla_policy" USING btree ("workspace_id","position");