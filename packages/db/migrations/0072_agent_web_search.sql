ALTER TABLE "agent" ADD COLUMN "web_search_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "web_search_domains" text[] DEFAULT '{}' NOT NULL;