ALTER TABLE "operator" ADD COLUMN "has_created_workspace" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "reported_source" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "source_detail" text;
--> statement-breakpoint
-- Owners from before the question shipped already finished onboarding.
UPDATE operator o SET has_created_workspace = true
WHERE EXISTS (SELECT FROM workspace_member m WHERE m.operator_id = o.id AND m.role = 'owner');
