ALTER TYPE "public"."alert_channel" ADD VALUE 'wait_push';--> statement-breakpoint
ALTER TYPE "public"."alert_channel" ADD VALUE 'wait_email';--> statement-breakpoint
ALTER TYPE "public"."visitor_locale" ADD VALUE 'de';--> statement-breakpoint
ALTER TYPE "public"."visitor_locale" ADD VALUE 'pt';--> statement-breakpoint
ALTER TYPE "public"."widget_language" ADD VALUE 'de';--> statement-breakpoint
ALTER TYPE "public"."widget_language" ADD VALUE 'pt';--> statement-breakpoint
CREATE TABLE "article" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"published_at" timestamp with time zone,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, title), 'A') || setweight(to_tsvector('simple'::regconfig, body), 'B')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "article_title_length" CHECK (char_length("article"."title") between 1 and 120),
	CONSTRAINT "article_body_length" CHECK (char_length("article"."body") between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "audit_entry" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"event" text NOT NULL,
	"operator_id" uuid,
	"api_key_id" uuid,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_entry_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "automation" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"assign_in_turn" boolean DEFAULT false NOT NULL,
	"page_labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"wait_alert_minutes" smallint,
	"wait_alert_since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_wait_alert_minutes" CHECK ("automation"."wait_alert_minutes" in (5, 10, 15, 30, 60, 120, 240))
);
--> statement-breakpoint
ALTER TABLE "visitor" ADD COLUMN "emailed_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "widget_settings" ADD COLUMN "rating" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "email_inbox_token" text;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "last_turn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_entry_list_idx" ON "audit_entry" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "message_rating_idx" ON "message" USING btree ("workspace_id","conversation_id","seq") WHERE "message"."metadata" ? 'rating';