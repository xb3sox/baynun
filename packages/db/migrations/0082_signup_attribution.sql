CREATE TABLE "signup_attribution" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"organization_id" text,
	"heard_from" text,
	"heard_from_other" text,
	"partner_code" text,
	"utm_source" text,
	"utm_campaign" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "signup_attribution_userId_unique" UNIQUE("user_id"),
	CONSTRAINT "signup_attribution_organizationId_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
ALTER TABLE "signup_attribution" ADD CONSTRAINT "signup_attribution_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_attribution" ADD CONSTRAINT "signup_attribution_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;