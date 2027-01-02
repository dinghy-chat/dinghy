import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { seededRandom } from "../test/random.ts";
import { giveBack, writeHandoff } from "./bots.ts";
import { apiKey, conversation, message, operator, visitor, workspaceMember } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { sha256Hex } from "./identity.ts";
import { countWaiting, longWaits, waitingSince } from "./inbox-queries.ts";
import { deleteMessage, editMessage } from "./message-changes.ts";
import {
  appendMessage,
  assignConversation,
  ConversationClosedError,
  setConversationStatus,
  snoozeConversation,
} from "./messages.ts";
import { deleteConversations } from "./moderation.ts";
import { localStore } from "./storage.ts";
import { exportArchive, importArchive } from "./transfer.ts";
import { mergeBrowserVisitor } from "./visitor-merge.ts";
import { createWorkspace } from "./workspaces.ts";

const ANNA = "00000000-0000-4000-8000-0000000000a1";
const BO = "00000000-0000-4000-8000-0000000000b1";
const VISITORS = 8;
const ROUNDS = 60;
/** Writes that run at once in a round, each in a transaction of its own. */
const WRITES_AT_ONCE = 4;

const databases: TestDatabase[] = [];
let directory: string;
let db: Database;
let workerDb: Database;
let workspaceId: string;
let keyId: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "dinghy-waiting-"));
  const database = await createTestDatabase();
  databases.push(database);
  db = database.connect("app").db;
  workerDb = database.connect("worker").db;
  const owner = database.connect("migrator").db;
  workspaceId = (await createWorkspace(db, "Waits", ["https://app.example.com"])).id;
  await owner.insert(operator).values([
    { id: ANNA, name: "Anna", email: "anna@example.com" },
    { id: BO, name: "Bo", email: "bo@example.com" },
  ]);
  await owner.insert(workspaceMember).values([
    { workspaceId, operatorId: ANNA, role: "owner" },
    { workspaceId, operatorId: BO, role: "member" },
  ]);
  const [key] = await owner
    .insert(apiKey)
    .values({ workspaceId, name: "Bot", tokenHash: "bot", createdBy: ANNA, replyMode: "send" })
    .returning({ id: apiKey.id });
  keyId = key?.id ?? "";
});

afterAll(async () => {
  for (const database of databases) await database.drop();
  await rm(directory, { recursive: true, force: true });
});

function randomFrom(seed: number) {
  const next = seededRandom(seed);
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(next() * list.length)];
  return { next, pick };
}
type Random = ReturnType<typeof randomFrom>;

/** The rule without the column: the first visitor message since a reply or the visitor's reopen. */
const asReadFromMessages = sql`(
  select date_trunc('milliseconds', v.created_at) from message as v
  where v.workspace_id = c.workspace_id and v.conversation_id = c.id
    and v.kind in ('text', 'image', 'file') and v.deleted_at is null
    and v.author_visitor_id is not null
    and v.seq > coalesce((
      select max(r.seq) from message as r
      where r.workspace_id = c.workspace_id and r.conversation_id = c.id
        and case when r.kind = 'reopened' then r.author_visitor_id is not null
          else r.kind in ('text', 'image', 'file') and r.deleted_at is null
            and r.author_visitor_id is null end), -1)
  order by v.seq limit 1)`;

/** Fails on a conversation whose column differs from its messages, and on a wrong count. */
async function expectRight(at: Database) {
  await withWorkspace(at, workspaceId, async (tx) => {
    const wrong = await tx.execute(sql`
      select c.id, c.waiting_since as kept, ${asReadFromMessages} as expected
      from conversation as c where c.workspace_id = ${workspaceId}
        and c.waiting_since is distinct from ${asReadFromMessages}`);
    expect(wrong.rows).toEqual([]);
    for (const reader of [null, BO]) {
      const counted = await tx.execute<{ count: number }>(sql`
        select count(*)::int as count from conversation as c
        where c.workspace_id = ${workspaceId} and c.status = 'open'
          and (c.snoozed_at is null or c.snoozed_until <= now())
          and (${reader}::uuid is null or c.assignee_operator_id is null or c.assignee_operator_id = ${reader}::uuid)
          and (select m.author_visitor_id is not null from message as m
            where m.workspace_id = c.workspace_id and m.conversation_id = c.id
              and m.kind in ('text', 'image', 'file') and m.deleted_at is null
            order by m.seq desc limit 1)`);
      expect(await countWaiting(tx, workspaceId, reader)).toBe(counted.rows[0]?.count);
    }
  });
}

interface Chat {
  id: string;
  visitorId: string;
}
type Write = (tx: Transaction, chat: Chat, random: Random) => Promise<unknown>;

const byOperator = { kind: "operator" as const, operatorId: ANNA };
const words = () => ({ clientId: randomUUID(), body: "words" });

