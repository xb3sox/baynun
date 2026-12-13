CREATE TYPE "public"."ingestion_job_type" AS ENUM('crawl', 'file', 'inline', 'migrate');--> statement-breakpoint
CREATE TABLE "embedding_migration_stage" (
	"job_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	"embedding" vector(1536) NOT NULL,
	CONSTRAINT "embedding_migration_stage_job_id_chunk_id_pk" PRIMARY KEY("job_id","chunk_id")
);
--> statement-breakpoint
ALTER TABLE "ingestion_job" ALTER COLUMN "source_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ingestion_job" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "ingestion_job" ADD COLUMN "type" "ingestion_job_type" DEFAULT 'file' NOT NULL;--> statement-breakpoint
ALTER TABLE "ingestion_job" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "embedding_migration_stage" ADD CONSTRAINT "embedding_migration_stage_job_id_ingestion_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ingestion_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_migration_stage" ADD CONSTRAINT "embedding_migration_stage_chunk_id_document_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."document_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingestion_job" ADD CONSTRAINT "ingestion_job_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
UPDATE "ingestion_job" AS j SET "type" = 'crawl' FROM "data_source" AS s WHERE s."id" = j."source_id" AND s."type" = 'url' AND s."storage_path" IS NULL AND s."metadata" ? 'seedUrl';--> statement-breakpoint
-- Keep the oldest active job per source; fail any duplicate so the unique index can build.
UPDATE "ingestion_job" AS j SET "status" = 'failed', "completed_at" = (clock_timestamp() AT TIME ZONE 'utc'), "heartbeat_at" = NULL, "error_message" = 'Superseded duplicate active job' WHERE j."status" IN ('queued', 'processing') AND EXISTS (SELECT 1 FROM "ingestion_job" AS o WHERE o."source_id" = j."source_id" AND o."status" IN ('queued', 'processing') AND (o."created_at", o."id") < (j."created_at", j."id"));--> statement-breakpoint
CREATE UNIQUE INDEX "ingestion_job_one_active_per_source_idx" ON "ingestion_job" USING btree ("source_id") WHERE "ingestion_job"."status" in ('queued', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "ingestion_job_one_active_migrate_per_agent_idx" ON "ingestion_job" USING btree ("agent_id") WHERE "ingestion_job"."type" = 'migrate' and "ingestion_job"."status" in ('queued', 'processing');