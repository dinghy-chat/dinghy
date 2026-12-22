ALTER TABLE article ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON article TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON article TO dinghy_app;
--> statement-breakpoint
ALTER TABLE automation ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON automation TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON automation TO dinghy_app;
--> statement-breakpoint
ALTER TABLE audit_entry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_entry TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
-- A row is added and read, and never changed. It goes with its workspace only.
GRANT SELECT, INSERT ON audit_entry TO dinghy_app;
--> statement-breakpoint
-- The worker sends no alert about a long wait outside the business hours.
GRANT SELECT ON automation, business_hours TO dinghy_worker;
--> statement-breakpoint
-- The worker moves it as it sends the replies.
GRANT UPDATE (emailed_seq) ON visitor TO dinghy_worker;
--> statement-breakpoint
-- The worker looks for long waits across workspaces. This names the ones that asked for the alert,
-- so it reads the conversations of no other.
CREATE FUNCTION workspaces_with_wait_alerts()
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.workspace_id FROM automation AS a
    JOIN workspace AS w ON w.id = a.workspace_id
    WHERE a.wait_alert_minutes IS NOT NULL
      AND w.active AND w.deleted_at IS NULL AND w.suspended_at IS NULL
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION workspaces_with_wait_alerts() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION workspaces_with_wait_alerts() TO dinghy_worker;
--> statement-breakpoint
-- A visitor's widget asks nothing new after an upgrade until the team turns it on.
UPDATE widget_settings SET rating = false;
