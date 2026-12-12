ALTER TABLE "member" ADD COLUMN "weekly_report_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "weekly_report_locale" text;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "weekly_report_week" timestamp;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "weekly_report_retry_at" timestamp;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "weekly_report_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_weekly_report_locale_check" CHECK ("member"."weekly_report_locale" is null or "member"."weekly_report_locale" in ('ar', 'en'));