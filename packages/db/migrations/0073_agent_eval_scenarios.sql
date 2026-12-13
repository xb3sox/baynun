CREATE TABLE "agent_eval_run" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"version_id" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"simulator" text NOT NULL,
	"scenario_count" integer DEFAULT 0 NOT NULL,
	"passed_count" integer DEFAULT 0 NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "agent_eval_scenario" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"persona" text NOT NULL,
	"dialect" text NOT NULL,
	"goal" text NOT NULL,
	"expected_outcome" text NOT NULL,
	"expected_answer" text,
	"opening_message" text,
	"max_turns" integer DEFAULT 4 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "block_publish_on_failed_eval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD CONSTRAINT "agent_eval_run_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD CONSTRAINT "agent_eval_run_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD CONSTRAINT "agent_eval_run_version_id_agent_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."agent_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD CONSTRAINT "agent_eval_run_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD CONSTRAINT "agent_eval_scenario_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD CONSTRAINT "agent_eval_scenario_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD CONSTRAINT "agent_eval_scenario_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_eval_run_agent_version_idx" ON "agent_eval_run" USING btree ("agent_id","version_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_eval_run_workspace_idx" ON "agent_eval_run" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "agent_eval_scenario_agent_idx" ON "agent_eval_scenario" USING btree ("workspace_id","agent_id");