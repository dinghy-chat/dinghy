import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { ROLES } from "./roles.ts";
import {
  apiKey,
  apiKeyCredential,
  attachment,
  campaign,
  campaignDay,
  campaignRun,
  campaignTrigger,
  contactEvent,
  conversation,
  draftChangeRequest,
  draftReply,
  event,
  message,
  operator,
  outboundDedupe,
  outboundMessage,
  stripeEvent,
  subscription,
  visitor,
  webhook,
  webhookDelivery,
  widgetSiteSeen,
  workspace,
  workspaceMember,
} from "./schema.ts";
import { type Database, operatorWorkspaces, withWorkspace } from "./tenant.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const OPERATOR = "00000000-0000-4000-8000-0000000000c1";
const REMOVED = "00000000-0000-4000-8000-0000000000c2";
const uuidFor = (workspaceId: string, suffix: number) =>
  `${workspaceId.slice(0, -2)}${workspaceId.slice(-1)}${suffix}`;

const TENANT_TABLES = [
  workspaceMember,
  visitor,
  conversation,
  message,
  attachment,
  event,
  subscription,
  stripeEvent,
  apiKey,
  webhook,
  webhookDelivery,
  apiKeyCredential,
  draftReply,
  draftChangeRequest,
  widgetSiteSeen,
  outboundMessage,
  outboundDedupe,
  campaign,
  campaignRun,
  campaignTrigger,
  campaignDay,
  contactEvent,
];

let database: TestDatabase;
let owner: Database;
let app: Database;

