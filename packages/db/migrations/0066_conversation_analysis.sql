CREATE TYPE "public"."conversation_sentiment" AS ENUM('positive', 'neutral', 'negative');--> statement-breakpoint
CREATE TABLE "conversation_analysis" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"sentiment" "conversation_sentiment",
	"intent" text,
	"topic" text,
	"needs_follow_up" boolean DEFAULT false NOT NULL,
	"fields" jsonb,
	"model" text,
	"analyzed_through" timestamp,
	"analyzed_at" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "analysis_settings" jsonb;--> statement-breakpoint
ALTER TABLE "conversation_analysis" ADD CONSTRAINT "conversation_analysis_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_analysis" ADD CONSTRAINT "conversation_analysis_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_analysis_workspace_sentiment_idx" ON "conversation_analysis" USING btree ("workspace_id","sentiment");--> statement-breakpoint
CREATE INDEX "conversation_analysis_workspace_follow_up_idx" ON "conversation_analysis" USING btree ("workspace_id") WHERE "conversation_analysis"."needs_follow_up";--> statement-breakpoint
CREATE INDEX "conversation_last_message_idx" ON "conversation" USING btree ("last_message_at");