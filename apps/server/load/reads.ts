// Times the inbox, count, search and analytics reads on one large workspace, and prints one JSON
// line. It seeds the workspace on a database that setup.ts prepared, with as many imported
// conversations as live ones, as an import from another tool brings.
// Usage: node apps/server/load/reads.ts <superuser database URL> [conversations] [messages each]
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { medianFirstReplySeconds, readAnalytics } from "../src/analytics.ts";
import { ROLES } from "../src/db/roles.ts";
import * as schema from "../src/db/schema.ts";
import { type Transaction, withWorkspace } from "../src/db/tenant.ts";
import {
  countWaiting,
  inboxCounts,
  listConversations,
  searchConversations,
  waitingSince,
} from "../src/inbox-queries.ts";
import { createWorkspace } from "../src/workspaces.ts";

// Through the app, as the server loads it: on its own it starts an import cycle.
await import("../src/app.ts");
const { searchImported } = await import("../src/imports/history.ts");

const [url, conversationsArg, messagesArg] = process.argv.slice(2);
if (url === undefined) throw new Error("Usage: reads.ts <url> [conversations] [messages each]");
const CONVERSATIONS = Number(conversationsArg ?? 10_000);
const MESSAGES_EACH = Number(messagesArg ?? 10);
if (!Number.isSafeInteger(MESSAGES_EACH) || MESSAGES_EACH < 1) {
  throw new Error("Messages each must be a positive integer");
}
const OPEN_SHARE = 0.3;
const RUNS = 20;
const WARMUP_RUNS = 3;

const asRole = (role: string) => {
  const parsed = new URL(url);
  parsed.username = role;
  return parsed.toString();
};

const appPool = new pg.Pool({ connectionString: asRole(ROLES.app), max: 2 });
const db = drizzle(appPool, { schema });
const created = await createWorkspace(db, "Reads", ["https://load.example.com"]);
const workspaceId = created.id;
const operatorId = randomUUID();

const admin = new pg.Client({ connectionString: url });
await admin.connect();
const seedStarted = performance.now();
await admin.query("INSERT INTO operator (id, name, email) VALUES ($1, 'Reader', $2)", [
  operatorId,
  `${operatorId}@example.com`,
]);
await admin.query(
  "INSERT INTO workspace_member (workspace_id, operator_id, role) VALUES ($1, $2, 'owner')",
  [workspaceId, operatorId],
);
// Conversations spread over 90 days. Each alternates visitor and team messages, and a third of the
// open ones end with the visitor's, so they wait for a reply.
await admin.query(
  `WITH v AS (
     INSERT INTO visitor (workspace_id, id, user_id, name, email, created_at)
     SELECT $1, gen_random_uuid(), 'user-' || i, 'Visitor ' || i, 'visitor' || i || '@example.com',
            now() - (i % 90) * interval '1 day'
     FROM generate_series(1, $2::int) AS i
     RETURNING id, user_id
   )
   INSERT INTO conversation (workspace_id, id, visitor_id, status, assignee_operator_id, created_at, updated_at)
   SELECT $1, gen_random_uuid(), v.id,
          (CASE WHEN n % 10 < $3::int THEN 'open' ELSE 'closed' END)::conversation_status,
          CASE WHEN n % 3 = 0 THEN $4::uuid END,
          now() - (n % 90) * interval '1 day',
          now() - (n % 90) * interval '1 day' + interval '1 hour'
   FROM (SELECT id, substr(user_id, 6)::int AS n FROM v) AS v`,
  [workspaceId, CONVERSATIONS, Math.round(OPEN_SHARE * 10), operatorId],
);
await admin.query(
  `INSERT INTO message (workspace_id, id, conversation_id, seq, kind, author_visitor_id,
                        author_operator_id, client_id, body, created_at)
   SELECT c.workspace_id, gen_random_uuid(), c.id,
          row_number() OVER (ORDER BY c.created_at, c.id, k),
          'text',
          CASE WHEN k % 2 = 1 OR (k = $2::int AND c.status = 'open' AND hashtext(c.id::text) % 3 = 0)
               THEN c.visitor_id END,
          CASE WHEN NOT (k % 2 = 1 OR (k = $2::int AND c.status = 'open' AND hashtext(c.id::text) % 3 = 0))
               THEN $3::uuid END,
          'seed-' || c.id || '-' || k,
          'Hello, about order ' || (k * 7919 + (hashtext(c.id::text) & 65535)) % 100000 || ': '
            || md5(c.id::text || k),
          c.created_at + k * interval '1 minute'
   FROM conversation AS c, generate_series(1, $2::int) AS k
   WHERE c.workspace_id = $1`,
  [workspaceId, MESSAGES_EACH, operatorId],
);
// The imported history: one contact per conversation, and messages as above.
await admin.query(
  `WITH c AS (
     INSERT INTO imported_contact (workspace_id, id, source, source_account, source_id, name, email)
     SELECT $1, gen_random_uuid(), 'intercom', 'reads', 'contact-' || i, 'Imported ' || i,
            'imported' || i || '@example.com'
     FROM generate_series(1, $2::int) AS i
     RETURNING id, substr(source_id, 9)::int AS n
   )
   INSERT INTO imported_conversation (workspace_id, id, source, source_account, source_id,
                                      contact_id, started_at, ended_at)
   SELECT $1, gen_random_uuid(), 'intercom', 'reads', 'conversation-' || c.n, c.id,
          now() - interval '1 year' - (c.n % 365) * interval '1 day',
          now() - interval '1 year' - (c.n % 365) * interval '1 day' + interval '1 hour'
   FROM c`,
  [workspaceId, CONVERSATIONS],
);
await admin.query(
  `INSERT INTO imported_message (workspace_id, id, source, source_account, source_id,
                                 conversation_id, position, side, body, created_at)
   SELECT c.workspace_id, gen_random_uuid(), 'intercom', 'reads', c.source_id || '-' || k, c.id, k,
          CASE WHEN k % 2 = 1 THEN 'visitor' ELSE 'teammate' END,
          'Hello, about order ' || (k * 7919 + (hashtext(c.id::text) & 65535)) % 100000 || ': '
            || md5(c.id::text || k),
          c.started_at + k * interval '1 minute'
   FROM imported_conversation AS c, generate_series(1, $2::int) AS k
   WHERE c.workspace_id = $1`,
  [workspaceId, MESSAGES_EACH],
);
await admin.query(
  `UPDATE workspace SET event_seq = (SELECT max(seq) FROM message WHERE workspace_id = $1)
   WHERE id = $1`,
  [workspaceId],
);
await admin.query(
  "VACUUM ANALYZE visitor, conversation, message, imported_contact, imported_conversation, imported_message",
);
const probePosition = Math.min(3, MESSAGES_EACH);
const rareWord = (
  await admin.query<{ word: string }>(
    "SELECT substr(md5(id::text || $2::int), 1, 8) AS word FROM conversation WHERE workspace_id = $1 LIMIT 1",
    [workspaceId, probePosition],
  )
).rows[0]?.word;
const rareImportedWord = (
  await admin.query<{ word: string }>(
    "SELECT substr(md5(id::text || $2::int), 1, 8) AS word FROM imported_conversation WHERE workspace_id = $1 LIMIT 1",
    [workspaceId, probePosition],
  )
).rows[0]?.word;
await admin.end();
const seedMs = Math.round(performance.now() - seedStarted);
if (rareWord === undefined || rareImportedWord === undefined) {
  throw new Error("The seed made no conversation");
}
// One visitor's email, which no message holds, so the search finds it through the visitors only.
const visitorEmail = `visitor${Math.ceil(CONVERSATIONS / 2)}@`;
const importedEmail = `imported${Math.ceil(CONVERSATIONS / 2)}@`;

