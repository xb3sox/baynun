CREATE TYPE "public"."automation_event_status" AS ENUM('pending', 'processing', 'failed');--> statement-breakpoint
CREATE TYPE "public"."automation_event_type" AS ENUM('conversation_created', 'message_received', 'conversation_updated');--> statement-breakpoint
CREATE TYPE "public"."automation_run_status" AS ENUM('succeeded', 'partial', 'failed');--> statement-breakpoint
CREATE TABLE "automation_event" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"message_id" text,
	"event" "automation_event_type" NOT NULL,
	"rule_chain" text[] DEFAULT '{}'::text[] NOT NULL,
	"root_event_id" text,
	"tx_id" bigint DEFAULT txid_current() NOT NULL,
	"status" "automation_event_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"event" "automation_event_type" NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actions" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rule_id_workspace_unique" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "automation_rule_run" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"event_id" text NOT NULL,
	"root_event_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"event" "automation_event_type" NOT NULL,
	"status" "automation_run_status" NOT NULL,
	"results" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbox_macro" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"actions" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_event" ADD CONSTRAINT "automation_event_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_event" ADD CONSTRAINT "automation_event_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_event" ADD CONSTRAINT "automation_event_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule_run" ADD CONSTRAINT "automation_rule_run_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule_run" ADD CONSTRAINT "automation_rule_run_rule_workspace_fk" FOREIGN KEY ("rule_id","workspace_id") REFERENCES "public"."automation_rule"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule_run" ADD CONSTRAINT "automation_rule_run_conversation_workspace_fk" FOREIGN KEY ("conversation_id","workspace_id") REFERENCES "public"."conversation"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_macro" ADD CONSTRAINT "inbox_macro_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_macro" ADD CONSTRAINT "inbox_macro_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_event_due_idx" ON "automation_event" USING btree ("next_attempt_at") WHERE "automation_event"."status" in ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "automation_event_workspace_idx" ON "automation_event" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "automation_event_conversation_idx" ON "automation_event" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "automation_event_message_idx" ON "automation_event" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_event_coalesce_idx" ON "automation_event" USING btree ("conversation_id","tx_id","rule_chain") WHERE "automation_event"."message_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_rule_workspace_name_idx" ON "automation_rule" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "automation_rule_workspace_event_idx" ON "automation_rule" USING btree ("workspace_id","event") WHERE "automation_rule"."enabled";--> statement-breakpoint
CREATE UNIQUE INDEX "automation_rule_run_rule_root_idx" ON "automation_rule_run" USING btree ("rule_id","root_event_id");--> statement-breakpoint
CREATE INDEX "automation_rule_run_rule_created_idx" ON "automation_rule_run" USING btree ("rule_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_rule_run_workspace_idx" ON "automation_rule_run" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "automation_rule_run_created_idx" ON "automation_rule_run" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "automation_rule_run_conversation_idx" ON "automation_rule_run" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_macro_workspace_name_idx" ON "inbox_macro" USING btree ("workspace_id","name");--> statement-breakpoint
-- Hand-written (not expressible in drizzle): inbox automation event capture
-- (issue #479). One function queues an event while the workspace has an
-- enabled rule for it; the worker sets `wasil.automation_chain` and
-- `wasil.automation_root` (transaction local) before a rule's actions, so
-- events those actions cause name the rule and the change that started the
-- run (loop guard: a rule runs once per root change). Conversation events
-- coalesce per transaction (unique index), so one change touching several
-- fields runs the rules once. A workspace being deleted (team or member
-- cascades updating its conversations) queues nothing.
CREATE OR REPLACE FUNCTION "public"."automation_enqueue_event"(
	p_workspace_id text,
	p_conversation_id text,
	p_message_id text,
	p_event "public"."automation_event_type"
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF p_workspace_id IS NULL OR NOT EXISTS (
		SELECT 1 FROM "public"."automation_rule" r
		WHERE r."workspace_id" = p_workspace_id
			AND r."event" = p_event
			AND r."enabled"
	) OR NOT EXISTS (
		SELECT 1 FROM "public"."organization" o WHERE o."id" = p_workspace_id
	) THEN
		RETURN;
	END IF;
	INSERT INTO "public"."automation_event"
		("workspace_id", "conversation_id", "message_id", "event", "rule_chain",
			"root_event_id")
	VALUES (
		p_workspace_id,
		p_conversation_id,
		p_message_id,
		p_event,
		coalesce(
			string_to_array(
				nullif(current_setting('wasil.automation_chain', true), ''),
				','
			),
			'{}'::text[]
		),
		nullif(current_setting('wasil.automation_root', true), '')
	)
	ON CONFLICT ("conversation_id", "tx_id", "rule_chain")
		WHERE "message_id" IS NULL
	DO NOTHING;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."automation_conversation_event"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM "public"."automation_enqueue_event"(
		NEW."workspace_id",
		NEW."id",
		NULL,
		(CASE WHEN TG_OP = 'INSERT' THEN 'conversation_created'
			ELSE 'conversation_updated' END)::"public"."automation_event_type"
	);
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."automation_message_event"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM "public"."automation_enqueue_event"(
		(SELECT c."workspace_id" FROM "public"."conversation" c
			WHERE c."id" = NEW."conversation_id"),
		NEW."conversation_id",
		NEW."id",
		'message_received'::"public"."automation_event_type"
	);
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."automation_label_event"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM "public"."automation_enqueue_event"(
		NEW."workspace_id",
		NEW."conversation_id",
		NULL,
		'conversation_updated'::"public"."automation_event_type"
	);
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "automation_conversation_created"
AFTER INSERT ON "public"."conversation"
FOR EACH ROW
EXECUTE FUNCTION "public"."automation_conversation_event"();--> statement-breakpoint
CREATE TRIGGER "automation_conversation_updated"
AFTER UPDATE OF "status", "priority", "assigned_user_id", "team_id"
ON "public"."conversation"
FOR EACH ROW
WHEN (
	OLD."status" IS DISTINCT FROM NEW."status"
	OR OLD."priority" IS DISTINCT FROM NEW."priority"
	OR OLD."assigned_user_id" IS DISTINCT FROM NEW."assigned_user_id"
	OR OLD."team_id" IS DISTINCT FROM NEW."team_id"
)
EXECUTE FUNCTION "public"."automation_conversation_event"();--> statement-breakpoint
CREATE TRIGGER "automation_message_received"
AFTER INSERT ON "public"."message"
FOR EACH ROW
WHEN (NEW."sender_type" = 'visitor')
EXECUTE FUNCTION "public"."automation_message_event"();--> statement-breakpoint
CREATE TRIGGER "automation_label_added"
AFTER INSERT ON "public"."conversation_label"
FOR EACH ROW
EXECUTE FUNCTION "public"."automation_label_event"();
