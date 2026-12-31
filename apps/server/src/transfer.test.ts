import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { pino } from "pino";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, NODE_COMPILE_CACHE, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { jpeg, png } from "../test/images.ts";
import { setReplyMode } from "../test/keys.ts";
import { addOperator, openSignInLink, signIn as signInTo } from "../test/operators.ts";
import { asOperator, ORIGIN, withKey } from "../test/requests.ts";
import { readStream } from "../test/sse.ts";
import { newVisitor, SITE, visitorStarts, widgetHeaders } from "../test/visitors.ts";
import { FORMER_MEMBER_NAME } from "./account-delete.ts";
import { type App, createApp } from "./app.ts";
import { readTar, tarEnd, tarEntry, tarHeader, tarPadding } from "./archive.ts";
import { type Auth, createAuth } from "./auth.ts";
import { newGeneration } from "./db/migrate.ts";
import {
  apiKey,
  article,
  articleVote,
  attachment,
  automation,
  businessHours,
  campaign,
  conversation,
  conversationLabel,
  conversationRead,
  emailStop,
  event,
  helpCenter,
  helpCollection,
  helpDeleted,
  helpMiss,
  helpOldPage,
  helpRedirect,
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importJob,
  label,
  message,
  operator,
  outboundDedupe,
  outboundMessage,
  pageView,
  savedReply,
  visitor,
  widgetSettings,
  workspace,
  workspaceLogo,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { writePage } from "./imports/writer.ts";
import { NO_LIMITS } from "./limits.ts";
import { CURSOR_PATTERN } from "./messages.ts";
import { localStore, type ObjectStore, smallKey } from "./storage.ts";
import { exportArchive, ImportError, importArchive } from "./transfer.ts";
import { createUploads } from "./uploads.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

const logger = pino({ level: "silent" });
const ok = async () => {};

interface Install {
  database: TestDatabase;
  db: Database;
  owner: Database;
  directory: string;
  store: ObjectStore;
  app: App;
  auth: Auth;
}

const installs: Install[] = [];
const SNOOZED_AT = new Date("2026-11-12T10:00:00.000Z");
const SNOOZED_UNTIL = new Date("2030-01-07T09:00:00.000Z");
const BUSINESS_HOURS = {
  enabled: true,
  timeZone: "Europe/Paris",
  week: { mon: [["09:00", "18:00"]], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
};
/** The installs that a beforeAll made for several tests. */
let keptInstalls = 0;

/** A whole server's data: its own database and its own image directory. */
async function freshInstall(): Promise<Install> {
  const database = await createTestDatabase();
  const db = database.connect("app", 5).db;
  const owner = database.connect("migrator").db;
  const directory = await mkdtemp(join(tmpdir(), "dinghy-transfer-"));
  const store = localStore(directory);
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const app = createApp({
    alerts: { emailAvailable: false, secret: AUTH_SECRET },
    auth,
    checks: { postgres: ok, valkey: ok },
    db,
    uploads: createUploads({ store, secret: AUTH_SECRET, publicUrl: PUBLIC_URL }),
    logger,
    publicUrl: PUBLIC_URL,
  });
  const install = { database, db, owner, directory, store, app, auth };
  installs.push(install);
  return install;
}

const addPerson = (
  install: Install,
  workspaceId: string,
  role: "owner" | "admin" | "member",
  email = `${role}-${randomUUID()}@example.com`,
) =>
  addOperator({
    owner: install.owner,
    email,
    workspaceId,
    role,
  });

const signIn = (install: Install, email: string) => signInTo(install.app, install.auth, email);

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  return Buffer.concat(parts);
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

const files = async (directory: string) =>
  (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

interface Source {
  install: Install;
  space: NewWorkspace;
  other: NewWorkspace;
  ownerEmail: string;
  token: string;
  visitorId: string;
  conversationId: string;
  agentId: string;
  agentEmail: string;
  key: { id: string; token: string };
}

/** A workspace with text, an image from each side, an assignment and a removed operator. */
async function makeSource(): Promise<Source> {
  const install = await freshInstall();
  const { app, db, owner } = install;
  const space = await createWorkspace(db, "Acme", [SITE]);
  const other = await createWorkspace(db, "Other company", [SITE]);
  const boss = await addPerson(install, space.id, "owner");
  const agent = await addPerson(install, space.id, "member");
  const gone = await addPerson(install, space.id, "member");
  const cookie = await signIn(install, boss.email);
  const { visitorId, token, conversationId } = await visitorStarts(
    app,
    space.publicKey,
    "Secret from the visitor",
    {
      clientId: "from-visitor",
      page: `${SITE}/pricing?ref=ad`,
    },
  );
  const inSpace = `/v1/operator/workspaces/${space.id}`;
  await app.request(`/v1/widget/${space.publicKey}/uploads?clientId=visitor-image`, {
    method: "POST",
    headers: { origin: SITE, authorization: `Bearer ${token}`, "content-type": "image/png" },
    body: await png(4, 3),
  });
  const write = (method: string, path: string, body: unknown) =>
    asOperator(app, cookie, method, `${inSpace}${path}`, body);
  await app.request(`${inSpace}/widget/logo`, {
    method: "PUT",
    headers: { cookie, origin: ORIGIN, "content-type": "image/png" },
    body: await png(4, 3),
  });
  await write("POST", `/conversations/${conversationId}/messages`, {
    clientId: "from-operator",
    body: "Reply from the owner",
  });
  await app.request(`${inSpace}/conversations/${conversationId}/uploads?clientId=operator-image`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "image/png" },
    body: await png(4, 3),
  });
  const key = (await (await write("POST", "/api-keys", { name: "Helper bot" })).json()) as {
    id: string;
    token: string;
  };
  await setReplyMode(owner, key.id, "send");
  await withKey(app, key.token, "POST", `${inSpace}/outbound-messages`, {
    clientId: "welcome",
    visitor: { id: visitorId },
    body: "Need a hand with the setup?",
    buttons: [{ label: "Yes", value: "yes" }],
    delay: "1h",
    dedupeKey: "welcome",
  });
  // The owner's reply took the conversation, so it goes back to the bot first.
  await write("POST", `/conversations/${conversationId}/give-back`, {});
  const messagesPath = `${inSpace}/conversations/${conversationId}/messages`;
  await withKey(app, key.token, "POST", messagesPath, {
    clientId: "from-key",
    body: "Reply from the bot",
  });
  await withKey(app, key.token, "POST", messagesPath, {
    clientId: "note-from-key",
    body: "Asked about **pricing**",
    note: true,
  });
  // A note that mentions a member, which names an operator, and a saved reply.
  await write("POST", `/conversations/${conversationId}/messages`, {
    clientId: "note-from-owner",
    body: "@Agent please follow up",
    note: true,
    mentions: [agent.id],
  });
  await write("POST", "/saved-replies", { shortcut: "hello", body: "Hi there!" });
  await write("PUT", "/business-hours", BUSINESS_HOURS);
  // A campaign sent as a member, while every campaign is paused, with a gap of its own.
  await write("PUT", "/campaigns/by-key/welcome", {
    key: "welcome",
    name: "Welcome",
    trigger: { type: "api" },
    message: { sender: { operatorId: agent.id }, body: "Welcome!" },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    variants: [
      { key: "a", weight: 1, message: { sender: { operatorId: agent.id }, body: "Hi!" } },
      { key: "b", weight: 1 },
    ],
  });
  await write("PATCH", "/alerts", { replyEmailDelayMinutes: 0 });
  await write("PUT", "/campaign-settings", { paused: true, gapHours: 6 });
  await write("PUT", "/pinned-details", { name: "plan", pinned: true });
  const billing = (await (
    await write("POST", "/labels", { name: "Billing", color: "blue" })
  ).json()) as {
    id: string;
  };
  await write("POST", "/labels", { name: "Unused" });
  await write("POST", "/articles", { title: "Refunds", body: "Open Billing.", isPublished: true });
  await write("PUT", "/automations", {
    assignInTurn: true,
    waitAlertMinutes: 30,
    pageLabels: [{ page: "/pricing*", labelId: billing.id }],
  });
  await write("PUT", `/conversations/${conversationId}/labels/${billing.id}`, {});
  // Assigned after the bot's turn, as giving it back clears the assignee.
  await write("PUT", `/conversations/${conversationId}/assignee`, { operatorId: agent.id });
  await app.request(`/v1/widget/${space.publicKey}/context`, {
    method: "POST",
    headers: widgetHeaders(SITE, token),
    body: JSON.stringify({ context: { plan: "pro", seats: 3 }, locale: "fr" }),
  });
  await owner
    .update(workspaceMember)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMember.operatorId, gone.id));
  await owner
    .update(conversation)
    .set({
      snoozedAt: SNOOZED_AT,
      snoozedUntil: SNOOZED_UNTIL,
      startedBy: "team",
      transcriptSentSeq: 7n,
    })
    .where(eq(conversation.id, conversationId));
  await owner.update(visitor).set({ emailedSeq: 5n }).where(eq(visitor.id, visitorId));
  await owner.insert(emailStop).values({ workspaceId: space.id, addressHash: "a".repeat(64) });
  await owner
    .update(widgetSettings)
    .set({
      title: "Ask Acme",
      greeting: "Hello there",
      away: "Back soon",
      accent: "#1f6bff",
      theme: "dark",
      launcher: "bubble",
    })
    .where(eq(widgetSettings.workspaceId, space.id));
  await app.request(`/v1/widget/${space.publicKey}/page`, {
    method: "POST",
    headers: widgetHeaders(SITE, token),
    body: JSON.stringify({ page: `${SITE}/docs?ref=ad`, title: "Docs" }),
  });

  // Another workspace on the same install, which must stay out of the export.
  await visitorStarts(app, other.publicKey, "Belongs to the other company", { clientId: "other" });
  return {
    install,
    space,
    other,
    ownerEmail: boss.email,
    token,
    visitorId,
    conversationId,
    agentId: agent.id,
    agentEmail: agent.email,
    key,
  };
}

