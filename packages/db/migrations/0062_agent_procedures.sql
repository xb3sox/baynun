ALTER TABLE "agent_version" ADD COLUMN "procedures" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "metadata" jsonb;