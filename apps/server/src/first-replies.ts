import { type SQL, sql } from "drizzle-orm";
import { countedConversation, isChat } from "./messages.ts";

/**
 * Each conversation started since `since`, with its first reply: how long it waited, in seconds,
 * and who sent it. A conversation that the team started waits from the visitor's first message, and
 * has a null wait until a reply follows it, as does one with no reply yet. The welcome chat and a
 * bot's test visitor's chats are not ones.
 */
export const firstReplies = (workspaceId: string, since: SQL) => sql`
  SELECT c.id, c.visitor_id, c.status, (c.started_by = 'visitor' OR asked.seq IS NOT NULL) AS has_visitor, c.created_at, c.started_by = 'team' AS by_team,
         coalesce(asked.created_at, c.created_at) AS asked_at, reply.created_at AS replied_at,
         extract(epoch FROM reply.created_at - coalesce(asked.created_at, c.created_at)) AS wait,
         reply.author_operator_id AS operator_id,
         reply.author_api_key_id AS api_key_id
  FROM conversation AS c
  LEFT JOIN LATERAL (
    SELECT m.seq, m.created_at FROM message AS m
    -- Check the starter here so Postgres skips the lookup when the visitor started the chat.
    WHERE c.started_by = 'team'
      AND m.workspace_id = c.workspace_id AND m.conversation_id = c.id
      AND m.author_visitor_id IS NOT NULL AND ${isChat(sql`m.kind`)}
    ORDER BY m.seq LIMIT 1
  ) AS asked ON true
  LEFT JOIN LATERAL (
    SELECT m.created_at, m.author_operator_id, m.author_api_key_id FROM message AS m
    WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
      AND (c.started_by = 'visitor' OR m.seq > asked.seq)
      AND m.author_visitor_id IS NULL AND ${isChat(sql`m.kind`)}
    ORDER BY m.seq LIMIT 1
  ) AS reply ON true
  WHERE c.workspace_id = ${workspaceId} AND c.created_at >= ${since}
    AND ${countedConversation(sql`c`)}`;