let source: Source;
let archive: Buffer;

beforeAll(async () => {
  source = await makeSource();
  archive = await collect(exportArchive(source.install.db, source.install.store, source.space.id));
  keptInstalls = installs.length;
}, 30_000);

afterAll(async () => {
  for (const install of installs) await install.database.drop();
});

// Each test's installs close when it ends, because Postgres allows a limited number of connections.
afterEach(async () => {
  for (const install of installs.splice(keptInstalls)) await install.database.drop();
});

async function archiveJson<T>(bytes: Uint8Array): Promise<T> {
  for await (const entry of readTar(once(bytes))) {
    if (entry.name === "export.json") return JSON.parse(Buffer.from(entry.bytes).toString());
  }
  throw new Error("Missing export.json");
}

/** The archive's JSON with a change, and its uploads. */
async function edited(change: (data: Record<string, unknown>) => void): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const entry of readTar(once(archive))) {
    if (entry.name === "export.json") {
      const data = JSON.parse(Buffer.from(entry.bytes).toString());
      change(data);
      parts.push(...tarEntry(entry.name, Buffer.from(JSON.stringify(data))));
    } else {
      parts.push(...tarEntry(entry.name, entry.bytes));
    }
  }
  parts.push(tarEnd());
  return Buffer.concat(parts);
}

