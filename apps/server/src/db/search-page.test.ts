import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { containing } from "../messages.ts";
import { type Database, withWorkspace } from "./tenant.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
/** From this many events, a search may read the newest conversations in place of the index. */
const LARGE_WORKSPACE_EVENTS = 100_000;

let database: TestDatabase;
let owner: Database;
let app: Database;

// 500 conversations, number 1 the newest, and 2,100 imported ones, three to each start time. A
// search of a large workspace looks at numbers 1, 21, 41 and so on up to 381 first.
async function seed(workspaceId: string) {
  await owner.execute(sql`insert into workspace (id, name, public_key, signing_secret, event_seq)
    values (${workspaceId}, 'W', ${`wk_${workspaceId}`}, 'test-secret', ${LARGE_WORKSPACE_EVENTS})`);
  await owner.execute(sql`insert into visitor (workspace_id, id, user_id, name, email)
    select ${workspaceId}, gen_random_uuid(), 'user-' || n,
      case when n % 2 = 0 then 'Zoé Even' else 'Max Odd' end, 'v' || n || '@example.com'
    from generate_series(1, 500) as n`);
  await owner.execute(sql`insert into conversation (workspace_id, visitor_id, status, updated_at)
    select ${workspaceId}, id,
      (case when substr(user_id, 6)::int % 7 = 0 then 'open' else 'closed' end)::conversation_status,
      now() - substr(user_id, 6)::int * interval '1 minute'
    from visitor where workspace_id = ${workspaceId}`);
  await owner.execute(sql`insert into message
      (workspace_id, conversation_id, seq, kind, author_visitor_id, client_id, body, deleted_at)
    select ${workspaceId}, c.id, n * 3 + k, (case when k = 1 then 'note' else 'text' end)::message_kind,
      c.visitor_id, 'seed-' || k,
      case
        when k = 0 then 'Everyone wrote this in ' || ${workspaceId}
          || case when n % 2 = 0 then ' ÉCLAIR 100%_off C:\\temp' else '' end
          || case when n % 90 = 0 then ' kangaroo' else '' end
          || case when n <= 40 then ' outage' else '' end
          || case when n % 20 = 1 then ' decoy' else '' end
          || case when n % 3 = 0 then ' привет мир' else '' end
        when k = 1 and n % 2 = 1 then 'a private remark'
        when k = 2 and n % 5 > 0 then 'it stays'
      end,
      case when k = 2 and n % 5 = 0 then now() end
    from (select *, row_number() over (order by updated_at desc) as n
          from conversation where workspace_id = ${workspaceId}) as c,
      generate_series(0, 2) as k`);
  await owner.execute(sql`insert into imported_contact
      (workspace_id, id, source, source_account, source_id, name, email)
    select ${workspaceId}, gen_random_uuid(), 'intercom', 'test', n,
      case when n % 2 = 0 then 'Zoé Even' else 'Max Odd' end, 'i' || n || '@example.com'
    from generate_series(1, 2100) as n`);
  await owner.execute(sql`insert into imported_conversation
      (workspace_id, source, source_account, source_id, contact_id, started_at)
    select ${workspaceId}, 'intercom', 'test', source_id, id,
      now() - (source_id::int / 3) * interval '1 hour'
    from imported_contact where workspace_id = ${workspaceId}`);
  // The hidden ones match by their contact, but have no message to show.
  await owner.execute(sql`insert into imported_message
      (workspace_id, source, source_account, source_id, conversation_id, position, side, body, created_at)
    select ${workspaceId}, 'intercom', 'test', c.source_id, c.id, 1, 'visitor',
      case when n % 4 = 0 then '' else 'Everyone wrote this in ' || ${workspaceId}
        || case when n % 2 = 1 then ' ÉCLAIR 100%_off' else '' end
        || case when n % 500 = 1 then ' kangaroo' else '' end end, now()
    from (select *, source_id::int as n from imported_conversation
          where workspace_id = ${workspaceId}) as c`);
}

