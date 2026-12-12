CREATE TABLE "founding_seat" (
	"seat" integer PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"plan_id" text NOT NULL,
	"attempt_id" text,
	"reserved_at" timestamp DEFAULT now() NOT NULL,
	"starts_at" timestamp,
	"ends_at" timestamp,
	CONSTRAINT "founding_seat_workspaceId_unique" UNIQUE("workspace_id"),
	CONSTRAINT "founding_seat_number" CHECK ("founding_seat"."seat" between 1 and 50),
	CONSTRAINT "founding_seat_window" CHECK (("founding_seat"."starts_at" is null) = ("founding_seat"."ends_at" is null))
);
--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD COLUMN "founding" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "founding_seat" ADD CONSTRAINT "founding_seat_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;