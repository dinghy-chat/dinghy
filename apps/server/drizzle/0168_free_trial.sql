ALTER TYPE "public"."lifecycle_email_kind" ADD VALUE 'first_payment';--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "trial_workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "trial_moved_from" uuid;--> statement-breakpoint
ALTER TABLE "operator" ADD COLUMN "trial_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "first_paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_emails_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_emails_reset_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "trial_emails_wait_until" timestamp with time zone;--> statement-breakpoint
-- Every workspace that is on already paid, as there was no trial.
UPDATE subscription SET first_paid_at = paid_at WHERE paid_at IS NOT NULL;
--> statement-breakpoint
-- The trial is for new accounts, so the owners of those workspaces get none.
UPDATE operator SET trial_closed_at = now() WHERE id IN (
  SELECT member.operator_id FROM workspace_member AS member
  JOIN subscription ON subscription.workspace_id = member.workspace_id
  WHERE member.role = 'owner' AND subscription.paid_at IS NOT NULL
);
--> statement-breakpoint
GRANT UPDATE (trial_closed_at) ON operator TO dinghy_worker;
--> statement-breakpoint
-- The worker sends nothing to visitors or webhooks for a workspace that is suspended or closed.
GRANT EXECUTE ON FUNCTION workspace_access(uuid) TO dinghy_worker;
