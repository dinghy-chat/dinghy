CREATE TABLE "sender_address" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"created_by" uuid NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"shipmail_domain_id" text,
	"records" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sender_address_domain_key" UNIQUE("domain"),
	CONSTRAINT "sender_address_status" CHECK ("sender_address"."status" in ('waiting', 'ready', 'broken'))
);
--> statement-breakpoint
ALTER TABLE "alert_delivery" ADD COLUMN "from_own_address" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_delivery" ADD COLUMN "bounced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alert_delivery" ADD COLUMN "complained_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "emails_restricted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sender_address" ADD CONSTRAINT "sender_address_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_address" ADD CONSTRAINT "sender_address_created_by_operator_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."operator"("id") ON DELETE no action ON UPDATE no action;