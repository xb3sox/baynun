CREATE TYPE "public"."challenge_dialect" AS ENUM('najdi', 'hijazi', 'arabizi', 'other');--> statement-breakpoint
CREATE TABLE "challenge_review" (
	"message_id" text PRIMARY KEY NOT NULL,
	"dialect" "challenge_dialect" DEFAULT 'other' NOT NULL,
	"is_wrong" boolean DEFAULT false NOT NULL,
	"has_consent" boolean DEFAULT false NOT NULL,
	"reviewed_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "challenge_review" ADD CONSTRAINT "challenge_review_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_review" ADD CONSTRAINT "challenge_review_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;