describe("an export", () => {
  test("holds only the requested workspace, and no signing secret", () => {
    const text = archive.toString("latin1");
    expect(text).toContain("Secret from the visitor");
    expect(text).not.toContain("Belongs to the other company");
    expect(text).not.toContain(source.other.id);
    expect(text).not.toContain(source.other.publicKey);
    expect(text).not.toContain(source.space.signingSecret);
  });

  test("is a real tar file, with a JSON file first and each image", async () => {
    const names: string[] = [];
    for await (const entry of readTar(once(archive))) names.push(entry.name);
    expect(names[0]).toBe("export.json");
    expect(names.filter((name) => name.startsWith("images/"))).toHaveLength(2);
    const listed = spawnSync("tar", ["-tf", "-"], { input: archive });
    expect(listed.status).toBe(0);
    expect(listed.stdout.toString()).toContain("export.json");
  });

  test("through the route needs an owner", async () => {
    const { app } = source.install;
    const path = `/v1/operator/workspaces/${source.space.id}/export`;
    const agent = await signIn(source.install, source.agentEmail);
    expect((await app.request(path, { headers: { cookie: agent } })).status).toBe(403);
    expect((await app.request(path)).status).toBe(401);
    const boss = await signIn(source.install, source.ownerEmail);
    const response = await app.request(path, { headers: { cookie: boss } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    const entries: string[] = [];
    for await (const entry of readTar(once(new Uint8Array(await response.arrayBuffer())))) {
      entries.push(entry.name);
    }
    expect(entries).toHaveLength(3);
  });

  test("of more messages than one read page holds each once, in order, and imports", async () => {
    const { install } = source;
    const space = await createWorkspace(install.db, "Long", [SITE]);
    await addPerson(install, space.id, "owner");
    const visitorId = randomUUID();
    const conversationId = randomUUID();
    await install.owner.execute(sql`
      insert into visitor (workspace_id, id, token_hash) values (${space.id}, ${visitorId}, ${randomUUID()})`);
    await install.owner.execute(sql`
      insert into conversation (workspace_id, id, visitor_id) values (${space.id}, ${conversationId}, ${visitorId})`);
    await install.owner.execute(sql`
      insert into message (workspace_id, conversation_id, seq, kind, author_visitor_id, client_id, body)
      select ${space.id}, ${conversationId}, n, 'text', ${visitorId}, 'c' || n, 'Message ' || n
      from generate_series(1, 10001) as n`);
    await install.owner.execute(sql`update workspace set event_seq = 10001 where id = ${space.id}`);
    const bytes = await collect(exportArchive(install.db, install.store, space.id));
    const json = await archiveJson<{ messages: { seq: string; body: string }[] }>(bytes);
    expect(json.messages.map((row) => Number(row.seq))).toEqual(
      Array.from({ length: 10001 }, (_, index) => index + 1),
    );
    expect(json.messages.at(-1)?.body).toBe("Message 10001");
    const target = await freshInstall();
    const imported = await importArchive(target.db, target.store, () => once(bytes));
    expect(imported.messages).toBe(10001);
  }, 30_000);
});

test("an export that nobody reads to the end leaves no file behind", async () => {
  const temporary = async () =>
    (await readdir(tmpdir())).filter((name) => name.startsWith("dinghy-export-"));
  const chunks = exportArchive(source.install.db, source.install.store, source.space.id);
  expect((await chunks.next()).done).toBe(false);
  // It has no name while the download goes on, so a crash cannot leave it either.
  expect(await temporary()).toEqual([]);
  await chunks.return(undefined);
});

test("a file with more JSON than fits in one text imports", async () => {
  const entries: Uint8Array[][] = [];
  let json: Uint8Array = Buffer.alloc(0);
  for await (const { name, bytes } of readTar(once(archive))) {
    if (name === "export.json") json = bytes;
    else entries.push(tarEntry(name, bytes));
  }
  const blank = Buffer.alloc(1024 * 1024, " ");
  const blanks = 550;
  const size = json.length + blanks * blank.length;
  // Between the last key and the end, so the reader goes past more than Node can hold as one text.
  async function* open() {
    yield tarHeader("export.json", size);
    yield json.subarray(0, -1);
    for (let index = 0; index < blanks; index++) yield blank;
    yield json.subarray(-1);
    yield tarPadding(size);
    for (const entry of entries) yield* entry;
    yield tarEnd();
  }
  const target = await freshInstall();
  const imported = await importArchive(target.db, target.store, open);
  expect(imported).toMatchObject({ conversations: 1, messages: 7, uploads: 2 });
}, 60_000);

describe("a round trip onto a fresh install", () => {
  let target: Install;
  let agentHere: string;
  const workspaceOf = (install: Install) =>
    install.owner.select().from(workspace).where(eq(workspace.id, source.space.id));

  beforeAll(async () => {
    target = await freshInstall();
    const result = await importArchive(target.db, target.store, () => once(archive));
    expect(result.conversations).toBe(1);
    expect(result.messages).toBe(7);
    expect(result.uploads).toBe(2);
    expect(result.newOperators).toHaveLength(3);
    const [agent] = await target.owner
      .select({ id: operator.id })
      .from(operator)
      .where(eq(operator.email, source.agentEmail));
    if (!agent) throw new Error("Missing imported member");
    agentHere = agent.id;
    expect(agentHere).not.toBe(source.agentId);
    keptInstalls = installs.length;
  }, 30_000);

  test("starts every current member with the history read", async () => {
    const reads = await target.owner
      .select()
      .from(conversationRead)
      .where(eq(conversationRead.conversationId, source.conversationId));
    const [newest] = await target.owner
      .select({ seq: sql<string>`max(${message.seq})` })
      .from(message)
      .where(eq(message.conversationId, source.conversationId));
    const members = await target.owner
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.workspaceId, source.space.id));
    const current = members.filter((member) => member.removedAt === null);
    expect(reads.map((read) => read.operatorId).sort()).toEqual(
      current.map((member) => member.operatorId).sort(),
    );
    expect(reads.every((read) => read.readSeq === BigInt(newest?.seq ?? 0))).toBe(true);
  });

  test("keeps the conversation, its status, its authors, its assignee and its snooze", async () => {
    const [row] = await target.owner
      .select()
      .from(conversation)
      .where(eq(conversation.id, source.conversationId));
    expect(row?.status).toBe("open");
    expect(row?.assigneeOperatorId).toBe(agentHere);
    expect(row?.startedPage).toBe(`${SITE}/pricing`);
    expect(row?.snoozedAt).toEqual(SNOOZED_AT);
    expect(row?.snoozedUntil).toEqual(SNOOZED_UNTIL);
    expect(row?.transcriptSentSeq).toBe(7n);
    const messages = await target.owner
      .select()
      .from(message)
      .where(eq(message.conversationId, source.conversationId));
    const original = await source.install.owner
      .select()
      .from(message)
      .where(eq(message.conversationId, source.conversationId));
    expect(messages.map((one) => [one.seq, one.clientId, one.body, one.kind]).sort()).toEqual(
      original.map((one) => [one.seq, one.clientId, one.body, one.kind]).sort(),
    );
    expect(messages.filter((one) => one.authorVisitorId === source.visitorId)).toHaveLength(2);
    expect(messages.filter((one) => one.authorOperatorId !== null)).toHaveLength(3);
    expect(messages.filter((one) => one.authorApiKeyId === source.key.id)).toHaveLength(2);
    expect(messages[0]?.createdAt.getTime()).toBe(
      original.find((one) => one.id === messages[0]?.id)?.createdAt.getTime(),
    );
  });

  test("keeps the team's notes, in their place in the feed", async () => {
    const notesIn = (db: Database) =>
      db
        .select()
        .from(message)
        .where(and(eq(message.conversationId, source.conversationId), eq(message.kind, "note")))
        .orderBy(message.seq);
    const rows = await notesIn(target.owner);
    const original = await notesIn(source.install.owner);
    expect(original).toHaveLength(2);
    expect(rows.map((one) => [one.seq, one.body, one.authorApiKeyId])).toEqual(
      original.map((one) => [one.seq, one.body, one.authorApiKeyId]),
    );
  });

  test("names this install's operators in a note's mentions, and keeps the saved replies", async () => {
    const [note] = await target.owner
      .select()
      .from(message)
      .where(eq(message.clientId, "note-from-owner"));
    expect(note?.metadata).toEqual({ mentions: [agentHere] });
    const replies = await target.owner
      .select()
      .from(savedReply)
      .where(eq(savedReply.workspaceId, source.space.id));
    expect(replies).toMatchObject([{ shortcut: "hello", body: "Hi there!" }]);
  });

  test("keeps the help articles and the automations, with their labels", async () => {
    const [kept] = await target.owner
      .select()
      .from(article)
      .where(eq(article.workspaceId, source.space.id));
    expect(kept).toMatchObject({ title: "Refunds", body: "Open Billing." });
    expect(kept?.publishedAt).not.toBeNull();
    const [billing] = await target.owner
      .select({ id: label.id })
      .from(label)
      .where(and(eq(label.workspaceId, source.space.id), eq(label.name, "Billing")));
    const [rules] = await target.owner
      .select()
      .from(automation)
      .where(eq(automation.workspaceId, source.space.id));
    expect(rules).toMatchObject({
      assignInTurn: true,
      waitAlertMinutes: 30,
      pageLabels: [{ page: "/pricing*", labelId: billing?.id }],
    });
  });

  test("keeps the labels and the conversations' labels", async () => {
    const labels = await target.owner
      .select({ name: label.name, color: label.color })
      .from(label)
      .where(eq(label.workspaceId, source.space.id))
      .orderBy(label.name);
    expect(labels).toEqual([
      { name: "Billing", color: "blue" },
      { name: "Unused", color: "gray" },
    ]);
    const onConversation = await target.owner
      .select({ name: label.name })
      .from(conversationLabel)
      .innerJoin(
        label,
        and(
          eq(label.workspaceId, conversationLabel.workspaceId),
          eq(label.id, conversationLabel.labelId),
        ),
      )
      .where(eq(conversationLabel.conversationId, source.conversationId));
    expect(onConversation).toEqual([{ name: "Billing" }]);
  });

  test("keeps the members, with a removed one still removed", async () => {
    const rows = await target.owner
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.workspaceId, source.space.id));
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.removedAt !== null)).toHaveLength(1);
    expect(rows.filter((row) => row.role === "owner")).toHaveLength(1);
  });

  test("gives a new feed generation, a new secret, and sends no alert for old messages", async () => {
    const [before] = await workspaceOf(source.install);
    const [after] = await workspaceOf(target);
    expect(after?.feedGeneration).not.toBe(before?.feedGeneration);
    expect(after?.eventSeq).toBe(before?.eventSeq);
    expect(after?.signingSecret).not.toBe(before?.signingSecret);
    expect(after?.signingSecret.length).toBeGreaterThanOrEqual(32);
    // A value of its own, and not a fixed one that every import would share.
    const another = await freshInstall();
    await importArchive(another.db, another.store, () => once(archive));
    const [second] = await workspaceOf(another);
    expect(second?.signingSecret).not.toBe(after?.signingSecret);
    // One file imported onto two servers, so an old cursor from the first resyncs on the second.
    expect(second?.feedGeneration).not.toBe(after?.feedGeneration);
    expect(after?.publicKey).toBe(before?.publicKey);
    expect(await target.owner.select().from(event)).toEqual([]);
  });

  test("a visitor's browser keeps its chat, and an old cursor gets resync", async () => {
    const headers = { origin: SITE, authorization: `Bearer ${source.token}` };
    const { publicKey } = source.space;
    const read = await target.app.request(`/v1/widget/${publicKey}/messages`, { headers });
    expect(read.status).toBe(200);
    expect(await read.text()).toContain("Reply from the owner");
    const stream = await target.app.request(`/v1/widget/${publicKey}/stream?after=1.1`, {
      headers,
    });
    const text = await readStream(stream, "event: resync");
    expect(text).toContain("event: resync");
  });

  test("a cursor from the imported workspace works on a reconnect", async () => {
    const headers = { origin: SITE, authorization: `Bearer ${source.token}` };
    const stream = (query: string) =>
      target.app.request(`/v1/widget/${source.space.publicKey}/stream${query}`, { headers });
    const text = await readStream(await stream(""));
    const cursor = /"cursor":"([^"]+)"/.exec(text)?.[1] ?? "";
    expect(CURSOR_PATTERN.test(cursor)).toBe(true);
    const again = await stream(`?after=${cursor}`);
    expect(again.status).toBe(200);
    const resumed = await readStream(again);
    expect(resumed).toContain("event: ready");
    expect(resumed).not.toContain("event: resync");
  });

  test("the images serve from the new install, and are its own files", async () => {
    const rows = await target.owner
      .select()
      .from(attachment)
      .where(eq(attachment.workspaceId, source.space.id));
    expect(rows).toHaveLength(2);
    expect(await files(target.directory)).toHaveLength(2);
    const read = await target.app.request(`/v1/widget/${source.space.publicKey}/messages`, {
      headers: { origin: SITE, authorization: `Bearer ${source.token}` },
    });
    const { messages } = (await read.json()) as {
      messages: { attachment: { type: string; url: string; width: number } | null }[];
    };
    const images = messages.flatMap((one) => one.attachment ?? []);
    expect(images).toHaveLength(2);
    expect(images[0]?.width).toBe(4);
    const url = new URL(images[0]?.url ?? "");
    const served = await target.app.request(`${url.pathname}${url.search}`);
    expect(served.status).toBe(200);
    const meta = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    expect(meta.width).toBe(4);
  });

  test("the stop list comes along", async () => {
    const rows = await target.owner
      .select()
      .from(emailStop)
      .where(eq(emailStop.workspaceId, source.space.id));
    expect(rows.map((row) => row.addressHash)).toEqual(["a".repeat(64)]);
  });

  test("the widget's settings and the visitor's details come along", async () => {
    const settingsOf = async (install: Install) => {
      const [row] = await install.owner
        .select()
        .from(widgetSettings)
        .where(eq(widgetSettings.workspaceId, source.space.id));
      const { logoUpdatedAt, ...settings } = row ?? {};
      return { ...settings, hasLogo: logoUpdatedAt !== null };
    };
    const imported = await settingsOf(target);
    expect(imported).toEqual(await settingsOf(source.install));
    expect(imported).toMatchObject({
      title: "Ask Acme",
      greeting: "Hello there",
      away: "Back soon",
      accent: "#1f6bff",
      theme: "dark",
      launcher: "bubble",
      hasLogo: true,
    });
    const [before] = await source.install.owner
      .select()
      .from(visitor)
      .where(eq(visitor.id, source.visitorId));
    const [after] = await target.owner
      .select()
      .from(visitor)
      .where(eq(visitor.id, source.visitorId));
    expect(before?.lastPage).toBe(`${SITE}/docs`);
    expect([after?.device, after?.lastPage]).toEqual([before?.device, before?.lastPage]);
    expect(after?.locale).toBe("fr");
    // Or the first email after a move would repeat every reply.
    expect(after?.emailedSeq).toBe(5n);
    // Streams in other tests move both sides' times, so the file is what this checks.
    expect(after?.pageContext).toEqual({ plan: "pro", seats: 3 });
    const exported = await archiveJson<{ visitors: { id: string; lastSeenAt?: string | null }[] }>(
      archive,
    );
    const row = exported.visitors.find((one) => one.id === source.visitorId);
    expect(row?.lastSeenAt).toMatch(/^\d{4}-/);
    expect(after?.lastSeenAt).toBeInstanceOf(Date);
  });

  test("the business hours come along", async () => {
    const [row] = await target.owner
      .select()
      .from(businessHours)
      .where(eq(businessHours.workspaceId, source.space.id));
    expect(row).toEqual({ workspaceId: source.space.id, ...BUSINESS_HOURS });
  });

  test("visitor reply emails stay off after import", async () => {
    const [row] = await workspaceOf(target);
    expect(row?.replyEmailDelayMinutes).toBe(0);
  });

  test("the logo comes along, and the widget serves it", async () => {
    const logoOf = async (install: Install) =>
      (
        await install.owner
          .select()
          .from(workspaceLogo)
          .where(eq(workspaceLogo.workspaceId, source.space.id))
      )[0];
    const before = await logoOf(source.install);
    const after = await logoOf(target);
    // Encoded again on import, so the pixels come along rather than the exact bytes.
    const shape = async (data: Uint8Array | undefined) => {
      const { format, width, height } = await sharp(data).metadata();
      return { format, width, height };
    };
    expect(await shape(after?.data)).toEqual(await shape(before?.data));
    expect(await shape(after?.data)).toEqual({ format: "webp", width: 4, height: 3 });
    const served = await target.app.request(`/v1/widget/${source.space.publicKey}/logo`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
  });

  test("a file from before logos, business hours and languages imports, the widget in English", async () => {
    const old = await edited((data) => {
      const space = data.workspace as {
        replyEmailDelayMinutes?: number;
        logo?: string;
        businessHours?: object;
        widget: { language?: string };
      };
      delete space.replyEmailDelayMinutes;
      delete space.logo;
      delete space.businessHours;
      delete space.widget.language;
      for (const one of data.visitors as { locale?: string }[]) delete one.locale;
    });
    const fresh = await freshInstall();
    await importArchive(fresh.db, fresh.store, () => once(old));
    expect((await fresh.owner.select().from(workspace))[0]?.replyEmailDelayMinutes).toBe(5);
    expect(await fresh.owner.select().from(workspaceLogo)).toEqual([]);
    expect(await fresh.owner.select().from(businessHours)).toEqual([]);
    const [widget] = await fresh.owner.select().from(widgetSettings);
    expect(widget?.language).toBe("en");
  }, 30_000);

  test("an API key comes along revoked, with no token, and its replies keep its name", async () => {
    const text = archive.toString("latin1");
    expect(text).not.toContain(source.key.token);
    const [row] = await target.owner.select().from(apiKey).where(eq(apiKey.id, source.key.id));
    expect(row?.name).toBe("Helper bot");
    expect(row?.revokedAt).toBeInstanceOf(Date);
    const [kept] = await source.install.owner
      .select()
      .from(apiKey)
      .where(eq(apiKey.id, source.key.id));
    expect(row?.tokenHash).not.toBe(kept?.tokenHash);
    const read = await target.app.request(
      `/v1/operator/workspaces/${source.space.id}/conversations`,
      { headers: { authorization: `Bearer ${source.key.token}` } },
    );
    expect(read.status).toBe(401);
  });

  test("the outbound messages, their dedupe keys and who started the conversation come along", async () => {
    const pick = async (from: Install) => ({
      outbound: await from.owner
        .select()
        .from(outboundMessage)
        .where(eq(outboundMessage.workspaceId, source.space.id)),
      dedupe: await from.owner
        .select()
        .from(outboundDedupe)
        .where(eq(outboundDedupe.workspaceId, source.space.id)),
      startedBy: (
        await from.owner
          .select({ startedBy: conversation.startedBy })
          .from(conversation)
          .where(eq(conversation.id, source.conversationId))
      )[0]?.startedBy,
    });
    const before = await pick(source.install);
    expect(before.outbound).toHaveLength(1);
    expect(before.dedupe).toHaveLength(1);
    expect(before.startedBy).toBe("team");
    expect(await pick(target)).toEqual(before);
  });

  test("the pinned details come along", async () => {
    const [space] = await workspaceOf(target);
    expect(space?.pinnedDetails).toEqual(["plan"]);
  });

  test("the campaigns come along paused, with their gap, as this install's members", async () => {
    const [space] = await workspaceOf(target);
    expect(space).toMatchObject({ campaignsPausedBy: expect.any(String), campaignGapHours: 6 });
    expect(space?.campaignsPausedAt).toBeInstanceOf(Date);
    const [row] = await target.owner
      .select()
      .from(campaign)
      .where(eq(campaign.workspaceId, source.space.id));
    expect(row?.definition).toMatchObject({
      message: { sender: { operatorId: agentHere } },
      variants: [{ message: { sender: { operatorId: agentHere } } }, { key: "b" }],
    });
  });

  test("the visitor's page journey comes along", async () => {
    const rows = await target.owner
      .select()
      .from(pageView)
      .where(eq(pageView.workspaceId, source.space.id));
    expect(rows.map((row) => [row.visitorId, row.path, row.title])).toEqual([
      [source.visitorId, `${SITE}/docs`, "Docs"],
    ]);
  });

  test("a repeated import is refused and changes nothing", async () => {
    const before = await files(target.directory);
    const messages = await target.owner.select().from(message);
    await expect(importArchive(target.db, target.store, () => once(archive))).rejects.toThrow(
      "already on this server",
    );
    expect(await files(target.directory)).toEqual(before);
    expect(await target.owner.select().from(message)).toHaveLength(messages.length);
  });
});

