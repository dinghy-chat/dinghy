ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'checkout';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'campaigns';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'analytics';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'week_six';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'week_eight';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'updates';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'quiet';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'lost';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'inviteexpiry';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'seats';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'storage';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'up';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'down';--> statement-breakpoint
ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'undo';--> statement-breakpoint
ALTER TABLE "lifecycle_email" ADD COLUMN "target_id" uuid;--> statement-breakpoint
ALTER TABLE "lifecycle_email" ADD COLUMN "plan" text;--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "last_tip_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "checkout_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "next_usage_check" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "storage_warning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "seat_warning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "product_updates" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "tip_topics" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "subscription_usage_idx" ON "subscription" USING btree ("next_usage_check") WHERE "subscription"."status" in ('active', 'trialing') and "subscription"."read_only_at" is null and not "subscription"."cancel_at_period_end";
--> statement-breakpoint
GRANT UPDATE (last_tip_at, checkout_reminded_at) ON operator TO dinghy_worker;
--> statement-breakpoint
GRANT UPDATE (tip_topics) ON workspace_member TO dinghy_worker;
--> statement-breakpoint
CREATE POLICY worker_invite_reminder ON invite FOR SELECT TO dinghy_worker
  USING (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT (workspace_id, id, email, created_by, expires_at, used_at, revoked_at, mailed) ON invite TO dinghy_worker;
--> statement-breakpoint
GRANT SELECT (workspace_id) ON saved_reply TO dinghy_worker;
--> statement-breakpoint
GRANT SELECT (workspace_id, published_at) ON article TO dinghy_worker;
--> statement-breakpoint
-- A server-wide health signal. The worker already aggregates traffic for all sites.
CREATE FUNCTION site_traffic_reported_since(since timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM site_hour WHERE hour >= since AND visits > 0)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION site_traffic_reported_since(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION site_traffic_reported_since(timestamptz) TO dinghy_worker;
