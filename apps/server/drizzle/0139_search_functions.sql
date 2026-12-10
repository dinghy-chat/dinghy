-- As message_search_conversations in 0137: under row-level security, Postgres does not use ILIKE in
-- an index scan, so search read every visitor and every imported message of the workspace. These
-- run as their owner, which the policies do not cover, so the trigram indexes serve them. Each reads
-- the caller's workspace from the transaction's context, as the policies do, and returns only IDs.
CREATE FUNCTION visitor_search_ids(pattern text)
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT v.id
    FROM visitor AS v
    WHERE v.workspace_id = current_workspace_id()
      AND (v.name ILIKE pattern OR v.email ILIKE pattern OR v.user_id ILIKE pattern)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION visitor_search_ids(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION visitor_search_ids(text) TO dinghy_app;
--> statement-breakpoint
-- The imported conversations with a message, or a contact's name or email, that holds the pattern.
CREATE FUNCTION imported_search_conversations(pattern text)
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT m.conversation_id
    FROM imported_message AS m
    WHERE m.workspace_id = current_workspace_id() AND m.body ILIKE pattern
    UNION
    SELECT c.id
    FROM imported_contact AS k
    JOIN imported_conversation AS c ON c.workspace_id = k.workspace_id AND c.contact_id = k.id
    WHERE k.workspace_id = current_workspace_id()
      AND (k.name ILIKE pattern OR k.email ILIKE pattern)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION imported_search_conversations(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION imported_search_conversations(text) TO dinghy_app;