describe("files in the chat", () => {
  const pdf = Buffer.from("%PDF-1.7\nOrder 1042\n%%EOF\n");

  test("a file comes along as it came, with its kind and name, beside an image", async () => {
    const install = await freshInstall();
    const space = await createWorkspace(install.db, "Files", [SITE]);
    await addPerson(install, space.id, "owner");
    const { token } = await newVisitor(install.app, space.publicKey);
    const send = (query: string, body: Uint8Array) =>
      install.app.request(`/v1/widget/${space.publicKey}/uploads?${query}`, {
        method: "POST",
        headers: { origin: SITE, authorization: `Bearer ${token}` },
        body: body as Uint8Array<ArrayBuffer>,
      });
    expect((await send("clientId=pdf&filename=Order%201042.pdf", pdf)).status).toBe(201);
    expect((await send("clientId=png", await png(4, 3))).status).toBe(201);
    const bytes = await collect(exportArchive(install.db, install.store, space.id));
    const json = await archiveJson<{ attachments: unknown[] }>(bytes);
    expect(json.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "file", filename: "Order 1042.pdf" }),
        expect.objectContaining({ kind: "image" }),
      ]),
    );

    const target = await freshInstall();
    expect((await importArchive(target.db, target.store, () => once(bytes))).uploads).toBe(2);
    const read = await target.app.request(`/v1/widget/${space.publicKey}/messages`, {
      headers: { origin: SITE, authorization: `Bearer ${token}` },
    });
    const { messages } = (await read.json()) as {
      messages: { kind: string; attachment: { name: string; size: number; url: string } | null }[];
    };
    const file = messages.find((one) => one.kind === "file")?.attachment;
    expect(file).toMatchObject({ type: "file", name: "Order 1042.pdf", size: pdf.length });
    const url = new URL(file?.url ?? "");
    const served = await target.app.request(`${url.pathname}${url.search}`);
    expect(served.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(Buffer.from(await served.arrayBuffer()).equals(pdf)).toBe(true);
  }, 30_000);

  test("an archive from before files, with no kind on its uploads, still imports them", async () => {
    const old = await edited((data) => {
      for (const row of data.attachments as Record<string, unknown>[]) delete row.kind;
    });
    const target = await freshInstall();
    expect((await importArchive(target.db, target.store, () => once(old))).uploads).toBe(2);
    const rows = await target.owner.select().from(attachment);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.filename === null && row.width === 4)).toBe(true);
  }, 30_000);
});

