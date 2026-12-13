ALTER TABLE "payment_attempt" ADD COLUMN "provider_invoice_url" text;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD COLUMN "renews_subscription_id" text;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_renews_subscription_id_subscription_id_fk" FOREIGN KEY ("renews_subscription_id") REFERENCES "public"."subscription"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_renewsSubscriptionId_unique" UNIQUE("renews_subscription_id");