/** Any message of the conversation, a note or a status line too. */
async function anyMessage(tx: Transaction, chat: Chat, random: Random) {
  const rows = await tx
    .select({ id: message.id })
    .from(message)
    .where(and(eq(message.workspaceId, workspaceId), eq(message.conversationId, chat.id)))
    .orderBy(message.seq);
  return random.pick(rows)?.id ?? randomUUID();
}

const visitorWrites: Write = (tx, chat) =>
  appendMessage(tx, workspaceId, { kind: "visitor", visitorId: chat.visitorId }, words());
const operatorAnswers: Write = (tx, chat) =>
  appendMessage(tx, workspaceId, { ...byOperator, conversationId: chat.id }, words());
const deletes: Write = async (tx, chat, random) =>
  deleteMessage(tx, workspaceId, chat.id, await anyMessage(tx, chat, random), {
    operatorId: ANNA,
    mayDeleteAnyone: true,
  });

/** Every kind of write to a conversation or its messages. The first ones run more often. */
const WRITES: Record<string, Write> = {
  visitorWrites,
  visitorWritesAgain: visitorWrites,
  operatorAnswers,
  deletes,
  deletesMore: deletes,
  keyAnswers: (tx, chat) =>
    appendMessage(
      tx,
      workspaceId,
      { kind: "key", apiKeyId: keyId, conversationId: chat.id },
      words(),
    ),
  note: (tx, chat) =>
    appendMessage(
      tx,
      workspaceId,
      { ...byOperator, conversationId: chat.id },
      { ...words(), note: true },
    ),
  outbound: (tx, chat) =>
    appendMessage(
      tx,
      workspaceId,
      { ...byOperator, conversationId: chat.id },
      {
        ...words(),
        source: {
          via: "outbound",
          outbound: { id: randomUUID(), sendEmail: false, sender: "team" },
          mcp: false,
        },
      },
    ),
  edit: async (tx, chat, random) =>
    editMessage(tx, workspaceId, chat.id, await anyMessage(tx, chat, random), ANNA, {
      body: "other words",
    }),
  close: (tx, chat) => setConversationStatus(tx, workspaceId, chat.id, "closed", byOperator),
  reopen: (tx, chat) => setConversationStatus(tx, workspaceId, chat.id, "open", byOperator),
  snooze: (tx, chat) => snoozeConversation(tx, workspaceId, chat.id, { until: null }),
  snoozeThatEnded: (tx, chat) =>
    snoozeConversation(tx, workspaceId, chat.id, { until: new Date(0) }),
  unsnooze: (tx, chat) => snoozeConversation(tx, workspaceId, chat.id, null),
  assign: (tx, chat, random) =>
    assignConversation(tx, workspaceId, chat.id, random.pick([ANNA, BO, null]) ?? null),
  handoff: (tx, chat) =>
    writeHandoff(tx, workspaceId, { apiKeyId: keyId, source: undefined }, chat.id, {
      clientId: randomUUID(),
      reason: "asked",
      visitorMessage: "A person comes",
    }),
  giveBack: (tx, chat) => giveBack(tx, workspaceId, chat.id),
  merge: async (tx, chat) => {
    const token = randomUUID();
    // Signed-in visitors never merge into another, so a second merge of one changes nothing.
    await tx
      .update(visitor)
      .set({ tokenHash: sha256Hex(token), tokenUsedAt: new Date() })
      .where(
        and(
          eq(visitor.workspaceId, workspaceId),
          eq(visitor.id, chat.visitorId),
          isNull(visitor.userId),
        ),
      );
    const [target] = await tx
      .insert(visitor)
      .values({ workspaceId, userId: randomUUID() })
      .returning({ id: visitor.id });
    await mergeBrowserVisitor(tx, workspaceId, target?.id ?? "", token);
  },
  deleteConversation: (tx, chat, random) =>
    random.next() < 0.3 ? deleteConversations(tx, workspaceId, [chat]) : Promise.resolve(),
  // The release before the column still runs during an upgrade. It writes the message and the
  // conversation as before, and knows no column to set.
  oldReleaseSends: async (tx, chat, random) => {
    const isVisitor = random.next() < 0.5;
    await tx.execute(sql`
      with taken as (update workspace set event_seq = event_seq + 1
        where id = ${workspaceId} returning event_seq),
      touched as (update conversation set updated_at = now()
        where workspace_id = ${workspaceId} and id = ${chat.id})
      insert into message (workspace_id, conversation_id, seq, kind, author_visitor_id,
        author_operator_id, client_id, body)
      select ${workspaceId}, c.id, event_seq, ${random.pick(["text", "image", "file", "note"])}::message_kind,
        case when ${isVisitor} then c.visitor_id end, case when not ${isVisitor} then ${ANNA}::uuid end,
        ${randomUUID()}, 'words'
      from taken, conversation as c where c.workspace_id = ${workspaceId} and c.id = ${chat.id}`);
  },
  // As the demo's data does.
  backdates: async (tx, chat, random) =>
    tx.execute(sql`
      update message set created_at = created_at - interval '1 hour'
      where workspace_id = ${workspaceId} and id = ${await anyMessage(tx, chat, random)}`),
};