describe("link cards", () => {
  type Row = { id: string; clientId: string; body: string | null; metadata: object };

  test("a card comes along only for its body's first web address, with only its own thumbnail", async () => {
    const card = (url: string, attachmentId: string) => ({
      url,
      title: "Docs",
      image: { attachmentId, width: 112, height: 112 },
    });
    const imported = await edited((data) => {
      const rows = data.messages as Row[];
      const images = data.attachments as { id: string; messageId: string }[];
      const byClient = (clientId: string) => rows.find((row) => row.clientId === clientId);
      const imageOf = (row: Row | undefined) =>
        images.find((one) => one.messageId === row?.id)?.id ?? "";
      const withImage = byClient("operator-image");
      const visitorImage = imageOf(byClient("visitor-image"));
      for (const [row, body, link] of [
        [
          withImage,
          "See https://docs.example/own",
          card("https://docs.example/own", imageOf(withImage)),
        ],
        [
          byClient("from-operator"),
          "See https://docs.example/b",
          card("https://docs.example/b", visitorImage),
        ],
        [byClient("from-key"), "javascript:alert(1)", card("javascript:alert(1)", visitorImage)],
        [
          byClient("from-visitor"),
          "See https://docs.example/c",
          card("https://docs.example/d", visitorImage),
        ],
      ] as const) {
        if (row === undefined) throw new Error("The archive lacks a message");
        row.body = body;
        row.metadata = { ...row.metadata, link };
      }
    });
    const target = await freshInstall();
    await importArchive(target.db, target.store, () => once(imported));
    const rows = await target.owner.select().from(message);
    const linkOf = (clientId: string) =>
      (rows.find((row) => row.clientId === clientId)?.metadata as { link?: unknown } | undefined)
        ?.link;
    // The thumbnail's size is its stored image's, whatever the card said.
    expect(linkOf("operator-image")).toMatchObject({
      url: "https://docs.example/own",
      image: { width: 4, height: 3 },
    });
    expect(linkOf("from-operator")).toEqual({
      url: "https://docs.example/b",
      title: "Docs",
      image: null,
    });
    expect(linkOf("from-key")).toBeUndefined();
    expect(linkOf("from-visitor")).toBeUndefined();
  }, 30_000);
});

describe("an operator on the new install", () => {
  test("a deleted member keeps their replies but stays deleted on the new server", async () => {
    const { install } = source;
    const space = await createWorkspace(install.db, "Former member", [SITE]);
    const owner = await addPerson(install, space.id, "owner");
    const former = await addPerson(install, space.id, "member");
    const cookie = await signIn(install, former.email);
    const { conversationId } = await visitorStarts(install.app, space.publicKey, "Hi");
    const reply = await asOperator(
      install.app,
      cookie,
      "POST",
      `/v1/operator/workspaces/${space.id}/conversations/${conversationId}/messages`,
      { clientId: "former", body: "Welcome" },
    );
    expect(reply.status).toBe(201);
    const deleted = await asOperator(install.app, cookie, "POST", "/v1/operator/account/delete", {
      email: former.email,
    });
    expect(await deleted.json()).toMatchObject({ deleted: true });
    const bytes = await collect(exportArchive(install.db, install.store, space.id));
    const target = await freshInstall();
    const result = await importArchive(target.db, target.store, () => once(bytes));
    expect(result.newOperators).toEqual([owner.email]);
    const [author] = await target.owner
      .select({
        id: operator.id,
        name: operator.name,
        email: operator.email,
        deletedAt: operator.deletedAt,
        removedAt: workspaceMember.removedAt,
      })
      .from(message)
      .innerJoin(operator, eq(operator.id, message.authorOperatorId))
      .innerJoin(
        workspaceMember,
        and(
          eq(workspaceMember.workspaceId, message.workspaceId),
          eq(workspaceMember.operatorId, operator.id),
        ),
      )
      .where(and(eq(message.workspaceId, space.id), eq(message.clientId, "former")));
    expect(author).toMatchObject({
      name: FORMER_MEMBER_NAME,
      deletedAt: expect.any(Date),
      removedAt: expect.any(Date),
      email: `deleted-${author?.id}@invalid`,
    });
    expect(author?.id).not.toBe(former.id);
  });

  test("with an account there keeps one login and joins the workspace", async () => {
    const target = await freshInstall();
    const here = await createWorkspace(target.db, "Already here", [SITE]);
    const existing = await addPerson(target, here.id, "owner", source.agentEmail);
    const imported = await edited((data) => {
      const members = data.members as { id: string; email: string; alertEmail: boolean }[];
      const member = members.find((one) => one.id === source.agentId);
      if (!member) throw new Error("Missing member");
      member.email = member.email.toUpperCase();
      member.alertEmail = true;
    });
    // The file gives them a role, so the person who imports it has to say yes first.
    await expect(importArchive(target.db, target.store, () => once(imported))).rejects.toThrow(
      `${source.agentEmail} (member)`,
    );
    expect(await target.owner.select().from(workspace)).toHaveLength(1);
    const result = await importArchive(target.db, target.store, () => once(imported), {
      linkMembers: true,
    });
    const members = await target.owner
      .select({ operatorId: workspaceMember.operatorId, alertEmail: workspaceMember.alertEmail })
      .from(workspaceMember)
      .where(eq(workspaceMember.workspaceId, source.space.id));
    expect(members).toContainEqual({ operatorId: existing.id, alertEmail: false });
    expect(members.every((member) => !member.alertEmail)).toBe(true);
    expect(result.newOperators).not.toContain(source.agentEmail);
    const accounts = await target.owner
      .select()
      .from(operator)
      .where(eq(operator.email, source.agentEmail));
    expect(accounts.map((row) => row.id)).toEqual([existing.id]);
    const cookie = await signIn(target, source.agentEmail);
    const me = await target.app.request("/v1/operator/me", { headers: { cookie } });
    const { workspaces } = (await me.json()) as { workspaces: { workspaceId: string }[] };
    expect(workspaces.map((one) => one.workspaceId).sort()).toEqual(
      [here.id, source.space.id].sort(),
    );
    const [row] = await target.owner
      .select()
      .from(conversation)
      .where(eq(conversation.id, source.conversationId));
    expect(row?.assigneeOperatorId).toBe(existing.id);
  });

  test("a new one signs in with a link from chat sign-in-link", async () => {
    const target = await freshInstall();
    await importArchive(target.db, target.store, () => once(archive));
    const made = spawnSync(process.execPath, [CLI, "sign-in-link", source.ownerEmail], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_COMPILE_CACHE,
        DATABASE_URL: target.database.url("app"),
        VALKEY_URL,
        AUTH_SECRET,
        PUBLIC_URL,
      },
    });
    expect(made.status).toBe(0);
    const link = /https?:\/\/\S+/.exec(made.stdout)?.[0] ?? "";
    const cookie = await openSignInLink(target.app, link);
    const me = await target.app.request("/v1/operator/me", { headers: { cookie } });
    expect(await me.json()).toMatchObject({ email: source.ownerEmail });
  }, 30_000);
});

