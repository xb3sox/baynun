CREATE TABLE "contact_memory" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"happened" text NOT NULL,
	"why" text NOT NULL,
	"next_step" text NOT NULL,
	"model" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversation_analysis" ADD COLUMN "memory_forgotten" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_memory" ADD CONSTRAINT "contact_memory_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_memory" ADD CONSTRAINT "contact_memory_contact_workspace_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contact"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_memory" ADD CONSTRAINT "contact_memory_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_memory_conversation_idx" ON "contact_memory" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "contact_memory_workspace_contact_updated_idx" ON "contact_memory" USING btree ("workspace_id","contact_id","updated_at");--> statement-breakpoint
CREATE INDEX "contact_memory_contact_idx" ON "contact_memory" USING btree ("contact_id");