async function time(read: (tx: Transaction) => Promise<unknown>) {
  const took: number[] = [];
  for (let run = 0; run < WARMUP_RUNS + RUNS; run++) {
    const started = performance.now();
    await withWorkspace(db, workspaceId, read);
    if (run >= WARMUP_RUNS) took.push(performance.now() - started);
  }
  took.sort((a, b) => a - b);
  const at = (share: number) =>
    +(took[Math.min(took.length - 1, Math.floor(share * took.length))] ?? 0).toFixed(1);
  return { p50: at(0.5), p95: at(0.95) };
}

const all = { assignee: { kind: "all" as const } };
const firstOpen = await withWorkspace(db, workspaceId, (tx) =>
  listConversations(tx, workspaceId, operatorId, "open", all, undefined, 50),
);
const shownIds = firstOpen.conversations.map((row) => row.id);
const now = new Date();

const reads = {
  listOpen: await time((tx) =>
    listConversations(tx, workspaceId, operatorId, "open", all, undefined, 50),
  ),
  listClosed: await time((tx) =>
    listConversations(tx, workspaceId, operatorId, "closed", all, undefined, 50),
  ),
  listMine: await time((tx) =>
    listConversations(
      tx,
      workspaceId,
      operatorId,
      "open",
      { assignee: { kind: "operator", operatorId } },
      undefined,
      50,
    ),
  ),
  inboxCounts: await time((tx) => inboxCounts(tx, workspaceId, operatorId)),
  countWaiting: await time((tx) => countWaiting(tx, workspaceId, operatorId)),
  waitingSince: await time((tx) => waitingSince(tx, workspaceId, shownIds)),
  searchRare: await time((tx) => searchConversations(tx, workspaceId, operatorId, rareWord, 20)),
  searchCommon: await time((tx) => searchConversations(tx, workspaceId, operatorId, "order 4", 20)),
  searchVisitor: await time((tx) =>
    searchConversations(tx, workspaceId, operatorId, visitorEmail, 20),
  ),
  importedRare: await time((tx) => searchImported(tx, workspaceId, rareImportedWord, 20)),
  importedCommon: await time((tx) => searchImported(tx, workspaceId, "order 4", 20)),
  importedContact: await time((tx) => searchImported(tx, workspaceId, importedEmail, 20)),
  analytics90: await time((tx) =>
    readAnalytics(tx, workspaceId, { days: 90, timeZone: "UTC", now }),
  ),
  medianReply30: await time((tx) => medianFirstReplySeconds(tx, workspaceId, 30)),
};
await appPool.end();
console.log(
  JSON.stringify({
    conversations: CONVERSATIONS,
    messages: CONVERSATIONS * MESSAGES_EACH,
    seedMs,
    reads,
  }),
);
