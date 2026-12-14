ALTER TABLE "conversation" ADD COLUMN "owner_rating" "feedback_rating";--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "owner_rated_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "owner_rated_by" text;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD COLUMN "baseline_version_id" text;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD COLUMN "customer_turns" jsonb;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD COLUMN "source_conversation_id" text;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_owner_rated_by_user_id_fk" FOREIGN KEY ("owner_rated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run" ADD CONSTRAINT "agent_eval_run_baseline_version_id_agent_version_id_fk" FOREIGN KEY ("baseline_version_id") REFERENCES "public"."agent_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_scenario" ADD CONSTRAINT "agent_eval_scenario_source_conversation_id_conversation_id_fk" FOREIGN KEY ("source_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_eval_scenario_source_conversation_idx" ON "agent_eval_scenario" USING btree ("source_conversation_id");