beforeAll(async () => {
  database = await createTestDatabase();
  owner = database.connect("migrator").db;
  // One connection, so the search without a context reuses one that had a workspace set.
  app = database.connect("app", 1).db;
  await seed(A);
  await seed(B);
});

afterAll(async () => {
  await database.drop();
});

const ids = (result: { rows: Record<string, unknown>[] }) => result.rows.map((row) => row.id);

const SEARCHES = [
  {
    name: "conversation_search_page",
    index: "message_search_conversations",
    pageSize: 50,
    // The rule of the search, read from the rows with no index and no shortcut.
    expected: (pattern: string) => sql`select c.id from conversation as c
      join visitor as v on v.workspace_id = c.workspace_id and v.id = c.visitor_id
      where c.workspace_id = ${A} and (v.name ilike ${pattern} or v.email ilike ${pattern}
        or v.user_id ilike ${pattern} or exists (select from message as m
          where m.workspace_id = ${A} and m.conversation_id = c.id and m.body ilike ${pattern}))
      order by c.updated_at desc, c.id desc limit 50`,
  },
  {
    name: "imported_search_page",
    index: "imported_search_conversations",
    pageSize: 20,
    expected: (pattern: string) => sql`select c.id from imported_conversation as c
      join imported_contact as k on k.workspace_id = c.workspace_id and k.id = c.contact_id
      where c.workspace_id = ${A} and (k.name ilike ${pattern} or k.email ilike ${pattern}
        or exists (select from imported_message as m
          where m.workspace_id = ${A} and m.conversation_id = c.id and m.body ilike ${pattern}))
        and exists (select from imported_message as m
          where m.workspace_id = ${A} and m.conversation_id = c.id and m.body <> '')
      order by c.started_at desc, c.id desc limit 20`,
  },
];

describe.each(SEARCHES)("$name", ({ name, index, pageSize, expected }) => {
  const search = (text: string) =>
    sql`select ${sql.raw(name)}(${containing(text)}, ${pageSize}) as id`;
  const find = async (text: string, workspaceId = A) =>
    ids(await withWorkspace(app, workspaceId, (tx) => tx.execute(search(text))));

  test.each([
    "everyone",
    "Éclair",
    "100%_off",
    "%_o",
    "C:\\temp",
    "zoé",
    "@example.com",
    "привет",
    "a private remark",
    "it stays",
    // The next ones go to the index: too few match, or only the newest ones, or only the sampled.
    "kangaroo",
    "outage",
    "decoy",
    "user-77",
    "i77@",
    "in no message",
  ])("finds the newest matches of %s, in order", async (text) => {
    const wanted = ids(await owner.execute(expected(containing(text))));
    expect(await find(text)).toEqual(wanted);
    await owner.execute(sql`update workspace set event_seq = 0 where id = ${A}`);
    try {
      expect(await find(text)).toEqual(wanted);
    } finally {
      await owner.execute(
        sql`update workspace set event_seq = ${LARGE_WORKSPACE_EVENTS} where id = ${A}`,
      );
    }
  });

  test("finds a common word without a read of every match", async () => {
    // With its index function gone, only a search that never calls it still answers.
    const rename = (from: string, to: string) =>
      owner.execute(sql.raw(`alter function ${from}(text) rename to ${to}`));
    await rename(index, "gone");
    try {
      expect(await find("everyone")).toHaveLength(pageSize);
      await expect(find("kangaroo")).rejects.toThrow();
    } finally {
      await rename("gone", index);
    }
  });

  test("finds only the current workspace's rows", async () => {
    expect(await find(`this in ${A}`)).toHaveLength(pageSize);
    expect(await find(`this in ${B}`)).toEqual([]);
    const ofB = new Set(await find("everyone", B));
    expect(ofB.size).toBe(pageSize);
    expect((await find("everyone")).filter((id) => ofB.has(id))).toEqual([]);
    expect(ids(await app.execute(search("everyone")))).toEqual([]);
  });

  test("only the app role may run it", async () => {
    const worker = database.connect("worker").db;
    await expect(
      withWorkspace(worker, A, (tx) => tx.execute(search("everyone"))),
    ).rejects.toThrow();
  });
});
