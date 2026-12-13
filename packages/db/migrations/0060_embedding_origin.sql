ALTER TABLE "data_source" ADD COLUMN "embedding_provider" text;--> statement-breakpoint
ALTER TABLE "data_source" ADD COLUMN "embedding_endpoint" text;--> statement-breakpoint
-- Backfill (issue #199): lexical vectors only come from the offline embedder,
-- and OpenAI's model names get the default endpoint, api.openai.com. Any
-- other name came from an endpoint nobody recorded: it stays null (unknown)
-- and is refused until re-embedded. See
-- docs/runbooks/embedding-dimension-migration.md ("Origins after upgrade").
UPDATE "data_source" SET "embedding_provider" = 'offline' WHERE "embedding_model" = 'deterministic-test-1536';--> statement-breakpoint
UPDATE "data_source" SET "embedding_provider" = 'openai', "embedding_endpoint" = 'api.openai.com' WHERE "embedding_model" IN ('text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002');
