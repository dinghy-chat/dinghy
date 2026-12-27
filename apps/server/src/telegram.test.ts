import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { until } from "../test/delivery.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { fanOutAlerts } from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  alertDelivery,
  event,
  telegramChat,
  telegramPairing,
  visitor,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { appendMessage, type NewAttachment } from "./messages.ts";
import { createTelegramBot } from "./telegram-bot.ts";
import { startWorker, type Worker } from "./worker.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const BOT_USERNAME = "dinghy_test_bot";

interface BotCall {
  method: string;
  body: Record<string, unknown>;
}
let calls: BotCall[] = [];
let sendStatuses: number[] = [];

// Telegram's Bot API, in its place. A sendMessage answers with the next status in `sendStatuses`.
const telegramApi = (async (url: string | URL | Request, init?: RequestInit) => {
  const method = String(url).split("/").at(-1) ?? "";
  calls.push({ method, body: JSON.parse(String(init?.body ?? "{}")) });
  if (method === "getMe") {
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username: BOT_USERNAME } });
  }
  const status = method === "sendMessage" ? (sendStatuses.shift() ?? 200) : 200;
  const description = status === 200 ? undefined : "Forbidden: bot was blocked by the user";
  return Response.json({ ok: status === 200, result: true, description }, { status });
}) as typeof fetch;

const bot = () =>
  createTelegramBot({ token: "123:test-token", publicUrl: PUBLIC_URL, fetch: telegramApi });

let database: TestDatabase;
let owner: Database;
let appDb: Database;
let workerDb: Database;
let space: NewWorkspace;
let server: App;
let auth: ReturnType<typeof createAuth>;
let operatorId: string;
let cookie: string;
const workers: Worker[] = [];

const request = (method: string, path: string, body?: unknown) =>
  asOperator(server, cookie, method, path, body);

const webhookSecret = () =>
  String(calls.find((call) => call.method === "setWebhook")?.body.secret_token);

const update = (text: string, chat: Record<string, unknown> = {}) => ({
  update_id: 1,
  message: {
    message_id: 1,
    date: 0,
    text,
    chat: { id: 4242, type: "private", first_name: "Anna", last_name: "Lee", ...chat },
  },
});

const postUpdate = (body: unknown, secret = webhookSecret()) =>
  server.request("/v1/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(body),
  });

async function startPairing(): Promise<string> {
  const response = await request("POST", "/v1/operator/telegram", {});
  expect(response.status).toBe(200);
  const { url } = (await response.json()) as { url: string };
  const link = new URL(url);
  expect(`${link.origin}${link.pathname}`).toBe(`https://t.me/${BOT_USERNAME}`);
  return link.searchParams.get("start") ?? "";
}

const chatOf = async () =>
  (await owner.select().from(telegramChat).where(eq(telegramChat.operatorId, operatorId)))[0];

const pairingOf = async () =>
  (await owner.select().from(telegramPairing).where(eq(telegramPairing.operatorId, operatorId)))[0];

type Seeded = Partial<Pick<typeof visitor.$inferInsert, "name" | "email" | "country" | "lastPage">>;

async function visitorWrites(body: string | NewAttachment, seeded: Seeded = {}) {
  const visitorId = randomUUID();
  await owner
    .insert(visitor)
    .values({ workspaceId: space.id, id: visitorId, tokenHash: randomUUID(), ...seeded });
  return withWorkspace(appDb, space.id, (tx) =>
    appendMessage(
      tx,
      space.id,
      { kind: "visitor", visitorId },
      { clientId: randomUUID(), ...(typeof body === "string" ? { body } : { attachment: body }) },
    ),
  );
}

const deliveries = () => owner.select().from(alertDelivery);

function runWorker() {
  const worker = startWorker({
    db: workerDb,
    appDb,
    logger,
    telegram: bot(),
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: 20,
    retryMs: 1,
  });
  workers.push(worker);
}

const pair = async () => {
  await postUpdate(update(`/start ${await startPairing()}`));
  expect((await chatOf())?.chatId).toBe("4242");
};

beforeAll(async () => {
  database = await createTestDatabase();
  owner = database.connect("migrator").db;
  appDb = database.connect("app").db;
  workerDb = database.connect("worker").db;
});

afterAll(async () => {
  await database.drop();
});

