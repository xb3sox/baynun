CREATE TYPE "public"."cancel_outcome" AS ENUM('canceled', 'downgraded', 'portal_pending');--> statement-breakpoint
CREATE TYPE "public"."cancel_reason" AS ENUM('price', 'not_enough_value', 'missing_feature', 'switching_tool', 'other');--> statement-breakpoint
CREATE TABLE "billing_email_opt_out" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"topic" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "billing_email_opt_out_userId_topic_unique" UNIQUE("user_id","topic")
);
--> statement-breakpoint
CREATE TABLE "subscription_cancellation" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"subscription_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"reason" "cancel_reason" NOT NULL,
	"details" text,
	"outcome" "cancel_outcome" NOT NULL,
	"downgrade_variant_id" text,
	"locale" text NOT NULL,
	"period_ends_at" timestamp NOT NULL,
	"win_back_at" timestamp,
	"win_back_result" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_cancellation_subscriptionId_unique" UNIQUE("subscription_id"),
	CONSTRAINT "subscription_cancellation_details_length" CHECK ("subscription_cancellation"."details" is null or char_length("subscription_cancellation"."details") <= 500)
);
--> statement-breakpoint
ALTER TABLE "billing_email_opt_out" ADD CONSTRAINT "billing_email_opt_out_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_cancellation" ADD CONSTRAINT "subscription_cancellation_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_cancellation_workspace_idx" ON "subscription_cancellation" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "subscription_cancellation_win_back_idx" ON "subscription_cancellation" USING btree ("outcome","created_at");