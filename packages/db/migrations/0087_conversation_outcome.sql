CREATE TYPE "public"."conversation_outcome" AS ENUM('resolved', 'lead', 'booked', 'escalated', 'unresolved', 'ongoing');--> statement-breakpoint
ALTER TABLE "conversation_analysis" ADD COLUMN "outcome" "conversation_outcome";--> statement-breakpoint
CREATE INDEX "conversation_workspace_created_idx" ON "conversation" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "message_feedback_conversation_idx" ON "message_feedback" USING btree ("conversation_id");