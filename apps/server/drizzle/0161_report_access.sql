-- Existing installations keep their old behavior. Only chat setup enables new installations.
INSERT INTO telemetry (workspace_id)
  SELECT id FROM workspace WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1;
--> statement-breakpoint
ALTER TABLE telemetry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON telemetry TO dinghy_app
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT, INSERT (workspace_id, enabled), UPDATE (enabled, next_attempt_at) ON telemetry TO dinghy_app;
--> statement-breakpoint
-- As with other job queues, the worker can find due work without reading tenant data.
CREATE POLICY due_report ON telemetry FOR SELECT TO dinghy_worker
  USING (enabled AND next_attempt_at <= now());
--> statement-breakpoint
GRANT SELECT (workspace_id, enabled, next_attempt_at) ON telemetry TO dinghy_worker;
--> statement-breakpoint
ALTER TABLE installation_report ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY receive ON installation_report FOR INSERT TO dinghy_app WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT (installation_id, usage) ON installation_report TO dinghy_app;
--> statement-breakpoint
CREATE POLICY expire ON installation_report TO dinghy_worker USING (true);
--> statement-breakpoint
GRANT SELECT (day), DELETE ON installation_report TO dinghy_worker;
