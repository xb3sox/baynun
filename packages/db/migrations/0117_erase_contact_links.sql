ALTER TABLE "unresolved_inquiry" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "outbox_event" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "tool_invocation" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "unresolved_inquiry" ADD CONSTRAINT "unresolved_inquiry_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_event" ADD CONSTRAINT "outbox_event_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocation" ADD CONSTRAINT "tool_invocation_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "unresolved_inquiry_contact_idx" ON "unresolved_inquiry" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "notification_contact_idx" ON "notification" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "outbox_event_contact_idx" ON "outbox_event" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "tool_invocation_contact_idx" ON "tool_invocation" USING btree ("contact_id");