describe("a bad file changes nothing", () => {
  async function refuses(bytes: Uint8Array, text?: string | typeof ImportError) {
    const target = await freshInstall();
    const before = (await target.owner.select().from(operator)).length;
    const attempt = importArchive(target.db, target.store, () => once(bytes));
    await expect(attempt).rejects.toThrow(text);
    expect(await target.owner.select().from(workspace)).toEqual([]);
    expect(await target.owner.select().from(message)).toEqual([]);
    expect(await target.owner.select().from(operator)).toHaveLength(before);
    expect(await files(target.directory)).toEqual([]);
  }

  test("only a removed member can have their own deleted account address", async () => {
    for (const [removed, email] of [
      [false, "self"],
      [true, `deleted-${randomUUID()}@invalid`],
      [true, "broken@invalid"],
    ] as const) {
      await refuses(
        await edited((data) => {
          const members = data.members as { id: string; removedAt: string | null; email: string }[];
          const member = members.find((one) =>
            removed ? one.removedAt !== null : one.id === source.agentId,
          );
          if (!member) throw new Error("Missing member");
          member.email = email === "self" ? `deleted-${member.id}@invalid` : email;
        }),
        "format",
      );
    }
  });

  test("a malformed handoff is an import error", async () => {
    await refuses(
      await edited((data) => {
        const [first] = data.messages as { metadata: object }[];
        if (first) first.metadata = { handoff: null };
      }),
      ImportError,
    );
  });

  test("a file from before this version, with no page journey or visitor names, is refused", async () => {
    await refuses(
      await edited((data) => {
        delete data.pageViews;
      }),
    );
    await refuses(
      await edited((data) => {
        for (const row of data.visitors as Record<string, unknown>[]) {
          row.claims = row.attributes;
          delete row.attributes;
          delete row.name;
        }
      }),
    );
  }, 30_000);

  test("a contact or a message with more JSON than a row may hold", async () => {
    const large = { text: "x".repeat(65 * 1024) };
    for (const [table, column] of [
      ["visitors", "attributes"],
      ["messages", "metadata"],
    ] as const) {
      await refuses(
        await edited((data) => {
          const [row] = data[table] as Record<string, unknown>[];
          if (row !== undefined) row[column] = large;
        }),
        "does not match",
      );
    }
  }, 30_000);

  test("a logo that is not an image", async () => {
    await refuses(
      await edited((data) => {
        (data.workspace as Record<string, unknown>).logo = Buffer.from("<svg/>").toString("base64");
      }),
      "The logo cannot be used: not_an_image.",
    );
  });

  test("a page view of a visitor the file does not hold", async () => {
    const bad = await edited((data) => {
      (data.pageViews as Record<string, unknown>[]).push({
        visitorId: randomUUID(),
        path: `${SITE}/x`,
        title: null,
        viewedAt: new Date().toISOString(),
      });
    });
    await refuses(bad, ImportError);
  }, 30_000);

  test("a file cut off anywhere", async () => {
    await refuses(archive.subarray(0, archive.length - 1024), "cut off");
    await refuses(archive.subarray(0, 700), "cut off");
  });

  test("a damaged header", async () => {
    const damaged = Buffer.from(archive);
    damaged[0] = 0x58;
    await refuses(damaged, "damaged");
  });

  test("JSON of the wrong shape", async () => {
    await refuses(await edited((data) => Object.assign(data, { version: 99 })), "format");
    await refuses(await edited((data) => Object.assign(data, { extra: true })), "format");
    // A file from before outbound messages: the import takes only the current format.
    await refuses(await edited((data) => delete data.outboundMessages), "format");
    await refuses(
      Buffer.concat([...tarEntry("export.json", Buffer.from("{nope")), tarEnd()]),
      "valid JSON",
    );
    // Four imports in a row, which a busy CI runner takes more than the default 5 seconds for.
  }, 15_000);

  test("a row that points at nothing fails after the uploads are stored, and they are cleaned up", async () => {
    await refuses(
      await edited((data) => {
        const messages = data.messages as { conversationId: string }[];
        const first = messages[0];
        if (first !== undefined) first.conversationId = randomUUID();
      }),
      "conflict",
    );
  });

  test("a row naming an unknown operator", async () => {
    await refuses(
      await edited((data) => {
        const rows = data.conversations as { assigneeOperatorId: string }[];
        const first = rows[0];
        if (first !== undefined) first.assigneeOperatorId = randomUUID();
      }),
      "unknown operator",
    );
  });

  test("a note that mentions an unknown operator", async () => {
    await refuses(
      await edited((data) => {
        const rows = data.messages as { metadata: { mentions?: string[] } }[];
        const mentioning = rows.find((row) => row.metadata.mentions !== undefined);
        if (mentioning !== undefined) mentioning.metadata.mentions = [randomUUID()];
      }),
      "unknown operator",
    );
  });

  test("a message whose handoff or outbound sender names an unknown operator", async () => {
    for (const metadata of [
      { handoff: { operatorId: randomUUID() } },
      { outbound: { id: randomUUID(), sendEmail: false, sender: { operatorId: randomUUID() } } },
    ]) {
      await refuses(
        await edited((data) => {
          const first = (data.messages as { metadata: object }[])[0];
          if (first !== undefined) first.metadata = metadata;
        }),
        "unknown operator",
      );
    }
  });

  test("an outbound message with a condition of the wrong shape", async () => {
    await refuses(
      await edited((data) => {
        const first = (data.outboundMessages as { unless: unknown }[])[0];
        if (first !== undefined) first.unless = { field: "plan", op: "nope" };
      }),
      "format",
    );
  });

  test("an entry with a path of its own", async () => {
    const parts = [...tarEntry("export.json", Buffer.alloc(0))];
    await refuses(Buffer.concat([...parts, tarEnd()]));
    const withEscape: Uint8Array[] = [];
    for await (const entry of readTar(once(archive))) {
      withEscape.push(...tarEntry(entry.name, entry.bytes));
      if (entry.name === "export.json") {
        withEscape.push(...tarEntry("images/../../../etc/passwd", Buffer.from("x")));
      }
    }
    withEscape.push(tarEnd());
    await refuses(Buffer.concat(withEscape), "unexpected entry");
  });

  test("a counter below a message, which would block every later send", async () => {
    await refuses(
      await edited((data) => {
        (data.workspace as { eventSeq: string }).eventSeq = "0";
      }),
      "past the workspace's counter",
    );
  });

  test("a file whose bytes do not match its type", async () => {
    const renamed = await edited((data) => {
      for (const row of data.attachments as Record<string, unknown>[]) {
        Object.assign(row, { kind: "file", filename: "invoice.pdf" });
      }
    });
    await refuses(renamed, "type_not_allowed");
  });

  test("an image that is not an image", async () => {
    const parts: Uint8Array[] = [];
    for await (const entry of readTar(once(archive))) {
      parts.push(
        ...tarEntry(
          entry.name,
          entry.name.startsWith("images/") ? Buffer.from("<script>alert(1)</script>") : entry.bytes,
        ),
      );
    }
    parts.push(tarEnd());
    await refuses(Buffer.concat(parts), "cannot be used");
  });

  test("a store that fails partway leaves nothing behind", async () => {
    const target = await freshInstall();
    const inner = target.store;
    let puts = 0;
    const failing: ObjectStore = {
      ...inner,
      async put(key, bytes, type) {
        puts += 1;
        if (puts === 2) throw new Error("The store is down");
        await inner.put(key, bytes, type);
      },
    };
    await expect(importArchive(target.db, failing, () => once(archive))).rejects.toThrow("down");
    expect(await target.owner.select().from(workspace)).toEqual([]);
    expect(await files(target.directory)).toEqual([]);
  });

  test("a failed import can be run again and succeed", async () => {
    const target = await freshInstall();
    await expect(
      importArchive(target.db, target.store, () => once(archive.subarray(0, 700))),
    ).rejects.toBeInstanceOf(ImportError);
    const result = await importArchive(target.db, target.store, () => once(archive));
    expect(result.messages).toBe(7);
  });
});

