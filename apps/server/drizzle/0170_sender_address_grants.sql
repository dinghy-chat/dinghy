ALTER TABLE sender_address ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON sender_address TO dinghy_app
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
-- The worker compares every sender address with Shipmail's list.
CREATE POLICY worker_senders ON sender_address TO dinghy_worker USING (true) WITH CHECK (true);
--> statement-breakpoint
-- No insert: a new one goes through claim_sender_domain.
GRANT SELECT, UPDATE, DELETE ON sender_address TO dinghy_app, dinghy_worker;
--> statement-breakpoint
-- Shipmail's events about bounces and spam reports, which the app receives.
GRANT SELECT (id, recipient_hash, from_own_address, bounced_at, complained_at),
  UPDATE (bounced_at, complained_at) ON alert_delivery TO dinghy_app;
--> statement-breakpoint
-- Starts the setup of a sender address, and says how it went:
--   claimed: the workspace has the row, without Shipmail's domain yet
--   exists: the workspace has a sender address already
--   taken: another workspace proved the domain, or is setting it up right now
-- Anyone may ask for a domain that nobody proved, so the last one who asks gets it. Shipmail then
-- makes a new key, and the DNS records of the one before prove nothing.
CREATE FUNCTION claim_sender_domain(
  target_workspace uuid, target_operator uuid, target_address text, target_name text,
  target_domain text
)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      -- Longer than all the calls to Shipmail take. An older row belongs to a server that stopped.
      abandoned CONSTANT timestamptz := now() - interval '3 minutes';
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('sender_domain:' || target_domain, 0));
      DELETE FROM sender_address
        WHERE shipmail_domain_id IS NULL AND created_at < abandoned
          AND (workspace_id = target_workspace OR domain = target_domain);
      IF EXISTS (SELECT 1 FROM sender_address WHERE workspace_id = target_workspace) THEN
        RETURN 'exists';
      END IF;
      IF EXISTS (
        SELECT 1 FROM sender_address
        WHERE domain = target_domain AND (status <> 'waiting' OR shipmail_domain_id IS NULL)
      ) THEN
        RETURN 'taken';
      END IF;
      DELETE FROM sender_address WHERE domain = target_domain;
      INSERT INTO sender_address (workspace_id, created_by, address, name, domain)
        VALUES (target_workspace, target_operator, target_address, target_name, target_domain)
        ON CONFLICT (workspace_id) DO NOTHING;
      RETURN CASE WHEN FOUND THEN 'claimed' ELSE 'exists' END;
    END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION claim_sender_domain(uuid, uuid, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION claim_sender_domain(uuid, uuid, text, text, text) TO dinghy_app;
--> statement-breakpoint
-- As before, with the sender address: Shipmail must drop its domain first, or the name stays taken
-- there. An outage of 3 days must not keep the data, so the purge waits no longer.
CREATE OR REPLACE FUNCTION purge_deleted_workspaces(max_rows integer DEFAULT 1000)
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
        'import_staged_file', 'imported_file', 'attachment', 'help_image',
        -- The articles before their collections, which they name.
        'article', 'help_collection',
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
            CASE WHEN part IN ('import_staged_file', 'imported_file', 'attachment', 'help_image') THEN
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
        IF NOT EXISTS (SELECT 1 FROM storage_deletion WHERE workspace_id = target)
          AND NOT EXISTS (
            SELECT 1 FROM sender_address AS a JOIN workspace AS w ON w.id = a.workspace_id
            WHERE a.workspace_id = target AND a.shipmail_domain_id IS NOT NULL
              AND w.deleted_at > now() - interval '3 days'
          )
        THEN
          DELETE FROM workspace WHERE id = target;
        END IF;
      END LOOP;
      RETURN removed;
    END
  $$;
