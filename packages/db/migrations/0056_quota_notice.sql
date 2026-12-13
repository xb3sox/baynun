CREATE TABLE "quota_notice" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"period" text NOT NULL,
	"threshold" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "quota_notice_workspaceId_period_threshold_unique" UNIQUE("workspace_id","period","threshold")
);
