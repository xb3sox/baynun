CREATE TABLE "ai_margin_alert" (
	"id" text PRIMARY KEY NOT NULL,
	"period" text NOT NULL,
	"kind" text NOT NULL,
	"workspace_id" text,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_margin_alert_period_kind_workspace_unique" UNIQUE NULLS NOT DISTINCT("period","kind","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "ai_margin_alert" ADD CONSTRAINT "ai_margin_alert_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_margin_alert_workspace_idx" ON "ai_margin_alert" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "ai_cost_event_created_workspace_cost_idx" ON "ai_cost_event" USING btree ("created_at","workspace_id","estimated_cost_usd");