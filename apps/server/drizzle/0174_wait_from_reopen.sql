-- A visitor who writes in a closed conversation starts a new wait. Before, a message that nobody
-- answered before the close still counted, so the wait began then. The line of the visitor's reopen
-- now ends the earlier wait, as a reply does. A reopen by the team does not, so a close by mistake
-- loses no wait.
CREATE OR REPLACE FUNCTION refresh_waiting_since(target_workspace uuid, target_conversation uuid) RETURNS void
  LANGUAGE plpgsql SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  ended_seq bigint;
  since timestamptz;
BEGIN
  SELECT m.seq INTO ended_seq FROM public.message AS m
  WHERE m.workspace_id = target_workspace AND m.conversation_id = target_conversation
    AND (m.kind::text IN ('text', 'image', 'file') AND m.deleted_at IS NULL
        AND m.author_visitor_id IS NULL
      OR m.kind::text = 'reopened' AND m.author_visitor_id IS NOT NULL)
  ORDER BY m.seq DESC LIMIT 1;
  SELECT date_trunc('milliseconds', m.created_at) INTO since FROM public.message AS m
  WHERE m.workspace_id = target_workspace AND m.conversation_id = target_conversation
    AND m.kind::text IN ('text', 'image', 'file') AND m.deleted_at IS NULL
    AND m.author_visitor_id IS NOT NULL AND m.seq > coalesce(ended_seq, -1)
  ORDER BY m.seq LIMIT 1;
  UPDATE public.conversation AS c SET waiting_since = since
  WHERE c.workspace_id = target_workspace AND c.id = target_conversation
    AND c.waiting_since IS DISTINCT FROM since;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION message_waiting_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.refresh_waiting_since(a.workspace_id, a.conversation_id) FROM added AS a
  WHERE a.kind::text IN ('text', 'image', 'file') AND a.deleted_at IS NULL
    OR a.kind::text = 'reopened' AND a.author_visitor_id IS NOT NULL
  GROUP BY a.workspace_id, a.conversation_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- Only a conversation that waits and that its visitor reopened can have a wait that began too early.
SELECT refresh_waiting_since(c.workspace_id, c.id) FROM conversation AS c
WHERE c.waiting_since IS NOT NULL AND EXISTS (
  SELECT 1 FROM message AS m
  WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
    AND m.kind::text = 'reopened' AND m.author_visitor_id IS NOT NULL);
