ALTER TABLE "organization" ADD COLUMN "region" text DEFAULT 'ksa' NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_region_check" CHECK ("organization"."region" in ('ksa', 'eu', 'us'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."organization_region_reject_change"()
RETURNS TRIGGER AS $$
BEGIN
  -- An organisation's data region is set at signup and fixed afterwards (#659).
  RAISE EXCEPTION 'organization region is fixed after creation'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "organization_region_fixed"
BEFORE UPDATE OF "region" ON "public"."organization"
FOR EACH ROW
WHEN (OLD."region" IS DISTINCT FROM NEW."region")
EXECUTE FUNCTION "public"."organization_region_reject_change"();