test("an export skips an image deleted since it started, and still imports", async () => {
  const fresh = await makeSource();
  const { install, space } = fresh;
  const rows = await install.owner
    .select()
    .from(attachment)
    .where(eq(attachment.workspaceId, space.id));
  const gone = rows[0];
  if (gone === undefined) throw new Error("No image");
  const removing: ObjectStore = {
    ...install.store,
    get: async (key) => {
      if (key !== gone.storageKey) return install.store.get(key);
      // The delete commits between the export's read and this file.
      await install.owner.delete(attachment).where(eq(attachment.id, gone.id));
      return null;
    },
  };
  const partial = await collect(exportArchive(install.db, removing, space.id));
  const target = await freshInstall();
  const result = await importArchive(target.db, target.store, () => once(partial));
  expect(result.uploads).toBe(1);
  expect(result.missingUploads).toBe(1);
  expect(result.messages).toBe(7);
});

test("a large picture's small copy stays out of an export, and the import makes its own", async () => {
  const { install, space, token } = await makeSource();
  const photo = await jpeg(2000, 1500);
  const sent = await install.app.request(
    `/v1/widget/${space.publicKey}/uploads?clientId=visitor-photo`,
    {
      method: "POST",
      headers: { origin: SITE, authorization: `Bearer ${token}` },
      body: photo as Uint8Array<ArrayBuffer>,
    },
  );
  expect(sent.status).toBe(201);
  expect(await files(install.directory)).toHaveLength(4);
  const exported = await collect(exportArchive(install.db, install.store, space.id));
  const entries: string[] = [];
  for await (const entry of readTar(once(exported))) entries.push(entry.name);
  expect(entries.filter((name) => name.startsWith("images/"))).toHaveLength(3);

  const previewsAfter = async (store: (inner: ObjectStore) => ObjectStore) => {
    const target = await freshInstall();
    await importArchive(target.db, store(target.store), () => once(exported));
    const read = await target.app.request(`/v1/widget/${space.publicKey}/messages`, {
      headers: { origin: SITE, authorization: `Bearer ${token}` },
    });
    const { messages } = (await read.json()) as {
      messages: { attachment: { previewUrl?: string } | null }[];
    };
    const urls = messages.flatMap((one) => one.attachment?.previewUrl ?? []);
    const types = [];
    for (const url of urls) {
      const { pathname, search } = new URL(url);
      types.push((await target.app.request(`${pathname}${search}`)).headers.get("content-type"));
    }
    return { types, stored: (await files(target.directory)).length };
  };
  expect(await previewsAfter((store) => store)).toEqual({ types: ["image/webp"], stored: 4 });
  // The file says the picture has a copy, and this server could not store one.
  const refusing = (store: ObjectStore): ObjectStore => ({
    ...store,
    put: (key, bytes, type) =>
      key.endsWith(smallKey(""))
        ? Promise.reject(new Error("The store is full"))
        : store.put(key, bytes, type),
  });
  expect(await previewsAfter(refusing)).toEqual({ types: [], stored: 3 });
}, 60_000);

test("an export fails if a file is missing while its row is still there", async () => {
  const { install, space } = source;
  // As when the export runs with the wrong store settings.
  const wrongStore: ObjectStore = { ...install.store, get: async () => null };
  await expect(collect(exportArchive(install.db, wrongStore, space.id))).rejects.toThrow(
    "is missing",
  );
});

test("a commit whose reply is lost keeps the uploads, which the committed rows need", async () => {
  const target = await freshInstall();
  let calls = 0;
  const losesReply = new Proxy(target.db, {
    get(real, name, receiver) {
      if (name !== "transaction") return Reflect.get(real, name, receiver);
      return async (...args: Parameters<Database["transaction"]>) => {
        const result = await real.transaction(...args);
        calls += 1;
        // The first call is the check for an existing workspace, and the second is the import.
        if (calls === 2) throw new Error("Connection terminated unexpectedly");
        return result;
      };
    },
  });
  await expect(importArchive(losesReply, target.store, () => once(archive))).rejects.toThrow(
    "Connection terminated",
  );
  const rows = await target.owner.select().from(attachment);
  expect(rows).toHaveLength(2);
  expect(await files(target.directory)).toHaveLength(2);
});

test("a new generation always fits a cursor and differs from the exported one", () => {
  for (const exported of [1, 2, 999_999_998, 999_999_999]) {
    for (let index = 0; index < 2000; index++) {
      const drawn = newGeneration(exported);
      expect(drawn).not.toBe(exported);
      expect(drawn).toBeGreaterThanOrEqual(1);
      expect(drawn).toBeLessThanOrEqual(999_999_999);
      expect(CURSOR_PATTERN.test(`${drawn}.1`)).toBe(true);
    }
  }
});

test("the export fails, with no end marker, if the store fails", async () => {
  const { install, space } = source;
  const down: ObjectStore = {
    ...install.store,
    get: async () => {
      throw new Error("The store is down");
    },
  };
  const chunks: Uint8Array[] = [];
  const write = async () => {
    for await (const chunk of exportArchive(install.db, down, space.id)) chunks.push(chunk);
  };
  await expect(write()).rejects.toThrow("down");
  expect(chunks.length).toBeGreaterThan(0);
  const partial = readTar(once(Buffer.concat(chunks)));
  expect((await partial.next()).value?.name).toBe("export.json");
  await expect(partial.next()).rejects.toThrow("cut off");
});

test("the commands write and read a real file, and a failure leaves no whole-looking file", async () => {
  const target = await freshInstall();
  const folder = await mkdtemp(join(tmpdir(), "dinghy-cli-"));
  const file = join(folder, "export.tar");
  const run = (database: TestDatabase, directory: string, ...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_COMPILE_CACHE,
        DATABASE_URL: database.url("app"),
        VALKEY_URL,
        AUTH_SECRET,
        PUBLIC_URL,
        STORAGE_DIR: directory,
      },
    });
  const exported = run(
    source.install.database,
    source.install.directory,
    "export",
    source.space.id,
    file,
  );
  expect(exported.status).toBe(0);
  expect((await readFile(file)).length).toBeGreaterThan(1024);

  const imported = run(target.database, target.directory, "import", file);
  expect(imported.status).toBe(0);
  expect(imported.stdout).toContain("7 messages, 2 images");
  expect(imported.stdout).toContain("chat sign-in-link");

  const again = run(target.database, target.directory, "import", file);
  expect(again.status).toBe(1);
  expect(again.stderr).toContain("Nothing was imported.");

  const missing = run(
    source.install.database,
    source.install.directory,
    "export",
    randomUUID(),
    join(folder, "none.tar"),
  );
  expect(missing.status).not.toBe(0);
  expect((await readdir(folder)).filter((name) => name.includes("none"))).toEqual([]);

  const { mode } = await stat(file);
  expect(mode & 0o077).toBe(0);
  const noFile = run(target.database, target.directory, "import", join(folder, "absent.tar"));
  expect(noFile.status).toBe(1);
  expect(noFile.stderr).toContain("There is no file");

  await writeFile(join(folder, "bad.tar"), "not a tar file at all");
  const bad = run(target.database, target.directory, "import", join(folder, "bad.tar"));
  expect(bad.status).toBe(1);
}, 60_000);