beforeEach(async () => {
  calls = [];
  sendStatuses = [];
  space = await createWorkspace(appDb, "Acme", ["https://app.example.com"]);
  auth = createAuth({ db: appDb, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  server = createApp({
    alerts: {
      telegram: bot(),
      push: { publicKey: "test", send: async () => "sent" },
      emailAvailable: false,
      secret: AUTH_SECRET,
    },
    auth,
    checks: { postgres: async () => {}, valkey: async () => {} },
    db: appDb,
    logger,
    valkey: null,
  });
  ({ id: operatorId, cookie } = await signedInOperator({
    app: server,
    auth,
    owner,
    workspaceId: space.id,
    role: "member",
  }));
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  await owner.delete(alertDelivery);
  await owner.update(event).set({ needsAlert: false });
  await owner.delete(telegramChat);
  await owner.delete(telegramPairing);
});

describe("pairing", () => {
  test("the settings say Telegram is on, and the webhook is set once per process", async () => {
    const settings = await request("GET", `/v1/operator/workspaces/${space.id}/alerts`);
    expect(await settings.json()).toMatchObject({ telegramAvailable: true });
    await startPairing();
    await startPairing();
    expect(calls.filter((call) => call.method === "setWebhook")).toEqual([
      {
        method: "setWebhook",
        body: {
          url: `${PUBLIC_URL}/v1/telegram/webhook`,
          secret_token: expect.stringMatching(/^[0-9a-f]{64}$/),
          allowed_updates: ["message"],
        },
      },
    ]);
  });

  test("a webhook without the secret is refused", async () => {
    const code = await startPairing();
    expect((await postUpdate(update(`/start ${code}`), "wrong")).status).toBe(401);
    expect(await chatOf()).toBeUndefined();
  });

  test("/start with the code binds the chat once, and the code works only once", async () => {
    const code = await startPairing();
    const answer = await postUpdate(update(`/start ${code}`));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ method: "sendMessage", chat_id: 4242 });
    expect(await chatOf()).toMatchObject({ chatId: "4242", chatName: "Anna Lee" });
    expect(await pairingOf()).toBeUndefined();
    const status = await request("GET", "/v1/operator/telegram");
    expect(await status.json()).toEqual({ chat: { name: "Anna Lee" } });

    const again = await postUpdate(update(`/start ${code}`, { id: 777, username: "mallory" }));
    expect(await again.json()).toMatchObject({
      method: "sendMessage",
      chat_id: 777,
      text: expect.stringContaining("expired"),
    });
    expect((await chatOf())?.chatId).toBe("4242");
  });

  test("cancel revokes the link and keeps a connected chat", async () => {
    await pair();
    const code = await startPairing();
    expect((await request("DELETE", "/v1/operator/telegram/pairing")).status).toBe(200);
    expect(await pairingOf()).toBeUndefined();
    await postUpdate(update(`/start ${code}`, { id: 777 }));
    expect((await chatOf())?.chatId).toBe("4242");
  });

  test("an expired code is refused", async () => {
    const code = await startPairing();
    await owner
      .update(telegramPairing)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(telegramPairing.operatorId, operatorId));
    const answer = await postUpdate(update(`/start ${code}`));
    expect(await answer.json()).toMatchObject({
      method: "sendMessage",
      chat_id: 4242,
      text: expect.stringContaining("expired"),
    });
    expect(await chatOf()).toBeUndefined();
  });

  test("a group chat and other updates are ignored", async () => {
    const code = await startPairing();
    const group = await postUpdate(update(`/start ${code}`, { id: -100, type: "group" }));
    expect(group.status).toBe(200);
    expect(await group.text()).toBe("");
    expect((await postUpdate({ update_id: 2, edited_message: {} })).status).toBe(200);
    expect((await postUpdate(update("hello"))).status).toBe(200);
    expect(await chatOf()).toBeUndefined();
  });

  test("disconnect removes the chat", async () => {
    await pair();
    expect((await request("DELETE", "/v1/operator/telegram")).status).toBe(200);
    expect(await chatOf()).toBeUndefined();
    expect(await (await request("GET", "/v1/operator/telegram")).json()).toEqual({ chat: null });
  });

  test("the Telegram test reaches only the chat, and the device test skips it", async () => {
    await pair();
    const response = await request("POST", "/v1/operator/telegram/test", {});
    expect(await response.json()).toEqual({ sent: 1, failed: 0 });
    expect(calls.filter((call) => call.method === "sendMessage")).toHaveLength(1);
    const device = await request("POST", "/v1/operator/push-test", {});
    expect(device.status).toBe(200);
    expect(await device.json()).toEqual({ sent: 0, failed: 0 });
    expect(calls.filter((call) => call.method === "sendMessage")).toHaveLength(1);
  });

  test("the Telegram test shares the device test's limit", async () => {
    await pair();
    const valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    await new Promise((resolve) => valkey.once("ready", resolve));
    const appWithValkey = createApp({
      alerts: { telegram: bot(), emailAvailable: false, secret: AUTH_SECRET },
      auth,
      checks: { postgres: async () => {}, valkey: async () => {} },
      db: appDb,
      logger,
      valkey,
    });
    const test = (path: string) => asOperator(appWithValkey, cookie, "POST", path, {});
    try {
      for (let sent = 0; sent < 4; sent++) {
        expect((await test("/v1/operator/telegram/test")).status).toBe(200);
      }
      expect((await test("/v1/operator/push-test")).status).toBe(409);
      expect((await test("/v1/operator/telegram/test")).status).toBe(429);
    } finally {
      valkey.disconnect();
    }
  });

  test("a blocked bot clears the chat and keeps a new link", async () => {
    await pair();
    await startPairing();
    sendStatuses = [403];
    const response = await request("POST", "/v1/operator/telegram/test", {});
    expect(await response.json()).toEqual({ sent: 0, failed: 0 });
    expect(await chatOf()).toBeUndefined();
    expect(await pairingOf()).toBeDefined();
  });
});

