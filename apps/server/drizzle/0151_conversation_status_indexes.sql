-- The drops go first, to take the table's strongest lock at once. Builds first would take a weaker lock
-- and raise it later, which deadlocks with a send that has read its conversation and then updates it.
DROP INDEX "conversation_list_idx";--> statement-breakpoint
DROP INDEX "conversation_assignee_list_idx";--> statement-breakpoint
DROP INDEX "imported_contact_email_idx";--> statement-breakpoint
CREATE INDEX "conversation_open_idx" ON "conversation" USING btree ("workspace_id","updated_at","id") WHERE "conversation"."status" = 'open';--> statement-breakpoint
CREATE INDEX "conversation_closed_idx" ON "conversation" USING btree ("workspace_id","updated_at","id") WHERE "conversation"."status" = 'closed';--> statement-breakpoint
CREATE INDEX "conversation_open_assignee_idx" ON "conversation" USING btree ("workspace_id","assignee_operator_id","updated_at","id") WHERE "conversation"."status" = 'open';--> statement-breakpoint
CREATE INDEX "conversation_closed_assignee_idx" ON "conversation" USING btree ("workspace_id","assignee_operator_id","updated_at","id") WHERE "conversation"."status" = 'closed';--> statement-breakpoint
CREATE INDEX "imported_contact_lowercase_email_idx" ON "imported_contact" USING btree ("workspace_id","email");
