ALTER TABLE import_staged_file ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_staged_file TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON import_staged_file TO dinghy_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON import_staged_file TO dinghy_worker;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION workspaces_with_old_images(cutoff timestamptz, max_rows integer)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT found.workspace_id FROM (
      (SELECT a.workspace_id FROM attachment AS a WHERE a.created_at < cutoff LIMIT max_rows)
      UNION
      (SELECT f.workspace_id FROM imported_file AS f WHERE f.created_at < cutoff LIMIT max_rows)
      UNION
      (SELECT s.workspace_id FROM import_staged_file AS s WHERE s.created_at < cutoff LIMIT max_rows)
    ) AS found
    LIMIT max_rows
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION purge_deleted_workspaces()
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      target uuid;
      removed integer := 0;
    BEGIN
      FOR target IN
        SELECT w.id FROM workspace AS w
        WHERE w.deleted_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM subscription AS s
            WHERE s.workspace_id = w.id AND s.billing_cleared_at IS NULL
          )
          -- The deletion email needs the owners, so the purge waits while it retries. A mail
          -- server that stays down for 3 days must not keep the data, so it waits no longer.
          AND NOT EXISTS (
            SELECT 1 FROM lifecycle_email AS e
            WHERE e.workspace_id = w.id AND e.kind = 'deleted' AND e.sent_at IS NULL
              AND e.due_at > now() - interval '3 days'
          )
        FOR UPDATE OF w SKIP LOCKED
      LOOP
        INSERT INTO storage_deletion (workspace_id, storage_key)
          SELECT workspace_id, storage_key FROM attachment WHERE workspace_id = target;
        INSERT INTO storage_deletion (workspace_id, storage_key)
          SELECT workspace_id, storage_key FROM imported_file WHERE workspace_id = target;
        INSERT INTO storage_deletion (workspace_id, storage_key)
          SELECT workspace_id, storage_key FROM import_staged_file WHERE workspace_id = target;
        DELETE FROM import_staged_file WHERE workspace_id = target;
        DELETE FROM imported_file WHERE workspace_id = target;
        DELETE FROM imported_message WHERE workspace_id = target;
        DELETE FROM imported_participant WHERE workspace_id = target;
        DELETE FROM imported_conversation WHERE workspace_id = target;
        DELETE FROM imported_contact WHERE workspace_id = target;
        DELETE FROM import_job WHERE workspace_id = target;
        DELETE FROM alert_delivery WHERE workspace_id = target;
        DELETE FROM webhook_delivery WHERE workspace_id = target;
        DELETE FROM webhook WHERE workspace_id = target;
        DELETE FROM draft_reply WHERE workspace_id = target;
        DELETE FROM attachment WHERE workspace_id = target;
        DELETE FROM message WHERE workspace_id = target;
        -- A conversation names the key that handed it off, so it goes before the keys.
        DELETE FROM conversation WHERE workspace_id = target;
        DELETE FROM api_key_credential WHERE workspace_id = target;
        DELETE FROM api_key WHERE workspace_id = target;
        DELETE FROM ip_block WHERE workspace_id = target;
        DELETE FROM email_stop WHERE workspace_id = target;
        DELETE FROM invite WHERE workspace_id = target;
        DELETE FROM event WHERE workspace_id = target;
        DELETE FROM visitor WHERE workspace_id = target;
        DELETE FROM stripe_event WHERE workspace_id = target;
        DELETE FROM lifecycle_email WHERE workspace_id = target;
        DELETE FROM subscription WHERE workspace_id = target;
        DELETE FROM workspace_member WHERE workspace_id = target;
        IF NOT EXISTS (SELECT 1 FROM storage_deletion WHERE workspace_id = target) THEN
          DELETE FROM workspace WHERE id = target;
          removed := removed + 1;
        END IF;
      END LOOP;
      RETURN removed;
    END
  $$;
