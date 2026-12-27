-- A team cannot answer a waiting visitor once its workspace becomes read-only.
CREATE OR REPLACE FUNCTION workspaces_with_wait_alerts()
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.workspace_id FROM automation AS a
    WHERE a.wait_alert_minutes IS NOT NULL
      AND workspace_access(a.workspace_id) = 'active'
  $$;
--> statement-breakpoint
-- The unique index on (workspace_id, author_api_key_id, client_id) covers key deletion.
DROP INDEX "outbound_message_api_key_idx";
-- New queries omit subscription.notice. Leave the nullable column for older billing processes
-- during rolling upgrades. A later migration can drop it after those processes have stopped.
