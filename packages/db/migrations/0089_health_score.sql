CREATE TABLE "health_digest" (
	"id" text PRIMARY KEY NOT NULL,
	"period" text NOT NULL,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "health_digest_period_unique" UNIQUE("period")
);
