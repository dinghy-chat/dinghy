import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { untilWaiting } from "../test/locks.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { SITE, visitorSays, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import * as schema from "./db/schema.ts";
import {
  conversation,
  type EventKind,
  event,
  message,
  subscription,
  webhook,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { lockVisitors } from "./journey.ts";
import { noLive, OPERATORS } from "./live.ts";
import { lockWorkspace } from "./messages.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });

let database: TestDatabase;
let owner: Database;
let auth: Auth;
let app: App;
const writes: string[] = [];
const visitorWakes: string[] = [];
/** The workspaces whose operator streams were woken, once per wake. */
const operatorWakes: string[] = [];

const inSpace = (workspaceId: string, path: string) =>
  `/v1/operator/workspaces/${workspaceId}${path}`;

type Result = "ok" | "not_found" | "unchanged";

/** A workspace with an owner, a member and `count` conversations, each from its own visitor. */
async function team(count: number) {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const person = (role: "owner" | "member") =>
    signedInOperator({ app, auth, owner, workspaceId: space.id, role });
  const boss = await person("owner");
  const member = await person("member");
  const visitors = await Promise.all(
    Array.from({ length: count }, (_, index) =>
      visitorStarts(app, space.publicKey, `Question ${index}`),
    ),
  );
  const ids = visitors.map((one) => one.conversationId);
  const bulk = (cookie: string, body: Record<string, unknown>) =>
    asOperator(app, cookie, "POST", inSpace(space.id, "/conversations/bulk"), body);
  /** The results of a bulk call that answered 200, in order. */
  const results = async (
    cookie: string,
    body: Record<string, unknown> & { conversationIds: string[] },
  ) => {
    const response = await bulk(cookie, body);
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      results: { conversationId: string; result: Result }[];
    };
    expect(answer.results.map((one) => one.conversationId)).toEqual([
      ...new Set(body.conversationIds),
    ]);
    return answer.results.map((one) => one.result);
  };
  return { space, boss, member, visitors, ids, bulk, results };
}

const eventsOf = async (workspaceId: string, kind: EventKind) => {
  const rows = await owner
    .select({ payload: event.payload })
    .from(event)
    .where(and(eq(event.workspaceId, workspaceId), eq(event.kind, kind)));
  return rows.map(({ payload }) => (payload as { conversationId: string }).conversationId).sort();
};

beforeAll(async () => {
  database = await createTestDatabase();
  const db = drizzle(database.connect("app", 20).pool, {
    schema,
    logger: {
      logQuery(query) {
        const write = query.match(
          /^(?:update|insert into) "(?:workspace|conversation|message|event)"/,
        );
        if (write) writes.push(write[0]);
      },
    },
  });
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  const live = {
    ...noLive,
    wake(workspaceId: string, subscriber: string) {
      if (subscriber === OPERATORS) operatorWakes.push(workspaceId);
      else visitorWakes.push(subscriber);
    },
  };
  app = createApp({ db, logger, auth, live, checks: { postgres: ok, valkey: ok } });
}, 30_000);

afterAll(() => database.drop());

