ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'first_payment';--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "trial_workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "trial_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "first_paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_emails_wait_until" timestamp with time zone;--> statement-breakpoint
-- Every workspace that is on already paid, as there was no trial.
UPDATE subscription SET first_paid_at = paid_at WHERE paid_at IS NOT NULL;
--> statement-breakpoint
GRANT UPDATE (trial_started_at) ON operator TO dinghy_worker;
--> statement-breakpoint
-- The worker sends nothing to visitors or webhooks for a workspace that is suspended or closed.
GRANT EXECUTE ON FUNCTION workspace_access(uuid) TO dinghy_worker;