async function seed(workspaceId: string): Promise<void> {
  const visitorId = uuidFor(workspaceId, 1);
  const conversationId = uuidFor(workspaceId, 2);
  const messageId = uuidFor(workspaceId, 3);
  await owner.insert(workspace).values({
    id: workspaceId,
    name: workspaceId,
    publicKey: `wk_${workspaceId}`,
    signingSecret: "test-secret",
  });
  await owner.insert(workspaceMember).values({ workspaceId, operatorId: OPERATOR, role: "owner" });
  await owner.insert(visitor).values({ workspaceId, id: visitorId, userId: "user-1" });
  await owner.insert(conversation).values({ workspaceId, id: conversationId, visitorId });
  await owner.insert(message).values({
    workspaceId,
    id: messageId,
    conversationId,
    seq: 1n,
    kind: "text",
    authorVisitorId: visitorId,
    clientId: "first",
    body: `secret of ${workspaceId}`,
  });
  await owner.insert(attachment).values({
    workspaceId,
    messageId,
    storageKey: "k",
    byteSize: 1,
    contentType: "image/png",
    width: 1,
    height: 1,
  });
  await owner.insert(event).values({ workspaceId, seq: 1n, kind: "message.created" });
  await owner.insert(subscription).values({ workspaceId, stripeCustomerId: `cus_${workspaceId}` });
  await owner.insert(stripeEvent).values({ workspaceId, eventId: `evt_${workspaceId}` });
  const apiKeyId = uuidFor(workspaceId, 6);
  await owner.insert(apiKey).values({
    workspaceId,
    id: apiKeyId,
    name: "Helper",
    tokenHash: `hash-${workspaceId}`,
    createdBy: OPERATOR,
  });
  await owner.insert(apiKeyCredential).values({
    workspaceId,
    apiKeyId,
    kind: "access",
    tokenHash: `access-${workspaceId}`,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const draftId = uuidFor(workspaceId, 9);
  await owner.insert(draftReply).values({
    workspaceId,
    id: draftId,
    conversationId,
    apiKeyId,
    clientId: "draft",
    body: `draft of ${workspaceId}`,
  });
  await owner.insert(draftChangeRequest).values({
    workspaceId,
    draftId,
    operatorId: OPERATOR,
    clientId: "ask",
    instruction: "shorter",
  });
  await owner.insert(widgetSiteSeen).values({ workspaceId, origin: "https://app.example.com" });
  const outboundMessageId = uuidFor(workspaceId, 7);
  await owner.insert(outboundMessage).values({
    workspaceId,
    id: outboundMessageId,
    visitorId,
    authorApiKeyId: apiKeyId,
    senderKind: "author",
    body: `outbound secret of ${workspaceId}`,
    startConversation: "on_reply",
    show: "badge",
    ifConversationOpen: "hold",
    assignOnReply: false,
    sendEmail: false,
    dedupeKey: "welcome",
    clientId: "outbound",
    status: "sent",
  });
  await owner
    .insert(outboundDedupe)
    .values({ workspaceId, visitorId, dedupeKey: "welcome", outboundMessageId });
  const campaignId = uuidFor(workspaceId, 8);
  await owner.insert(campaign).values({
    workspaceId,
    id: campaignId,
    key: "welcome",
    name: `campaign of ${workspaceId}`,
    authorApiKeyId: apiKeyId,
    definition: {
      key: "welcome",
      name: "Welcome",
      trigger: { type: "api" },
      message: { body: "Hi" },
      presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
      delivery: { sendEmail: false },
      rules: { frequency: "once", businessHours: false, endsAt: null },
    },
  });
  await owner.insert(campaignRun).values({ workspaceId, campaignId, occurrence: new Date() });
  await owner.insert(campaignTrigger).values({ workspaceId, campaignId, field: "name" });
  await owner.insert(campaignDay).values({ workspaceId, campaignId, day: "2026-11-16", sent: 1 });
  await owner.insert(contactEvent).values({
    workspaceId,
    visitorId,
    name: "signup",
    count: 1,
    firstAt: new Date(),
    lastAt: new Date(),
  });
  const webhookId = uuidFor(workspaceId, 4);
  await owner.insert(webhook).values({
    workspaceId,
    id: webhookId,
    url: "https://hooks.example.com",
    secret: "whsec_test",
    events: ["message.created"],
  });
  await owner.insert(webhookDelivery).values({
    workspaceId,
    webhookId,
    eventId: uuidFor(workspaceId, 5),
    type: "message.created",
    conversationId,
    messageId,
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  owner = database.connect("migrator").db;
  app = database.connect("app").db;
  await owner.insert(operator).values([
    { id: OPERATOR, name: "Anna", email: "anna@example.com" },
    { id: REMOVED, name: "Ben", email: "ben@example.com" },
  ]);
  await seed(A);
  await seed(B);
});

afterAll(async () => {
  await database.drop();
});

describe("migrations", () => {
  test("a second run on the same database does nothing", async () => {
    await expect(database.migrate()).resolves.toBeUndefined();
  });

  test("the app role is not a superuser and owns no table", async () => {
    const roles = await owner.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = ${ROLES.app}`,
    );
    expect(roles.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    const owned = await owner.execute(
      sql`select tablename from pg_tables where schemaname = 'public' and tableowner = ${ROLES.app}`,
    );
    expect(owned.rows).toEqual([]);
  });

  test("the app role cannot change the schema or read the migration history", async () => {
    await expect(app.execute(sql`create table stolen (id int)`)).rejects.toThrow();
    await expect(
      app.execute(sql`alter table message disable row level security`),
    ).rejects.toThrow();
    await expect(app.execute(sql`select * from drizzle.__drizzle_migrations`)).rejects.toThrow();
  });

  test.each(["app", "worker"] as const)(
    "a connection of the %s role has lock and idle timeouts, and compiles no query",
    async (role) => {
      const { rows } = await database.connect(role, 1).pool.query<{
        lock: string;
        idle: string;
        jit: string;
      }>(`select current_setting('lock_timeout') as lock,
                 current_setting('idle_in_transaction_session_timeout') as idle,
                 current_setting('jit') as jit`);
      expect(rows).toEqual([{ lock: "5s", idle: "30s", jit: "off" }]);
    },
  );

  test("every foreign key has an index that starts with its columns, or a reason it needs none", async () => {
    // A parent's delete runs one lookup per row. With no index, each lookup reads the whole table.
    const small: Record<string, string> = {
      alert_delivery_operator_fk: "a member's removal, at most 5 members per workspace",
      conversation_assignee_fk: "a member's removal, which only the purge does",
      invite_created_by_fk: "a member's removal, a handful of invites per workspace",
      api_key_created_by_fk: "a member's removal, a handful of keys per workspace",
      webhook_created_by_operator_fk: "a member's removal, at most 5 webhooks per workspace",
      webhook_created_by_api_key_fk: "a key's delete, at most 5 webhooks per workspace",
      draft_reply_resolved_by_fk: "a member's removal, which only the purge does",
      draft_change_request_operator_fk: "a member's removal, which only the purge does",
      outbound_message_sender_fk: "a member's removal, which only the purge does",
      campaign_author_operator_fk: "a member's removal, which only the purge does",
      import_job_created_by_fk: "a member's removal, which only the purge does",
      imported_message_operator_fk: "a member's removal, which the purge does after the messages",
    };
    const result = await owner.execute<{ name: string }>(sql`
      select c.conname as name from pg_constraint c
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace
        and not exists (
          select 1 from pg_index i
          where i.indrelid = c.conrelid and i.indpred is null
            and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] @> c.conkey
            and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] <@ c.conkey
        )
      order by name`);
    expect(result.rows.map((row) => row.name).filter((name) => !(name in small))).toEqual([]);
    // A key that gains an index leaves the list.
    expect(
      Object.keys(small).filter((name) => !result.rows.some((row) => row.name === name)),
    ).toEqual([]);
  });

  test("the app's role adds the first backup key and never replaces it", async () => {
    const save = (value: string) =>
      sql`insert into instance_setting (key, value) values ('tenant-test-key', ${value})
          on conflict (key) do update set value = excluded.value`;
    const app = database.connect("app").db;
    await app.execute(
      sql`insert into instance_setting (key, value) values ('tenant-test-key', 'first')`,
    );
    await expect(app.execute(save("second"))).rejects.toMatchObject({ cause: { code: "42501" } });
    await owner.execute(sql`delete from instance_setting where key = 'tenant-test-key'`);
  });

  test("every public table except the global auth tables has a policy", async () => {
    const result = await owner.execute<{ tablename: string }>(
      sql`select tablename from pg_tables
          where schemaname = 'public' and not rowsecurity order by tablename`,
    );
    expect(result.rows.map((row) => row.tablename)).toEqual([
      "account",
      "instance_setting",
      "native_push_device",
      "operator",
      "operator_picture",
      "operator_two_factor",
      "push_subscription",
      "session",
      "telegram_chat",
      "telegram_pairing",
      "two_factor_removal",
      "verification",
      "worker_heartbeat",
    ]);
  });
});

describe("reads", () => {
  test.each(TENANT_TABLES.map((table, index) => [index, table] as const))(
    "table %i shows only the current workspace",
    async (_index, table) => {
      const rows = await withWorkspace(app, A, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.workspaceId === A)).toBe(true);
    },
  );

  test("the workspace table shows only the current workspace", async () => {
    const rows = await withWorkspace(app, A, (tx) => tx.select().from(workspace));
    expect(rows.map((row) => row.id)).toEqual([A]);
  });

  test.each(TENANT_TABLES.map((table, index) => [index, table] as const))(
    "table %i returns nothing with no context, and does not throw",
    async (_index, table) => {
      expect(await app.select().from(table)).toEqual([]);
    },
  );
});

describe("writes", () => {
  test("an insert for another workspace fails", async () => {
    await expect(
      withWorkspace(app, A, (tx) => tx.insert(visitor).values({ workspaceId: B, userId: "cross" })),
    ).rejects.toThrow();
  });

  test("an update cannot reach another workspace", async () => {
    const changed = await withWorkspace(app, A, (tx) =>
      tx.update(message).set({ body: "changed" }).where(eq(message.workspaceId, B)).returning(),
    );
    expect(changed).toEqual([]);
  });

  test("an update cannot move a row into another workspace", async () => {
    await expect(
      withWorkspace(app, A, (tx) =>
        tx.update(visitor).set({ workspaceId: B }).where(eq(visitor.workspaceId, A)),
      ),
    ).rejects.toThrow();
  });

  test("a delete cannot reach another workspace", async () => {
    const deleted = await withWorkspace(app, A, (tx) =>
      tx.delete(attachment).where(eq(attachment.workspaceId, B)).returning(),
    );
    expect(deleted).toEqual([]);
  });

  test("the app cannot change or delete the event feed", async () => {
    await expect(
      withWorkspace(app, A, (tx) => tx.update(event).set({ kind: "team.changed" })),
    ).rejects.toThrow();
    await expect(withWorkspace(app, A, (tx) => tx.delete(event))).rejects.toThrow();
  });
});

describe("the connection pool", () => {
  test("a reused connection behaves the same as a new one", async () => {
    const { db: single, pool } = database.connect("app", 1);
    expect(await single.select().from(visitor)).toEqual([]);
    await withWorkspace(single, A, (tx) => tx.select().from(visitor));
    expect(pool.totalCount).toBe(1);
    // This connection now returns an empty string for the setting, not NULL.
    const raw = await single.execute<{ value: string }>(
      sql`select current_setting('app.workspace_id', true) as value`,
    );
    expect(raw.rows).toEqual([{ value: "" }]);
    expect(await single.select().from(visitor)).toEqual([]);
  });

  test("commit clears the context", async () => {
    const { db: single } = database.connect("app", 1);
    await withWorkspace(single, A, (tx) => tx.select().from(visitor));
    expect(await single.select().from(visitor)).toEqual([]);
  });

  test("rollback clears the context", async () => {
    const { db: single } = database.connect("app", 1);
    await expect(
      withWorkspace(single, A, async () => {
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await single.select().from(visitor)).toEqual([]);
  });

  test("a nested call fails, so it cannot switch the outer workspace", async () => {
    await expect(
      withWorkspace(app, A, async (tx) => {
        // @ts-expect-error A transaction is not a Database, so this does not compile either.
        await withWorkspace(tx, B, (inner) => inner.select().from(visitor));
      }),
    ).rejects.toThrow("cannot run inside a transaction");
  });

  test("concurrent tenants on a small pool each see only their own rows", async () => {
    const { db: small } = database.connect("app", 3);
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, index) => {
        const workspaceId = index % 2 === 0 ? A : B;
        return withWorkspace(small, workspaceId, async (tx) => {
          await tx.execute(sql`select pg_sleep(0.005)`);
          const rows = await tx.select().from(message);
          return rows.every((row) => row.workspaceId === workspaceId) && rows.length > 0;
        });
      }),
    );
    expect(results.every(Boolean)).toBe(true);
  });
});

describe("foreign keys", () => {
  // The owner role bypasses the policies, as foreign key checks do.
  test("a conversation cannot use another workspace's visitor", async () => {
    await expect(
      owner.insert(conversation).values({ workspaceId: A, visitorId: uuidFor(B, 1) }),
    ).rejects.toThrow();
  });

  test("a message cannot join another workspace's conversation", async () => {
    await expect(
      owner.insert(message).values({
        workspaceId: A,
        conversationId: uuidFor(B, 2),
        seq: 90n,
        kind: "text",
        authorVisitorId: uuidFor(A, 1),
        clientId: "cross",
      }),
    ).rejects.toThrow();
  });

  test("a message author must belong to the workspace", async () => {
    await expect(
      owner.insert(message).values({
        workspaceId: A,
        conversationId: uuidFor(A, 2),
        seq: 91n,
        kind: "text",
        authorVisitorId: uuidFor(B, 1),
        clientId: "cross-visitor",
      }),
    ).rejects.toThrow();
    await expect(
      owner.insert(message).values({
        workspaceId: A,
        conversationId: uuidFor(A, 2),
        seq: 92n,
        kind: "text",
        authorOperatorId: REMOVED,
        clientId: "not-a-member",
      }),
    ).rejects.toThrow();
  });

  test("an attachment cannot use another workspace's message", async () => {
    await expect(
      owner.insert(attachment).values({
        workspaceId: A,
        messageId: uuidFor(B, 3),
        storageKey: "k",
        byteSize: 1,
        contentType: "image/png",
        width: 1,
        height: 1,
      }),
    ).rejects.toThrow();
  });
});

describe("message rules", () => {
  const base = { workspaceId: A, conversationId: uuidFor(A, 2), kind: "text" as const };
  let seq = 100n;
  const nextSeq = () => {
    seq += 1n;
    return seq;
  };

  test("a message has exactly one author", async () => {
    await expect(
      owner.insert(message).values({ ...base, seq: nextSeq(), clientId: "none" }),
    ).rejects.toThrow();
    await expect(
      owner.insert(message).values({
        ...base,
        seq: nextSeq(),
        authorVisitorId: uuidFor(A, 1),
        authorOperatorId: OPERATOR,
        clientId: "both",
      }),
    ).rejects.toThrow();
  });

  test("a client ID is unique per sender, not per workspace", async () => {
    await expect(
      owner
        .insert(message)
        .values({ ...base, seq: nextSeq(), authorVisitorId: uuidFor(A, 1), clientId: "first" }),
    ).rejects.toThrow();
    await expect(
      owner
        .insert(message)
        .values({ ...base, seq: nextSeq(), authorOperatorId: OPERATOR, clientId: "first" }),
    ).resolves.toBeDefined();
  });
});

describe("the operator lookup", () => {
  test("it lists active workspaces and skips a removed membership", async () => {
    await owner
      .insert(workspaceMember)
      .values({ workspaceId: B, operatorId: REMOVED, role: "member", removedAt: new Date() });
    expect(await operatorWorkspaces(app, REMOVED)).toEqual([]);
    const active = await operatorWorkspaces(app, OPERATOR);
    expect(active.map((row) => row.workspaceId).sort()).toEqual([A, B]);
  });
});

describe("the worker and backup roles", () => {
  test("the worker finds events across workspaces with no context", async () => {
    const { db: worker } = database.connect("worker");
    const rows = await worker.select().from(event);
    expect(new Set(rows.map((row) => row.workspaceId))).toEqual(new Set([A, B]));
  });

  test("the worker sees no message without a context, and only its own with one", async () => {
    const { db: worker } = database.connect("worker");
    expect(await worker.select().from(message)).toEqual([]);
    const rows = await withWorkspace(worker, B, (tx) => tx.select().from(message));
    expect(rows.every((row) => row.workspaceId === B)).toBe(true);
  });

  test("the worker cannot write a message", async () => {
    const { db: worker } = database.connect("worker");
    await expect(
      withWorkspace(worker, A, (tx) => tx.update(message).set({ body: "changed" })),
    ).rejects.toThrow();
  });

  test("a message sequence is unique in its workspace", async () => {
    await expect(
      owner.insert(message).values({
        workspaceId: A,
        conversationId: uuidFor(A, 2),
        seq: 1n,
        kind: "text",
        authorOperatorId: OPERATOR,
        clientId: "same-seq",
      }),
    ).rejects.toThrow();
  });

  test("the backup role can read the migration history", async () => {
    const { db: backup } = database.connect("backup");
    const rows = await backup.execute(sql`select id from drizzle.__drizzle_migrations`);
    expect(rows.rows.length).toBeGreaterThan(0);
    const sequence = await backup.execute(
      sql`select last_value from drizzle.__drizzle_migrations_id_seq`,
    );
    expect(sequence.rows).toHaveLength(1);
  });

  test("the backup role reads every workspace and writes nothing", async () => {
    const { db: backup } = database.connect("backup");
    const rows = await backup.select().from(message);
    expect(new Set(rows.map((row) => row.workspaceId))).toEqual(new Set([A, B]));
    await expect(backup.update(message).set({ body: "changed" })).rejects.toThrow();
  });
});
