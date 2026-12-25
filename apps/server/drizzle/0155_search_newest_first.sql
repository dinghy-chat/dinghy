CREATE INDEX "imported_conversation_started_idx" ON "imported_conversation" USING btree ("workspace_id","started_at","id");--> statement-breakpoint
-- The page of an inbox search: the newest conversations with a match, newest first. The trigram
-- index finds every match before the page can be sorted, so a word that most conversations hold took
-- 4 s with 1,200,000 messages. For such a word, this reads the newest conversations instead, and
-- stops at a full page. It first looks at 20 of the newest 400, up to 20 messages each. When 5 of
-- them match, a page of 50 is almost sure to be among the 400. If it is not, or the word is not
-- common, the trigram indexes find the page as before. Below 100,000 events they are always quick.
--
-- It runs as its owner, which the policies do not cover, like the functions in 0137 and 0139, so each
-- query filters by the caller's workspace, which it reads from the transaction's context.
CREATE FUNCTION conversation_search_page(pattern text, page_size integer)
  RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 50
  SET search_path = public, pg_temp
  -- Compiling costs more than these short reads.
  SET jit = off
  AS $$
  DECLARE
    workspace uuid := current_workspace_id();
    newest uuid[];
    page uuid[];
    of_visitors uuid[];
    in_messages uuid[];
  BEGIN
    IF (SELECT w.event_seq >= 100000 FROM workspace AS w WHERE w.id = workspace) THEN
      -- Each status apart, as the list indexes hold them.
      newest := ARRAY(
        SELECT u.id
        FROM (
          (SELECT c.id, c.updated_at FROM conversation AS c
           WHERE c.workspace_id = workspace AND c.status = 'open'
           ORDER BY c.updated_at DESC, c.id DESC LIMIT 400)
          UNION ALL
          (SELECT c.id, c.updated_at FROM conversation AS c
           WHERE c.workspace_id = workspace AND c.status = 'closed'
           ORDER BY c.updated_at DESC, c.id DESC LIMIT 400)
        ) AS u
        ORDER BY u.updated_at DESC, u.id DESC LIMIT 400);
      -- Every 20th, not the first 20: a word from today's outage fills only the top of the list.
      -- Scalar subqueries, as Postgres can turn an EXISTS into one read of every message.
      IF (
        SELECT count(*) >= 5
        FROM generate_series(1, 400, 20) AS n
        WHERE (
          SELECT true
          FROM (
            SELECT m.body FROM message AS m
            WHERE m.workspace_id = workspace AND m.conversation_id = newest[n]
            ORDER BY m.seq DESC LIMIT 20
          ) AS m
          WHERE m.body ILIKE pattern LIMIT 1
        ) OR (
          SELECT v.name ILIKE pattern OR v.email ILIKE pattern OR v.user_id ILIKE pattern
          FROM conversation AS c
          JOIN visitor AS v ON v.workspace_id = c.workspace_id AND v.id = c.visitor_id
          WHERE c.workspace_id = workspace AND c.id = newest[n]
        )
      ) THEN
        page := ARRAY(
          SELECT u.id
          FROM unnest(newest) WITH ORDINALITY AS u(id, n)
          WHERE (
            SELECT true FROM message AS m
            WHERE m.workspace_id = workspace AND m.conversation_id = u.id AND m.body ILIKE pattern
            LIMIT 1
          ) OR (
            SELECT v.name ILIKE pattern OR v.email ILIKE pattern OR v.user_id ILIKE pattern
            FROM conversation AS c
            JOIN visitor AS v ON v.workspace_id = c.workspace_id AND v.id = c.visitor_id
            WHERE c.workspace_id = workspace AND c.id = u.id
          )
          ORDER BY u.n LIMIT page_size);
        IF cardinality(page) = page_size THEN
          RETURN QUERY SELECT unnest(page);
          RETURN;
        END IF;
      END IF;
    END IF;
    of_visitors := ARRAY(SELECT visitor_search_ids(pattern));
    -- With many visitors, one read of the conversations. It searches the messages only when it meets a
    -- conversation whose visitor does not match, so a word in every email address never does.
    IF cardinality(of_visitors) > 100 THEN
      RETURN QUERY
        SELECT c.id FROM conversation AS c
        WHERE c.workspace_id = workspace AND (c.visitor_id IN (SELECT unnest(of_visitors))
          OR c.id IN (SELECT message_search_conversations(pattern)))
        ORDER BY c.updated_at DESC, c.id DESC LIMIT page_size;
      RETURN;
    END IF;
    in_messages := ARRAY(SELECT message_search_conversations(pattern));
    -- EXECUTE plans with the number of IDs: a few come through their indexes, many through one scan.
    RETURN QUERY EXECUTE
      'SELECT c.id FROM conversation AS c
       WHERE c.workspace_id = $1 AND (c.visitor_id = ANY ($2) OR c.id = ANY ($3))
       ORDER BY c.updated_at DESC, c.id DESC LIMIT $4'
      USING workspace, of_visitors, in_messages, page_size;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION conversation_search_page(text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION conversation_search_page(text, integer) TO dinghy_app;
--> statement-breakpoint
-- The same for the imported history, from 1,000 imported conversations up. A page is 20, so this looks at
-- 10 of the newest 200, and 3 of them must match. A conversation counts only with a message to show,
-- by the rule of SHOWN in src/imports/history.ts.
CREATE FUNCTION imported_search_page(pattern text, page_size integer)
  RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 20
  SET search_path = public, pg_temp
  SET jit = off
  AS $$
  DECLARE
    workspace uuid := current_workspace_id();
    newest uuid[];
    page uuid[];
    matches uuid[];
  BEGIN
    IF EXISTS (
      SELECT c.id FROM imported_conversation AS c WHERE c.workspace_id = workspace
      ORDER BY c.started_at DESC, c.id DESC OFFSET 1000
    ) THEN
      newest := ARRAY(
        SELECT c.id FROM imported_conversation AS c
        WHERE c.workspace_id = workspace
        ORDER BY c.started_at DESC, c.id DESC LIMIT 200);
      IF (
        SELECT count(*) >= 3
        FROM generate_series(1, 200, 20) AS n
        WHERE (
          SELECT true
          FROM (
            SELECT m.body FROM imported_message AS m
            WHERE m.workspace_id = workspace AND m.conversation_id = newest[n]
            ORDER BY m.position DESC LIMIT 20
          ) AS m
          WHERE m.body ILIKE pattern LIMIT 1
        ) OR (
          SELECT k.name ILIKE pattern OR k.email ILIKE pattern
          FROM imported_conversation AS c
          JOIN imported_contact AS k ON k.workspace_id = c.workspace_id AND k.id = c.contact_id
          WHERE c.workspace_id = workspace AND c.id = newest[n]
        )
      ) THEN
        page := ARRAY(
          SELECT u.id
          FROM unnest(newest) WITH ORDINALITY AS u(id, n)
          WHERE ((
            SELECT true FROM imported_message AS m
            WHERE m.workspace_id = workspace AND m.conversation_id = u.id AND m.body ILIKE pattern
            LIMIT 1
          ) OR (
            SELECT k.name ILIKE pattern OR k.email ILIKE pattern
            FROM imported_conversation AS c
            JOIN imported_contact AS k ON k.workspace_id = c.workspace_id AND k.id = c.contact_id
            WHERE c.workspace_id = workspace AND c.id = u.id
          )) AND (
            SELECT true FROM imported_message AS m
            WHERE m.workspace_id = workspace AND m.conversation_id = u.id
              AND (m.body <> '' OR EXISTS (
                SELECT FROM imported_file AS f
                WHERE f.workspace_id = m.workspace_id AND f.message_id = m.id))
            LIMIT 1
          )
          ORDER BY u.n LIMIT page_size);
        IF cardinality(page) = page_size THEN
          RETURN QUERY SELECT unnest(page);
          RETURN;
        END IF;
      END IF;
    END IF;
    matches := ARRAY(SELECT imported_search_conversations(pattern));
    RETURN QUERY EXECUTE
      'SELECT c.id FROM imported_conversation AS c
       WHERE c.workspace_id = $1 AND c.id = ANY ($2) AND EXISTS (
         SELECT FROM imported_message AS m
         WHERE m.workspace_id = $1 AND m.conversation_id = c.id
           AND (m.body <> '''' OR EXISTS (
             SELECT FROM imported_file AS f
             WHERE f.workspace_id = m.workspace_id AND f.message_id = m.id)))
       ORDER BY c.started_at DESC, c.id DESC LIMIT $3'
      USING workspace, matches, page_size;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION imported_search_page(text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION imported_search_page(text, integer) TO dinghy_app;
