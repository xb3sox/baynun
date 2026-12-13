CREATE TABLE "agent_widget_embed" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"origin" text NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_widget_embed" ADD CONSTRAINT "agent_widget_embed_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;