describe("delivery", () => {
  test("a visitor's file alert names the file in italics", async () => {
    await pair();
    await visitorWrites({
      type: "file",
      name: "a.pdf",
      attachmentId: randomUUID(),
      storageKey: randomUUID(),
      byteSize: 100,
      contentType: "application/octet-stream",
    });
    runWorker();
    await until(() => calls.some((call) => call.method === "sendMessage"), "the file alert to go");
    expect(calls.find((call) => call.method === "sendMessage")?.body.text).toContain(
      "<blockquote><i>Sent the file a.pdf.</i></blockquote>",
    );
  });

  test("a visitor message alerts a Telegram-only operator in HTML with a button", async () => {
    await pair();
    const written = await visitorWrites("<b>Help</b> *please*", {
      name: "Anna Lee",
      email: "anna@acme.com",
      country: "FR",
      lastPage: "https://app.example.com/pricing",
    });
    runWorker();
    await until(
      async () => (await deliveries()).some((row) => row.outcome === "sent"),
      "the alert to go",
    );
    const sent = calls.filter((call) => call.method === "sendMessage");
    expect(sent).toHaveLength(1);
    const body = sent[0]?.body ?? {};
    expect(body).toMatchObject({
      chat_id: "4242",
      text:
        "<b>Anna Lee</b> · Acme\n<blockquote>&lt;b&gt;Help&lt;/b&gt; *please*</blockquote>\n" +
        "anna@acme.com · France · /pricing",
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "Open the conversation",
              url: `${PUBLIC_URL}/open?workspace=${space.id}&conversation=${written.message.conversationId}`,
            },
          ],
        ],
      },
    });
  });

  test("a blocked bot clears the chat", async () => {
    await pair();
    sendStatuses = [403];
    await visitorWrites("Hello?");
    runWorker();
    await until(async () => (await chatOf()) === undefined, "the chat to go");
    await until(
      async () => (await deliveries()).every((row) => row.finishedAt !== null),
      "the alert to finish",
    );
    expect((await deliveries())[0]?.outcome).toBe("skipped");
  });

  test("a rate-limited send fails and goes again", async () => {
    await pair();
    sendStatuses = [429];
    await visitorWrites("Hello?");
    runWorker();
    await until(
      async () => (await deliveries()).some((row) => row.outcome === "sent"),
      "the retry to go",
    );
    expect(calls.filter((call) => call.method === "sendMessage")).toHaveLength(2);
    expect((await deliveries())[0]?.attempts).toBe(2);
    expect((await chatOf())?.chatId).toBe("4242");
  });

  test("a removed member gets nothing", async () => {
    await pair();
    await owner
      .update(workspaceMember)
      .set({ removedAt: new Date() })
      .where(
        and(eq(workspaceMember.workspaceId, space.id), eq(workspaceMember.operatorId, operatorId)),
      );
    await visitorWrites("Hello?");
    while (await fanOutAlerts(workerDb, { push: false, telegram: true, email: false }));
    expect(await deliveries()).toEqual([]);
  });

  test("without the bot, a paired chat does not count", async () => {
    await pair();
    await visitorWrites("Hello?");
    while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: false }));
    expect(await deliveries()).toEqual([]);
  });
});
