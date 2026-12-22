CREATE TYPE "public"."alert_scope" AS ENUM('all', 'mine', 'mentions');--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "alert_scope" "alert_scope" DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "alert_pause_away" boolean DEFAULT false NOT NULL;