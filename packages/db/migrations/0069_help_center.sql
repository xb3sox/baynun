ALTER TABLE "data_source" ADD COLUMN "article_body" text;--> statement-breakpoint
ALTER TABLE "data_source" ADD COLUMN "public_slug" text;--> statement-breakpoint
ALTER TABLE "data_source" ADD COLUMN "published_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "data_source_workspace_public_slug_idx" ON "data_source" USING btree ("workspace_id","public_slug") WHERE "data_source"."public_slug" is not null;