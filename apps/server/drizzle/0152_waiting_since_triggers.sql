-- Keeps conversation.waiting_since right after every write of a message, whoever makes it: a send, a
-- delete, an import, a server of the release before this one that still runs, or code yet to come.
-- It runs with the writer's own role, so row-level security holds, and in the writer's transaction,
-- which already holds the workspace's lock. The kinds are read as text, because an upgrade over
-- several releases adds some of them in this same transaction.
--
-- Postgres would plan the two reads again on each call, which takes longer than to run them, so the
-- function asks for one plan that it keeps.
CREATE FUNCTION refresh_waiting_since(target_workspace uuid, target_conversation uuid) RETURNS void
  LANGUAGE plpgsql SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  reply_seq bigint;
  since timestamptz;
BEGIN
  SELECT m.seq INTO reply_seq FROM public.message AS m
  WHERE m.workspace_id = target_workspace AND m.conversation_id = target_conversation
    AND m.kind::text IN ('text', 'image', 'file') AND m.deleted_at IS NULL
    AND m.author_visitor_id IS NULL
  ORDER BY m.seq DESC LIMIT 1;
  SELECT date_trunc('milliseconds', m.created_at) INTO since FROM public.message AS m
  WHERE m.workspace_id = target_workspace AND m.conversation_id = target_conversation
    AND m.kind::text IN ('text', 'image', 'file') AND m.deleted_at IS NULL
    AND m.author_visitor_id IS NOT NULL AND m.seq > coalesce(reply_seq, -1)
  ORDER BY m.seq LIMIT 1;
  UPDATE public.conversation AS c SET waiting_since = since
  WHERE c.workspace_id = target_workspace AND c.id = target_conversation
    AND c.waiting_since IS DISTINCT FROM since;
END $$;
--> statement-breakpoint
-- Once per statement, so an import's batch looks at each conversation once.
CREATE FUNCTION message_waiting_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.refresh_waiting_since(a.workspace_id, a.conversation_id) FROM added AS a
  WHERE a.kind::text IN ('text', 'image', 'file') AND a.deleted_at IS NULL
  GROUP BY a.workspace_id, a.conversation_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION message_waiting_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.refresh_waiting_since(NEW.workspace_id, NEW.conversation_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER message_waiting_insert AFTER INSERT ON message
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT
  EXECUTE FUNCTION message_waiting_insert();
--> statement-breakpoint
-- Only a delete and a new time can change a wait. A receipt, an edit or a rating writes neither
-- column. A message's row goes only with its conversation, so a DELETE needs no trigger.
CREATE TRIGGER message_waiting_update AFTER UPDATE OF deleted_at, created_at ON message FOR EACH ROW
  WHEN (NEW.kind::text IN ('text', 'image', 'file'))
  EXECUTE FUNCTION message_waiting_update();
--> statement-breakpoint
-- The conversations from before the triggers. The lock that creates them holds back every message
-- until this commits, so none falls between the two. It reads the messages in one pass, because the
-- inbox waits for this too, and a call of the function for each conversation takes twice as long.
UPDATE conversation AS c SET waiting_since = date_trunc('milliseconds', w.created_at)
FROM (
  SELECT DISTINCT ON (v.workspace_id, v.conversation_id)
    v.workspace_id, v.conversation_id, v.created_at
  FROM message AS v
  LEFT JOIN (
    SELECT workspace_id, conversation_id, max(seq) AS seq FROM message
    WHERE kind::text IN ('text', 'image', 'file') AND deleted_at IS NULL
      AND author_visitor_id IS NULL
    GROUP BY workspace_id, conversation_id
  ) AS r ON r.workspace_id = v.workspace_id AND r.conversation_id = v.conversation_id
  WHERE v.kind::text IN ('text', 'image', 'file') AND v.deleted_at IS NULL
    AND v.author_visitor_id IS NOT NULL AND (r.seq IS NULL OR v.seq > r.seq)
  ORDER BY v.workspace_id, v.conversation_id, v.seq
) AS w
WHERE c.workspace_id = w.workspace_id AND c.id = w.conversation_id;
