ALTER TABLE "voice_number" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verification_method" text;--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verification_code_hash" text;--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verification_sent_at" timestamp;--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verification_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "voice_number" ADD COLUMN "verification_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Numbers connected before #751 never proved ownership: back to pending,
-- already expired, so the next claim frees them.
UPDATE "voice_number" SET "status" = 'pending', "verification_expires_at" = now() WHERE "verified_at" IS NULL;
