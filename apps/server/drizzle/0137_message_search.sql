-- Under row-level security, Postgres does not use ILIKE, which is not leakproof, in an index scan,
-- so a search read every message of the workspace: 450 ms for 500,000. The function runs as its
-- owner, which the policies do not cover, so message_workspace_body_trgm_idx serves it. It reads
-- the caller's workspace from the transaction's context, as the policies do, and returns only
-- conversation IDs.
CREATE FUNCTION message_search_conversations(pattern text)
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT m.conversation_id
    FROM message AS m
    WHERE m.workspace_id = current_workspace_id() AND m.body ILIKE pattern
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION message_search_conversations(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION message_search_conversations(text) TO dinghy_app;
