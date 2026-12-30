ALTER TABLE help_center ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_center TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_collection ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_collection TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_redirect ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_redirect TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_image ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_image TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE article_vote ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON article_vote TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_miss ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_miss TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_old_page ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_old_page TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
ALTER TABLE help_deleted ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON help_deleted TO dinghy_app, dinghy_worker
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON help_deleted, help_center, help_collection, help_redirect, help_image, article_vote, help_miss, help_old_page TO dinghy_app;
--> statement-breakpoint
-- For what a workspace on Dinghy Cloud stores.
GRANT SELECT (workspace_id, byte_size) ON help_image TO dinghy_worker;
--> statement-breakpoint
-- The articles so far are in one language: the one the team set for its widget, or English.
UPDATE article AS a SET locale = s.language::text
  FROM widget_settings AS s
  WHERE s.workspace_id = a.workspace_id AND s.language::text NOT IN ('visitor', 'en');
--> statement-breakpoint
-- A visitor's request names only the domain or the name in the default address.
CREATE FUNCTION help_center_at(target_slug text, target_hostname text)
  RETURNS TABLE (workspace_id uuid, folder_url text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.workspace_id, c.folder_url FROM help_center AS c
    WHERE c.slug = target_slug
      OR (c.hostname = target_hostname AND c.hostname_verified_at IS NOT NULL)
    LIMIT 1
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION help_center_at(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION help_center_at(text, text) TO dinghy_app;
--> statement-breakpoint
-- The workspaces that asked for a domain nobody proved yet. DNS then says whose it is.
CREATE FUNCTION help_center_claims(target_hostname text, max_rows integer)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.workspace_id FROM help_center AS c
    WHERE c.hostname = target_hostname AND c.hostname_verified_at IS NULL
    ORDER BY c.updated_at DESC
    LIMIT max_rows
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION help_center_claims(text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION help_center_claims(text, integer) TO dinghy_app;
--> statement-breakpoint
-- Gives a workspace the domain it proved. A TXT record names one workspace, so it also takes the domain
-- from the one that had it. True when the workspace now has it.
CREATE FUNCTION verify_help_hostname(
  target_workspace uuid, target_hostname text, may_take_over boolean
)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('help_hostname:' || target_hostname, 0));
      IF EXISTS (
        SELECT 1 FROM help_center
        WHERE hostname = target_hostname AND hostname_verified_at IS NOT NULL
          AND workspace_id <> target_workspace
      ) THEN
        IF NOT may_take_over THEN
          RETURN false;
        END IF;
        UPDATE help_center SET hostname_verified_at = NULL
          WHERE hostname = target_hostname AND workspace_id <> target_workspace;
      END IF;
      UPDATE help_center SET hostname_verified_at = coalesce(hostname_verified_at, now())
        WHERE workspace_id = target_workspace AND hostname = target_hostname;
      RETURN FOUND;
    END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION verify_help_hostname(uuid, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION verify_help_hostname(uuid, text, boolean) TO dinghy_app;
--> statement-breakpoint
-- An image's address holds the workspace's public key, as the logo's does.
CREATE FUNCTION help_image_by_key(key text, image uuid)
  RETURNS TABLE (storage_key text, content_type text, byte_size bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT i.storage_key, i.content_type, i.byte_size
    FROM workspace AS w
    JOIN help_image AS i ON i.workspace_id = w.id
    WHERE w.public_key = key AND w.deleted_at IS NULL AND i.id = image
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION help_image_by_key(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION help_image_by_key(text, uuid) TO dinghy_app;
--> statement-breakpoint
-- The workspaces with old help pages to compare. An import still brings the pages of one that runs.
CREATE FUNCTION help_pages_due(max_rows integer)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT p.workspace_id FROM help_old_page AS p
    WHERE p.problems IS NULL
      AND (p.checked_at IS NULL OR p.checked_at < now() - interval '10 minutes')
      AND NOT EXISTS (
        SELECT 1 FROM import_job AS j WHERE j.workspace_id = p.workspace_id AND j.status = 'running'
      )
      AND workspace_access(p.workspace_id) IN ('active', 'waiting_cloud')
    LIMIT max_rows
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION help_pages_due(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION help_pages_due(integer) TO dinghy_worker;
--> statement-breakpoint
-- The workspaces with images that a day ago were new, and that nobody looked for in an article since.
CREATE FUNCTION help_images_due(max_rows integer)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT i.workspace_id FROM (
      SELECT h.workspace_id FROM help_image AS h
      WHERE h.checked_at IS NULL AND h.created_at < now() - interval '1 day'
      ORDER BY h.created_at
      LIMIT max_rows
    ) AS i
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION help_images_due(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION help_images_due(integer) TO dinghy_worker;
--> statement-breakpoint
-- With the public help center's addresses, where the widget runs without a place in the sites list.
DROP FUNCTION widget_workspace(text);
--> statement-breakpoint
CREATE FUNCTION widget_workspace(key text)
  RETURNS TABLE (
    id uuid, allowed_origins text[], signing_secret text, help_slug text, help_hostname text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT w.id, w.allowed_origins, w.signing_secret, c.slug,
      CASE WHEN c.hostname_verified_at IS NOT NULL THEN c.hostname END
    FROM workspace AS w
    LEFT JOIN help_center AS c ON c.workspace_id = w.id AND c.is_public
    WHERE w.public_key = key AND workspace_access(w.id) = 'active'
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION widget_workspace(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION widget_workspace(text) TO dinghy_app;
--> statement-breakpoint
-- As before, with the help center.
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
        IF NOT EXISTS (SELECT 1 FROM storage_deletion WHERE workspace_id = target) THEN
          DELETE FROM workspace WHERE id = target;
        END IF;
      END LOOP;
      RETURN removed;
    END
  $$;
