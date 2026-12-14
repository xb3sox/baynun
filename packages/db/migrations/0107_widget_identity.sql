CREATE TABLE "widget_identity_secret" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"secret_encrypted" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"rotated_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "widget_identity_secret" ADD CONSTRAINT "widget_identity_secret_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_workspace_external_id_idx" ON "contact" USING btree ("workspace_id","external_id") WHERE "contact"."external_id" IS NOT NULL;