CREATE TABLE "waitlist_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"store_url" text NOT NULL,
	"platform" text NOT NULL,
	"heard_from" text,
	"partner_code" text,
	"utm_source" text,
	"utm_campaign" text,
	"locale" text NOT NULL,
	"consented_at" timestamp NOT NULL,
	"confirm_sent_at" timestamp,
	"confirmed_at" timestamp,
	"invited_at" timestamp,
	"launch_emailed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_entry_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE INDEX "waitlist_entry_created_at_idx" ON "waitlist_entry" USING btree ("created_at");