describe("bulk actions", () => {
  test("close writes lines and events in request order, leaving gaps for unchanged chats", async () => {
    const { space, member, visitors, ids, results } = await team(3);
    const [first, second, third] = ids as [string, string, string];
    const close = (conversationIds: string[]) =>
      results(member.cookie, { action: "close", conversationIds });
    expect(await close([second])).toEqual(["ok"]);
    await owner.insert(webhook).values({
      workspaceId: space.id,
      url: "https://hooks.example.com/in",
      secret: "whsec_test",
      events: ["conversation.closed"],
    });
    const before = visitorWakes.length;
    writes.length = 0;
    expect(await close([third, randomUUID(), second, third, first])).toEqual([
      "ok",
      "not_found",
      "unchanged",
      "ok",
    ]);
    expect(writes).toEqual([
      'update "workspace"',
      'update "conversation"',
      'insert into "message"',
      'insert into "event"',
    ]);
    expect(visitorWakes.slice(before)).toEqual([visitors[2]?.visitorId, visitors[0]?.visitorId]);

    const lines = await owner
      .select()
      .from(message)
      .where(and(eq(message.workspaceId, space.id), eq(message.kind, "closed")))
      .orderBy(message.seq);
    expect(lines.map((line) => line.conversationId)).toEqual([second, third, first]);
    const start = lines[0]?.seq ?? 0n;
    expect(lines.map((line) => line.seq)).toEqual([start, start + 1n, start + 3n]);
    const events = await owner
      .select()
      .from(event)
      .where(and(eq(event.workspaceId, space.id), eq(event.kind, "conversation.closed")))
      .orderBy(event.seq);
    expect(events).toHaveLength(lines.length);
    for (const [index, line] of lines.entries()) {
      expect(line.authorOperatorId).toBe(member.id);
      expect(line.clientId).toBe(`status:${line.seq}`);
      expect(events[index]).toMatchObject({
        seq: line.seq,
        payload: { conversationId: line.conversationId, messageId: line.id },
        needsAlert: true,
        needsWebhook: index > 0,
      });
    }
  });

  test("concurrent closes in opposite orders change each chat once and retries wake nobody", async () => {
    const { space, member, ids, results } = await team(5);
    const close = (conversationIds: string[]) =>
      results(member.cookie, { action: "close", conversationIds });
    const before = visitorWakes.length;
    const operators = operatorWakes.length;
    const answers = await Promise.all([close(ids), close(ids.toReversed())]);
    expect(answers).toContainEqual(ids.map(() => "ok"));
    expect(answers).toContainEqual(ids.map(() => "unchanged"));
    writes.length = 0;
    expect(await close([randomUUID()])).toEqual(["not_found"]);
    expect(writes).toEqual([]);
    expect(await close(ids)).toEqual(ids.map(() => "unchanged"));
    expect(writes).toEqual(['update "workspace"', 'update "conversation"']);
    expect(visitorWakes.length - before).toBe(ids.length);
    expect(operatorWakes.slice(operators)).toEqual([space.id]);
    expect(await eventsOf(space.id, "conversation.closed")).toEqual(ids.toSorted());
  });

  test("handoff rechecks ownership and waiting status and adds one private note on retry", async () => {
    const { space, boss, member, ids, results } = await team(3);
    await results(member.cookie, {
      action: "assign",
      operatorId: member.id,
      conversationIds: ids.slice(0, 2),
    });
    await results(member.cookie, { action: "close", conversationIds: ids.slice(1, 2) });
    const request = {
      action: "handoff",
      operatorId: boss.id,
      conversationIds: ids,
      note: "Check with the courier",
      clientId: randomUUID(),
    };
    expect(await results(member.cookie, request)).toEqual(["ok", "unchanged", "unchanged"]);
    expect(await results(member.cookie, request)).toEqual(["unchanged", "unchanged", "unchanged"]);
    const notes = await owner
      .select({ kind: message.kind, id: message.conversationId })
      .from(message)
      .where(and(eq(message.workspaceId, space.id), eq(message.body, request.note)));
    expect(notes).toEqual([{ kind: "note", id: ids[0] }]);
    expect(
      await results(boss.cookie, {
        ...request,
        clientId: randomUUID(),
        operatorId: null,
        note: "",
      }),
    ).toEqual(["ok", "unchanged", "unchanged"]);
  });
  test("an assignment skips a member removed while the request waited", async () => {
    const { space, boss, member, ids, results } = await team(2);
    const assigning = await withWorkspace(owner, space.id, async (tx) => {
      await lockWorkspace(tx, space.id);
      await tx
        .update(workspaceMember)
        .set({ removedAt: new Date() })
        .where(
          and(eq(workspaceMember.workspaceId, space.id), eq(workspaceMember.operatorId, member.id)),
        );
      const pending = results(boss.cookie, {
        action: "assign",
        operatorId: member.id,
        conversationIds: ids,
      });
      await untilWaiting(owner);
      return { pending };
    });
    expect(await assigning.pending).toEqual(["unchanged", "unchanged"]);
    const rows = await owner
      .select({ assignee: conversation.assigneeOperatorId })
      .from(conversation)
      .where(eq(conversation.workspaceId, space.id));
    expect(rows).toEqual([{ assignee: null }, { assignee: null }]);
  });

  test("assign sets a member, and refuses someone who is not one", async () => {
    const { space, boss, member, ids, bulk, results } = await team(2);
    const assign = (operatorId: string | null) =>
      results(member.cookie, { action: "assign", conversationIds: ids, operatorId });
    const handled = async (assignee: string | null) => {
      const rows = await owner
        .select({ assignee: conversation.assigneeOperatorId, humanSince: conversation.humanSince })
        .from(conversation)
        .where(eq(conversation.workspaceId, space.id));
      return rows.every((row) => row.assignee === assignee && row.humanSince !== null);
    };
    expect(await assign(boss.id)).toEqual(["ok", "ok"]);
    expect(await handled(boss.id)).toBe(true);
    // With no assignee and no person handling it, an assign to nobody still makes a person handle it.
    await owner
      .update(conversation)
      .set({ assigneeOperatorId: null, humanSince: null })
      .where(eq(conversation.workspaceId, space.id));
    expect(await assign(null)).toEqual(["ok", "ok"]);
    expect(await handled(null)).toBe(true);
    const stranger = await bulk(member.cookie, {
      action: "assign",
      conversationIds: ids,
      operatorId: randomUUID(),
    });
    expect(stranger.status).toBe(400);
    expect(await stranger.json()).toMatchObject({ error: { code: "not_a_member" } });
  });

  test("label puts one label on each, and refuses a missing label", async () => {
    const { space, member, ids, bulk, results } = await team(2);
    const made = await asOperator(app, member.cookie, "POST", inSpace(space.id, "/labels"), {
      name: "Billing",
    });
    const { id: labelId } = (await made.json()) as { id: string };
    const [first] = ids as [string, string];
    await asOperator(
      app,
      member.cookie,
      "PUT",
      inSpace(space.id, `/conversations/${first}/labels/${labelId}`),
    );
    expect(
      await results(member.cookie, { action: "label", conversationIds: ids, labelId }),
    ).toEqual(["unchanged", "ok"]);
    expect(await eventsOf(space.id, "conversation.labeled")).toEqual(ids.toSorted());
    const missing = await bulk(member.cookie, {
      action: "label",
      conversationIds: ids,
      labelId: randomUUID(),
    });
    expect(missing.status).toBe(404);
  });

  test("a bulk label writes one batch and records changes in request order only once", async () => {
    const { space, member, ids } = await team(3);
    const made = await asOperator(app, member.cookie, "POST", inSpace(space.id, "/labels"), {
      name: "Batch",
    });
    const { id: labelId } = (await made.json()) as { id: string };
    const queries: string[] = [];
    const db = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
    });
    const ok = async () => {};
    const traced = createApp({ db, auth, logger, checks: { postgres: ok, valkey: ok } });
    const conversationIds = ids.toReversed();
    const add = () =>
      asOperator(traced, member.cookie, "POST", inSpace(space.id, "/conversations/bulk"), {
        action: "label",
        labelId,
        conversationIds,
      });
    expect((await add()).status).toBe(200);
    expect(queries.filter((q) => q.startsWith('insert into "conversation_label"'))).toHaveLength(1);
    expect((await add()).status).toBe(200);
    const rows = await owner
      .select({ payload: event.payload })
      .from(event)
      .where(and(eq(event.workspaceId, space.id), eq(event.kind, "conversation.labeled")))
      .orderBy(event.seq);
    expect(rows.map((row) => row.payload)).toEqual(
      conversationIds.map((conversationId) => ({ conversationId, labelId, added: true })),
    );
  });

  test("mark_read reads each up to its newest message, for the caller only", async () => {
    const { space, boss, member, ids, results } = await team(2);
    const unread = async (cookie: string) => {
      const response = await asOperator(app, cookie, "GET", inSpace(space.id, "/conversations"));
      const { conversations } = (await response.json()) as { conversations: { unread: boolean }[] };
      return conversations.map((one) => one.unread);
    };
    expect(await unread(member.cookie)).toEqual([true, true]);
    expect(await results(member.cookie, { action: "mark_read", conversationIds: ids })).toEqual([
      "ok",
      "ok",
    ]);
    expect(await unread(member.cookie)).toEqual([false, false]);
    expect(await unread(boss.cookie)).toEqual([true, true]);
    expect(await results(member.cookie, { action: "mark_read", conversationIds: ids })).toEqual([
      "unchanged",
      "unchanged",
    ]);
  });

  test("each batch wakes the operators once it commits", async () => {
    const { space, member, ids, results } = await team(30);
    const wakes = () => operatorWakes.filter((one) => one === space.id).length;
    const before = wakes();
    await results(member.cookie, { action: "close", conversationIds: ids });
    // 30 conversations are two batches, so a later batch's failure cannot hide the first one.
    expect(wakes() - before).toBe(2);
  });

  test("a read-only or suspended workspace allows only mark_read", async () => {
    const { space, member, ids, bulk, results } = await team(1);
    const refusedCode = async (body: Record<string, unknown>, status: number) => {
      const response = await bulk(member.cookie, body);
      expect(response.status).toBe(status);
      return ((await response.json()) as { error: { code: string } }).error.code;
    };
    await owner
      .insert(subscription)
      .values({ workspaceId: space.id, stripeCustomerId: "cus_test", readOnlyAt: new Date() });
    expect(await refusedCode({ action: "close", conversationIds: ids }, 402)).toBe("read_only");
    expect(await results(member.cookie, { action: "mark_read", conversationIds: ids })).toEqual([
      "ok",
    ]);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    expect(await refusedCode({ action: "delete", conversationIds: ids }, 403)).toBe("suspended");
    expect(await results(member.cookie, { action: "mark_read", conversationIds: ids })).toEqual([
      "unchanged",
    ]);
  });

  test("delete is for owners and admins, and goes in batches", async () => {
    const { space, boss, member, ids, bulk, results } = await team(30);
    const deleteAll = (cookie: string) =>
      results(cookie, { action: "delete", conversationIds: ids });
    const refused = await bulk(member.cookie, { action: "delete", conversationIds: ids });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "forbidden" } });
    expect(await eventsOf(space.id, "conversation.deleted")).toHaveLength(0);
    expect(new Set(await deleteAll(boss.cookie))).toEqual(new Set(["ok"]));
    expect(await deleteAll(boss.cookie)).toEqual(Array(30).fill("not_found"));
    expect(await eventsOf(space.id, "conversation.deleted")).toEqual(ids.toSorted());
    const left = await owner
      .select({ id: conversation.id })
      .from(conversation)
      .where(inArray(conversation.id, ids));
    expect(left).toEqual([]);
  });

  test("overlapping deletes report and announce each conversation only once", async () => {
    const { space, boss, visitors, ids, results } = await team(2);
    const requests = await withWorkspace(owner, space.id, async (tx) => {
      await lockVisitors(
        tx,
        space.id,
        visitors.map((v) => v.visitorId),
      );
      const remove = () => results(boss.cookie, { action: "delete", conversationIds: ids });
      const pending = [remove(), remove()];
      await untilWaiting(owner, 2);
      return pending;
    });
    expect((await Promise.all(requests)).sort()).toEqual([
      ["not_found", "not_found"],
      ["ok", "ok"],
    ]);
    expect(await eventsOf(space.id, "conversation.deleted")).toEqual(ids.toSorted());
  });

  test("a delete and the visitors' messages at the same time all finish", async () => {
    const { boss, visitors, ids, space, results } = await team(30);
    // The delete locks the visitors in ID order before the workspace, as each send does, so the
    // sends wait or go to a new conversation, and nothing deadlocks.
    await Promise.all([
      results(boss.cookie, { action: "delete", conversationIds: ids }),
      ...visitors.map((one) => visitorSays(app, space.publicKey, one.token, "Still there?")),
    ]);
  });

  test("two reads of the same conversations in another order both finish", async () => {
    const { member, ids, results } = await team(20);
    const reads = await Promise.all([
      results(member.cookie, { action: "mark_read", conversationIds: ids }),
      results(member.cookie, { action: "mark_read", conversationIds: ids.toReversed() }),
    ]);
    // The two take turns, so each conversation moves once.
    expect(reads.flat().filter((one) => one === "ok")).toHaveLength(ids.length);
  });

  test("an empty list, more than 100 IDs and an unknown action are refused", async () => {
    const { member, bulk } = await team(0);
    const tooMany = Array.from({ length: 101 }, () => randomUUID());
    for (const body of [
      { action: "close", conversationIds: [] },
      { action: "close", conversationIds: tooMany },
      { action: "reply", conversationIds: [randomUUID()] },
      { action: "assign", conversationIds: [randomUUID()] },
    ]) {
      expect((await bulk(member.cookie, body)).status).toBe(400);
    }
  });
});
