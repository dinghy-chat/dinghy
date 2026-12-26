-- The purge removes up to max_rows rows and returns how many it removed. It ran in one transaction,
-- which took minutes for a large workspace, and the worker's other jobs waited for it. Each call
-- commits by itself now, and a call that finds rows left goes on, so a crash repeats nothing. A
-- release from before this one calls it with no argument.
DROP FUNCTION purge_deleted_workspaces();
--> statement-breakpoint
CREATE FUNCTION purge_deleted_workspaces(max_rows integer DEFAULT 1000)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  -- Every table has an index that starts with workspace_id. Without this, each call of a large purge
  -- reads the table from its start, past all that the calls before it removed.
  SET enable_seqscan = off
  AS $$
    DECLARE
      -- Children first, so no delete takes rows of a later table with it and a call stays small.
      -- The rest of a workspace's tables hold few rows, which go with its own row by cascade.
      parts CONSTANT text[] := ARRAY[
        'import_staged_file', 'imported_file', 'attachment',
        'alert_delivery', 'webhook_delivery', 'event',
        'imported_message', 'imported_participant', 'imported_conversation', 'imported_contact',
        'import_job',
        'draft_change_request', 'draft_reply',
        'outbound_dedupe', 'outbound_message',
        'conversation_read', 'conversation_label', 'reply_address', 'chat_link', 'message',
        'conversation',
        'page_view', 'contact_event', 'ip_block', 'visitor',
        'site_hour', 'audit_entry', 'email_stop',
        'webhook', 'campaign_run', 'campaign', 'api_key_credential', 'api_key', 'invite',
        'stripe_event', 'lifecycle_email', 'subscription', 'workspace_member'
      ];
      target uuid;
      part text;
      gone integer;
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
        -- Held to the end of the call, so nothing can add a row to a table that is already empty.
        FOR UPDATE OF w SKIP LOCKED
      LOOP
        FOREACH part IN ARRAY parts LOOP
          EXECUTE format(
            CASE WHEN part IN ('import_staged_file', 'imported_file', 'attachment') THEN
              -- The worker deletes the stored file, so its key is kept in the same transaction.
              'WITH gone AS (
                 DELETE FROM %1$I WHERE workspace_id = $1 AND ctid = ANY (ARRAY(
                   SELECT ctid FROM %1$I WHERE workspace_id = $1 LIMIT $2))
                 RETURNING storage_key)
               INSERT INTO storage_deletion (workspace_id, storage_key)
                 SELECT $1, storage_key FROM gone'
            ELSE
              'DELETE FROM %1$I WHERE workspace_id = $1 AND ctid = ANY (ARRAY(
                 SELECT ctid FROM %1$I WHERE workspace_id = $1 LIMIT $2))'
            END, part) USING target, max_rows - removed;
          GET DIAGNOSTICS gone = ROW_COUNT;
          removed := removed + gone;
          IF removed >= max_rows THEN
            RETURN removed;
          END IF;
        END LOOP;
        IF NOT EXISTS (SELECT 1 FROM storage_deletion WHERE workspace_id = target) THEN
          DELETE FROM workspace WHERE id = target;
        END IF;
      END LOOP;
      RETURN removed;
    END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_deleted_workspaces(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_deleted_workspaces(integer) TO dinghy_worker;