describe("conversation.waiting_since", () => {
  test("agrees with the messages after every kind of write, also at the same time", async () => {
    const random = randomFrom(20261225);
    const names = Object.keys(WRITES);
    const done = new Set<string>();
    for (let round = 0; round < ROUNDS; round++) {
      await withWorkspace(db, workspaceId, async (tx) => {
        const missing = VISITORS - (await tx.$count(conversation));
        for (let index = 0; index < missing; index++) {
          const [made] = await tx
            .insert(visitor)
            .values({ workspaceId, tokenHash: randomUUID() })
            .returning({ id: visitor.id });
          if (made === undefined) throw new Error("The visitor insert returned no row");
          await appendMessage(tx, workspaceId, { kind: "visitor", visitorId: made.id }, words());
        }
      });
      const chats = await withWorkspace(db, workspaceId, (tx) =>
        tx
          .select({ id: conversation.id, visitorId: conversation.visitorId })
          .from(conversation)
          .where(eq(conversation.workspaceId, workspaceId))
          .orderBy(conversation.id),
      );
      const ran = Array.from({ length: WRITES_AT_ONCE }, () => {
        const name = random.pick(names) ?? "";
        return { name, chat: random.pick(chats), own: randomFrom(random.next() * 2 ** 32) };
      }).map(async ({ name, chat, own }) => {
        const write = WRITES[name];
        if (write === undefined || chat === undefined) throw new Error(`No write ${name}`);
        try {
          await withWorkspace(db, workspaceId, (tx) => write(tx, chat, own));
          done.add(name);
        } catch (error) {
          // The writes race, so one can find its conversation closed or deleted.
          const left = await withWorkspace(db, workspaceId, (tx) =>
            tx.$count(conversation, eq(conversation.id, chat.id)),
          );
          if (left > 0 && !(error instanceof ConversationClosedError))
            throw new Error(name, { cause: error });
        }
      });
      await Promise.all(ran);
      await expectRight(db);
    }
    expect([...done].sort()).toEqual(names.sort());
  }, 60_000);

  test("a visitor who reopens a closed conversation starts a new wait, and a teammate does not", async () => {
    const visitorId = randomUUID();
    const visitorSends = () =>
      withWorkspace(db, workspaceId, (tx) =>
        appendMessage(tx, workspaceId, { kind: "visitor", visitorId }, words()),
      );
    await withWorkspace(db, workspaceId, (tx) =>
      tx.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: randomUUID() }),
    );
    const { message: thanks } = await visitorSends();
    const { conversationId } = thanks;
    const setStatus = (status: "open" | "closed") =>
      withWorkspace(db, workspaceId, (tx) =>
        setConversationStatus(tx, workspaceId, conversationId, status, byOperator),
      );
    const wait = async () => {
      const waiting = await withWorkspace(db, workspaceId, (tx) =>
        waitingSince(tx, workspaceId, [conversationId]),
      );
      const alerts = await withWorkspace(workerDb, workspaceId, (tx) =>
        longWaits(tx, workspaceId, {
          minutes: 0,
          since: sql`'-infinity'::timestamptz`,
          assignees: undefined,
          limit: 1000,
        }),
      );
      return {
        since: waiting.get(conversationId)?.since,
        alertsFor: alerts.find((one) => one.conversationId === conversationId)?.messageId,
      };
    };
    const from = (one: typeof thanks) => ({
      since: new Date(one.createdAt).toISOString(),
      alertsFor: one.id,
    });

    await setStatus("closed");
    await setStatus("open");
    expect(await wait()).toEqual(from(thanks));

    await setStatus("closed");
    const { message: question } = await visitorSends();
    expect(question.conversationId).toBe(conversationId);
    await visitorSends();
    expect(await wait()).toEqual(from(question));
  });

  test("an import fills it from the messages", async () => {
    const store = localStore(directory);
    await withWorkspace(db, workspaceId, async (tx) => {
      const visitorId = randomUUID();
      await tx.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: randomUUID() });
      await appendMessage(tx, workspaceId, { kind: "visitor", visitorId }, words());
    });
    const open = () => exportArchive(db, store, workspaceId);

    const target = await createTestDatabase();
    databases.push(target);
    const targetDb = target.connect("app").db;
    await importArchive(targetDb, store, open);
    await expectRight(targetDb);
    const waits = (at: Database) =>
      withWorkspace(at, workspaceId, (tx) =>
        tx.$count(
          conversation,
          and(eq(conversation.workspaceId, workspaceId), sql`waiting_since is not null`),
        ),
      );
    const imported = await waits(targetDb);
    expect(imported).toBe(await waits(db));
    expect(imported).toBeGreaterThan(0);
  });
});
