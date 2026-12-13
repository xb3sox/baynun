CREATE TABLE "custom_status" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'primary' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "custom_status_id_workspace_unique" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "parent_conversation_id" text;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "merged_into_id" text;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "merged_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "custom_status_id" text;--> statement-breakpoint
ALTER TABLE "custom_status" ADD CONSTRAINT "custom_status_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_status_workspace_name_idx" ON "custom_status" USING btree ("workspace_id","name");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_parent_conversation_id_conversation_id_fk" FOREIGN KEY ("parent_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_merged_into_id_conversation_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_custom_status_id_custom_status_id_fk" FOREIGN KEY ("custom_status_id") REFERENCES "public"."custom_status"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_workspace_custom_status_last_msg_idx" ON "conversation" USING btree ("workspace_id","custom_status_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversation_parent_idx" ON "conversation" USING btree ("parent_conversation_id");--> statement-breakpoint
CREATE INDEX "conversation_merged_into_idx" ON "conversation" USING btree ("merged_into_id");--> statement-breakpoint
CREATE INDEX "conversation_custom_status_idx" ON "conversation" USING btree ("custom_status_id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_not_own_parent_check" CHECK ("conversation"."parent_conversation_id" <> "conversation"."id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_not_merged_into_self_check" CHECK ("conversation"."merged_into_id" <> "conversation"."id");--> statement-breakpoint
-- Hand-written (not expressible in drizzle): a conversation's parent, merge
-- target and custom status must belong to the same workspace; deleting the
-- referenced row clears only that column.
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_parent_workspace_fk" FOREIGN KEY ("parent_conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE SET NULL ("parent_conversation_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_merged_into_workspace_fk" FOREIGN KEY ("merged_into_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE SET NULL ("merged_into_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_custom_status_workspace_fk" FOREIGN KEY ("custom_status_id","workspace_id") REFERENCES "public"."custom_status"("id","workspace_id") ON DELETE SET NULL ("custom_status_id") ON UPDATE no action;
