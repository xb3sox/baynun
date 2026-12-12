CREATE TABLE "trial_redemption" (
	"identity_hash" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"redeemed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trial_redemption" ADD CONSTRAINT "trial_redemption_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trial_redemption_workspace_idx" ON "trial_redemption" USING btree ("workspace_id");