describe("history imported from another tool", () => {
  const pdf = Buffer.from("%PDF-1.7\nOld receipt\n%%EOF\n");

  /** A workspace mid-import: a running job with its sealed key, and a thread with a file. */
  async function importing() {
    const install = await freshInstall();
    const space = await createWorkspace(install.db, "Imported", [SITE]);
    const boss = await addPerson(install, space.id, "owner");
    const agent = await addPerson(install, space.id, "member");
    const scope = { workspaceId: space.id, source: "crisp", sourceAccount: "site-1" };
    const options = {
      bring: ["conversations" as const],
      teammates: { "op-1": agent.id },
      appUserIdsConfirmed: true,
    };
    const tooLong = "x".repeat(1001);
    const written = await withWorkspace(install.db, space.id, (tx) =>
      writePage(
        tx,
        { ...scope, options },
        [{ kind: "savedReply", shortcut: tooLong, text: "Hi" }],
        [],
        NO_LIMITS,
      ),
    );
    await install.owner.insert(importJob).values({
      ...scope,
      options,
      secret: Buffer.from("a sealed key"),
      skipped: written.skipped,
      createdBy: boss.id,
    });
    const [contact] = await install.owner
      .insert(importedContact)
      .values({ ...scope, sourceId: "people:1", email: "Jo@Example.com", appUserId: "u-1" })
      .returning();
    const [thread] = await install.owner
      .insert(importedConversation)
      .values({
        ...scope,
        sourceId: "session_1",
        contactId: contact?.id ?? "",
        labels: ["vip"],
        startedAt: new Date("2024-05-01T10:00:00Z"),
      })
      .returning();
    const [reply] = await install.owner
      .insert(importedMessage)
      .values({
        ...scope,
        sourceId: "session_1/2",
        conversationId: thread?.id ?? "",
        position: 2,
        side: "teammate",
        operatorId: agent.id,
        body: "Here is your receipt",
        note: false,
        createdAt: new Date("2024-05-01T10:02:00Z"),
      })
      .returning();
    const storageKey = `${space.id}/import-${randomUUID()}`;
    await install.store.put(storageKey, pdf, "application/octet-stream");
    await install.owner.insert(importedFile).values({
      ...scope,
      sourceId: "session_1/2/file",
      messageId: reply?.id ?? "",
      name: "receipt.pdf",
      contentType: "application/octet-stream",
      byteSize: pdf.length,
      storageKey,
    });
    return { install, space, agentEmail: agent.email };
  }

  test("comes along with its files and teammates, and a running import as cancelled with no key", async () => {
    const { install, space, agentEmail } = await importing();
    const bytes = await collect(exportArchive(install.db, install.store, space.id));
    const json = await archiveJson<{ importJobs: Record<string, unknown>[] }>(bytes);
    expect(json.importJobs).toEqual([expect.objectContaining({ status: "cancelled" })]);
    expect(json.importJobs[0]).not.toHaveProperty("secret");
    expect(bytes.includes(Buffer.from("a sealed key"))).toBe(false);

    const target = await freshInstall();
    expect((await importArchive(target.db, target.store, () => once(bytes))).uploads).toBe(1);
    const [agent] = await target.owner
      .select()
      .from(operator)
      .where(eq(operator.email, agentEmail));
    const [job] = await target.owner.select().from(importJob);
    expect(job).toMatchObject({ status: "cancelled", secret: null });
    expect(job?.options.teammates).toEqual({ "op-1": agent?.id });
    const [said] = await target.owner.select().from(importedMessage);
    expect(said).toMatchObject({ body: "Here is your receipt", operatorId: agent?.id });
    const [file] = await target.owner.select().from(importedFile);
    expect(file?.storageKey.startsWith(`${space.id}/`)).toBe(true);
    const stored = await target.store.get(file?.storageKey ?? "");
    expect(Buffer.from(await new Response(stored).arrayBuffer()).equals(pdf)).toBe(true);
    const [contact] = await target.owner.select().from(importedContact);
    // In lowercase, as the lookups by email expect, even from an archive edited by hand.
    expect(contact).toMatchObject({ email: "jo@example.com", appUserId: "u-1" });
    expect(job?.skipped).toEqual([{ name: "x".repeat(200), reason: "shortcut_invalid" }]);
  }, 30_000);

  test("an archive from before imports, with none of their keys, still imports", async () => {
    const old = await edited((data) => {
      for (const key of [
        "importJobs",
        "importedContacts",
        "importedConversations",
        "importedParticipants",
        "importedFiles",
        "importedMessages",
      ]) {
        delete data[key];
      }
    });
    const target = await freshInstall();
    expect((await importArchive(target.db, target.store, () => once(old))).conversations).toBe(1);
    expect(await target.owner.select().from(importedContact)).toEqual([]);
  }, 30_000);
});

test("the help center comes with its addresses and images, and proves its domain again", async () => {
  const install = await freshInstall();
  const { app, owner } = install;
  const space = await createWorkspace(install.db, "Acme", [SITE]);
  const cookie = await signIn(install, (await addPerson(install, space.id, "owner")).email);
  const inSpace = `/v1/operator/workspaces/${space.id}`;
  const write = (method: string, path: string, body: unknown) =>
    asOperator(app, cookie, method, `${inSpace}${path}`, body);
  await write("PATCH", "/help-center", {
    name: "Acme Help",
    slug: "acme",
    isPublic: true,
    hostname: "help.acme.test",
  });
  await owner
    .update(helpCenter)
    .set({ hostnameVerifiedAt: new Date() })
    .where(eq(helpCenter.workspaceId, space.id));
  const image = (await (
    await app.request(`${inSpace}/help-center/images`, {
      method: "POST",
      headers: { cookie, origin: ORIGIN, "content-type": "image/png" },
      body: await png(4, 3),
    })
  ).json()) as { markdown: string };
  const money = (await (
    await write("POST", "/help-center/categories", { name: "Money", locale: "en" })
  ).json()) as { id: string; groupId: string };
  const design = {
    template: "cover",
    header: "image",
    headerImageId: image.markdown.replace("image:", ""),
    icons: { [money.groupId]: "wallet" },
  };
  await write("PATCH", "/help-center", { design });
  const refunds = (await (
    await write("POST", "/articles", {
      title: "Refunds",
      description: "How to get one",
      body: `Open Billing.\n\n![The button](${image.markdown})`,
      isPublished: true,
      categoryId: money.id,
    })
  ).json()) as { id: string };
  await write("POST", "/articles", {
    title: "Remboursements",
    body: "Ouvrez Facturation.",
    isPublished: true,
    locale: "fr",
    translationOf: refunds.id,
  });
  await owner
    .insert(articleVote)
    .values({ workspaceId: space.id, articleId: refunds.id, helped: 3, notHelped: 1 });
  await owner
    .insert(helpRedirect)
    .values({ workspaceId: space.id, path: "/en/old/", target: "/en/" });
  await owner.insert(helpMiss).values({ workspaceId: space.id, locale: "en", query: "invoice" });
  await owner.insert(helpOldPage).values({
    workspaceId: space.id,
    path: "/en/old/",
    title: "Old",
    problems: ["text"],
    checkedAt: new Date(),
  });
  await owner.insert(helpDeleted).values({
    workspaceId: space.id,
    sourceId: "crisp:acme:en/articles/gone.md",
    path: "/en/gone/",
  });
  const archived = await collect(exportArchive(install.db, install.store, space.id));
  const target = await freshInstall();
  await importArchive(target.db, target.store, () => once(archived));
  const read = async ({ owner }: Install) => {
    const at = <Table extends typeof article | typeof helpCollection>(table: Table) =>
      eq(table.workspaceId, space.id);
    return {
      articles: await owner
        .select({
          id: article.id,
          title: article.title,
          description: article.description,
          body: article.body,
          locale: article.locale,
          groupId: article.groupId,
          path: article.path,
          code: article.code,
          collectionId: article.collectionId,
          publishedAt: article.publishedAt,
        })
        .from(article)
        .where(at(article))
        .orderBy(article.title),
      categories: await owner.select().from(helpCollection).where(at(helpCollection)),
      votes: await owner.select().from(articleVote),
      redirects: await owner.select().from(helpRedirect),
      searches: await owner.select().from(helpMiss),
      oldPages: await owner.select().from(helpOldPage),
      deleted: await owner.select().from(helpDeleted),
    };
  };
  const kept = await read(target);
  expect(kept).toEqual(await read(install));
  expect(kept.articles.map((row) => row.locale)).toEqual(["en", "fr"]);
  const [before] = await install.owner.select().from(helpCenter);
  const [center] = await target.owner.select().from(helpCenter);
  expect(center).toMatchObject({
    slug: "acme",
    name: "Acme Help",
    isPublic: true,
    hostname: "help.acme.test",
    hostnameVerifiedAt: null,
    design,
  });
  expect(center?.hostnameToken).not.toBe(before?.hostnameToken);
  const page = await target.app.request(`/help/acme${kept.articles[0]?.path}`);
  const src = /<img[^>]* src="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  expect(src).toContain("/article-images/");
  expect((await target.app.request(new URL(src).pathname)).status).toBe(200);
  const home = await (await target.app.request("/help/acme/en/")).text();
  const photo = /<img[^>]* class="photo"[^>]*>/.exec(home)?.[0] ?? "";
  expect(photo).toContain(design.headerImageId);
});
