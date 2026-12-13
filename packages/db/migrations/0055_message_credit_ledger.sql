CREATE TABLE "message_credit" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"credits" integer NOT NULL,
	"source" text DEFAULT 'top_up' NOT NULL,
	"variant_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"attempt_id" text,
	"granted_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "message_credit_provider_providerPaymentId_unique" UNIQUE("provider","provider_payment_id"),
	CONSTRAINT "message_credit_credits_positive" CHECK ("message_credit"."credits" > 0)
);
--> statement-breakpoint
CREATE INDEX "message_credit_workspace_expires_idx" ON "message_credit" USING btree ("workspace_id","expires_at");