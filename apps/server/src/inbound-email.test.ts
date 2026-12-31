import { randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, isNotNull, isNull, max, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, DATABASE_URL, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { png } from "../test/images.ts";
import { finishDelivery } from "./alert-queue.ts";
import { fanOutAlerts, planDelivery } from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { inboundEmailFromConfig, loadConfig } from "./config.ts";
import {
  alertDelivery,
  conversation,
  event,
  message,
  operator,
  replyAddress,
  senderAddress,
  visitor,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import {
  createReplyAddress,
  htmlText,
  inboundAddress,
  pruneReplyAddresses,
  replyText,
  textParts,
} from "./inbound-email.ts";
import { listConversationMessages } from "./message-history.ts";
import { appendMessage, setConversationStatus } from "./messages.ts";
import { createRateLimit } from "./rate-limit.ts";
import { localStore } from "./storage.ts";
import { DAY_MS } from "./time.ts";
import { createUploads } from "./uploads.ts";
import { ADDRESS_EMAILS_PER_DAY } from "./visitor-email.ts";
import { spendVisitorUpload } from "./visitor-uploads.ts";
import { signature } from "./webhooks.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const DOMAIN = "reply.example.com";
const SECRET = "an-inbound-secret-of-at-least-32-characters";
const VISITOR_EMAIL = "ada@example.com";
const OWN_ADDRESS = "chat@dinghy.example";
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let directory: string;
let db: Database;
let workerDb: Database;
let owner: Database;
let valkey: Redis;
let app: App;
let a: NewWorkspace;
let b: NewWorkspace;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  workerDb = database.connect("worker").db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });
  directory = await mkdtemp(join(tmpdir(), "dinghy-inbound-"));
  const uploads = createUploads({
    store: localStore(directory),
    secret: AUTH_SECRET,
    publicUrl: PUBLIC_URL,
  });
  app = createApp({
    db,
    uploads,
    inboundEmail: { domain: DOMAIN, secret: SECRET, ownAddress: OWN_ADDRESS },
    logger,
    valkey,
    checks: { postgres: ok, valkey: ok },
  });
  a = await createWorkspace(db, "Acme", ["https://a.example.com"]);
  b = await createWorkspace(db, "Beta", ["https://b.example.com"]);
});

afterAll(async () => {
  valkey.disconnect();
  await Promise.all([database.drop(), rm(directory, { recursive: true, force: true })]);
});

async function newChat(space = a) {
  const [row] = await owner
    .insert(visitor)
    .values({ workspaceId: space.id, tokenHash: randomUUID(), email: VISITOR_EMAIL })
    .returning({ id: visitor.id });
  const visitorId = row?.id ?? "";
  const conversationId = await startConversation(space, visitorId);
  return { visitorId, conversationId };
}

/** A new conversation of the visitor, so they can have several. */
async function startConversation(space: NewWorkspace, visitorId: string) {
  const [row] = await owner
    .insert(conversation)
    .values({ workspaceId: space.id, visitorId })
    .returning({ id: conversation.id });
  return row?.id ?? "";
}

const addressFor = (space: NewWorkspace, chat: { visitorId: string; conversationId: string }) =>
  withWorkspace(workerDb, space.id, (tx) =>
    createReplyAddress(tx, space.id, chat.visitorId, chat.conversationId, DOMAIN),
  );

interface Attachment {
  filename: string;
  type: string;
  content: Buffer;
  /** An image inside the HTML, referenced by this Content-ID. */
  contentId?: string;
}

interface Mail {
  to: string;
  text?: string;
  html?: string;
  from?: string;
  subject?: string;
  messageId?: string | null | undefined;
  headers?: Record<string, string>;
  attachments?: Attachment[];
}

/** An email as a mail server passes it on, with a text part, or an HTML part, and attachments. */
function mime({
  to,
  text,
  html,
  from = VISITOR_EMAIL,
  subject = "Re: Acme replied to your message",
  messageId = `<${randomUUID()}@mail.example.com>`,
  headers = {},
  attachments = [],
}: Mail): string {
  const head = [
    `From: Ada <${from}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    ...(messageId === null ? [] : [`Message-ID: ${messageId}`]),
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
    "MIME-Version: 1.0",
  ];
  const body =
    html === undefined
      ? ["Content-Type: text/plain; charset=utf-8", "", text ?? ""]
      : ["Content-Type: text/html; charset=utf-8", "", html];
  if (attachments.length === 0) return [...head, ...body].join("\r\n");
  const parts = attachments.map((one) =>
    [
      `Content-Type: ${one.type}; name="${one.filename}"`,
      ...(one.contentId === undefined
        ? [`Content-Disposition: attachment; filename="${one.filename}"`]
        : [`Content-Disposition: inline`, `Content-ID: <${one.contentId}>`]),
      "Content-Transfer-Encoding: base64",
      "",
      one.content.toString("base64").replace(/.{76}/g, "$&\r\n"),
    ].join("\r\n"),
  );
  // Inline images make the email multipart/related, as mail apps send them.
  const related = attachments.some((one) => one.contentId !== undefined);
  return [
    ...head,
    `Content-Type: multipart/${related ? "related" : "mixed"}; boundary="b"`,
    "",
    ...[body.join("\r\n"), ...parts].flatMap((part) => ["--b", part]),
    "--b--",
  ].join("\r\n");
}

const sign = (raw: string, time = Math.floor(Date.now() / 1000), secret = SECRET) =>
  signature(secret, time, raw);

/** Posts as the forwarder does, with the Content-Length that a fixed-size body has. */
const post = (
  raw: string,
  signed = sign(raw),
  server = app,
  length: string | null = String(Buffer.byteLength(raw)),
) =>
  server.request("/v1/inbound-email", {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "dinghy-inbound-signature": signed,
      ...(length !== null && { "content-length": length }),
    },
    body: raw,
  });

/** The conversation's messages and status lines, in order. */
const messagesOf = (conversationId: string) =>
  owner
    .select({
      kind: message.kind,
      body: message.body,
      clientId: message.clientId,
      metadata: message.metadata,
      fromVisitor: sql<boolean>`${message.authorVisitorId} is not null`,
    })
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(asc(message.seq));

const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");

describe("the settings", () => {
  const base = { DATABASE_URL, VALKEY_URL, AUTH_SECRET, PUBLIC_URL };

  test("without both, the route is off, and one alone stops the server", async () => {
    const off = createApp({ db, logger, checks: { postgres: ok, valkey: ok } });
    const raw = mime({ to: "reply+x@reply.example.com", text: "Hi" });
    expect((await post(raw, sign(raw), off)).status).toBe(404);
    expect(() => loadConfig({ ...base, INBOUND_EMAIL_DOMAIN: DOMAIN })).not.toThrow();
    const secretOnly = loadConfig({ ...base, INBOUND_EMAIL_SECRET: SECRET });
    expect(() => inboundEmailFromConfig(secretOnly)).toThrow(/INBOUND_EMAIL_DOMAIN/);
    expect(inboundEmailFromConfig(loadConfig(base))).toBeUndefined();
    expect(() =>
      inboundEmailFromConfig(loadConfig({ ...base, INBOUND_EMAIL_DOMAIN: DOMAIN })),
    ).toThrow(/INBOUND_EMAIL_SECRET/);
    expect(
      inboundEmailFromConfig(
        loadConfig({
          ...base,
          INBOUND_EMAIL_DOMAIN: "Reply.Example.com",
          INBOUND_EMAIL_SECRET: SECRET,
          MAIL_FROM: "Acme <Chat@Dinghy.example>",
        }),
      ),
    ).toEqual({ domain: DOMAIN, secret: SECRET, ownAddress: OWN_ADDRESS });
  });
});

describe("the signature", () => {
  test("a missing, wrong or stale signature adds nothing", async () => {
    const chat = await newChat();
    const raw = mime({ to: await addressFor(a, chat), text: "Signed?" });
    const now = Math.floor(Date.now() / 1000);
    for (const signed of [
      "",
      sign(raw, now, "another-secret-of-at-least-32-characters"),
      sign(`${raw} `, now),
      sign(raw, now - 6 * 60),
      sign(raw, now + 6 * 60),
    ]) {
      const answer = await post(raw, signed);
      expect(answer.status).toBe(401);
      expect(await answer.json()).toMatchObject({ error: { code: "bad_signature" } });
    }
    expect(await messagesOf(chat.conversationId)).toEqual([]);
    expect((await post(raw, sign(raw, now - 4 * 60))).status).toBe(200);
  });

  test("a length over 25 MB is refused before the body is read", async () => {
    // The body is small: only the declared length can refuse it.
    const answer = await post("a", "t=0,v1=0", app, String(25 * 1024 * 1024 + 1));
    expect(answer.status).toBe(413);
    expect(await answer.json()).toMatchObject({ error: { code: "too_large" } });
  });

  test("a body without a Content-Length is refused before it is read", async () => {
    const chat = await newChat();
    const raw = mime({ to: await addressFor(a, chat), text: "Streamed" });
    const answer = await post(raw, sign(raw), app, null);
    expect(answer.status).toBe(411);
    expect(await answer.json()).toMatchObject({ error: { code: "length_required" } });
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });
});

describe("a reply", () => {
  test("goes to its address's conversation and reopens it, not the visitor's open one", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    await withWorkspace(db, a.id, (tx) =>
      setConversationStatus(tx, a.id, chat.conversationId, "closed", {
        kind: "visitor",
        visitorId: chat.visitorId,
      }),
    );
    const newer = await startConversation(a, chat.visitorId);
    const answer = await post(mime({ to, text: "Still broken, sorry." }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true });
    expect(await messagesOf(newer)).toEqual([]);
    const [reply] = await owner
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, chat.conversationId));
    expect(reply?.status).toBe("open");
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => line.kind)).toEqual(["closed", "reopened", "text"]);
    expect(lines[2]).toMatchObject({
      body: "Still broken, sorry.",
      fromVisitor: true,
      metadata: { via: "email" },
    });
    // A normal visitor message: it alerts the team.
    const [created] = await owner
      .select({ needsAlert: event.needsAlert })
      .from(event)
      .where(
        sql`${event.payload}->>'conversationId' = ${chat.conversationId} and ${event.kind} = 'message.created'`,
      );
    expect(created?.needsAlert).toBe(true);
  });

  test("is cut at the quote of Dinghy's email, and kept whole without one", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    const quoted = [
      "Thanks, that works.",
      "",
      "Ada",
      "",
      "On Mon, 13 Nov 2026 at 10:00, Acme <support@acme.example> wrote:",
      "> Write your reply above this line",
      ">",
      "> Hi,",
    ].join("\r\n");
    expect((await post(mime({ to, text: quoted }))).status).toBe(200);
    const plain = "No quote here.\n\n> A quote of something else\n\n--\nAda";
    expect((await post(mime({ to, text: plain }))).status).toBe(200);
    expect((await messagesOf(chat.conversationId)).map((line) => line.body)).toEqual([
      "Thanks, that works.\n\nAda",
      plain,
    ]);
  });

  test("keeps paragraph breaks and hides styles after a capital dotted I", () => {
    expect(htmlText("<P>İstanbul</P><STYLE>p { color: red }</STYLE><p>Order 42</p>")).toBe(
      "İstanbul\nOrder 42",
    );
  });

  test("keeps literal less-than signs in HTML text", () => {
    expect(htmlText("<p>Qty < 5</p><p>Please advise.</p>")).toBe("Qty < 5\nPlease advise.");
    expect(htmlText("1<2 and 3<")).toBe("1<2 and 3<");
  });

  test("from an HTML-only mail app is read as text", async () => {
    const chat = await newChat();
    const html =
      "<html><head><style>p { color: red }</style></head><body><div>Got it &amp;\n  thanks&#33;</div><div>Ada</div>" +
      "<blockquote><p>Write your reply above this line</p><p>Hi,</p></blockquote></body></html>";
    expect((await post(mime({ to: await addressFor(a, chat), html }))).status).toBe(200);
    expect((await messagesOf(chat.conversationId))[0]?.body).toBe("Got it & thanks!\nAda");
  });

  test("from an HTML-only mail app decodes entities, before the marker is found", async () => {
    const chat = await newChat();
    const html =
      "<div>Merci, &ccedil;a marche&nbsp;&#x21;</div><div>&Agrave; bient&ocirc;t &#8211; Ada</div><br>" +
      "<div>Le lun. 13 nov., Acme a &eacute;crit&#160;:</div>" +
      "<blockquote><p>&Eacute;crivez votre r&eacute;ponse au-dessus de cette ligne</p><p>Bonjour,</p></blockquote>";
    expect((await post(mime({ to: await addressFor(a, chat), html }))).status).toBe(200);
    expect((await messagesOf(chat.conversationId)).map((line) => line.body)).toEqual([
      "Merci, ça marche !\nÀ bientôt – Ada",
    ]);
  });

  test("longer than a message goes in as several, and a retry adds none", async () => {
    const chat = await newChat();
    const first = "a".repeat(MESSAGE_MAX - 100);
    const second = "b".repeat(MESSAGE_MAX - 30);
    const raw = mime({
      to: await addressFor(a, chat),
      text: `${first}\n\n${second}`,
      attachments: [
        { filename: "run.exe", type: "application/octet-stream", content: Buffer.from("MZ") },
      ],
    });
    expect((await post(raw)).status).toBe(200);
    expect((await post(raw)).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    // The note does not fit beside the second part, so it comes whole after it.
    expect(lines.map((line) => line.body)).toEqual([
      first,
      second,
      "1 attachment was left out. The chat takes up to 5 per email, of the types and sizes it allows.",
    ]);
    expect(lines.map((line) => line.clientId.replace(/^email:[0-9a-f]{64}/, ""))).toEqual([
      ":text1",
      ":text2",
      ":text3",
    ]);
  });

  test("keeps all eleven lines when breaking at every line would exceed ten messages", async () => {
    const chat = await newChat();
    const text = Array(11).fill("a".repeat(9010)).join("\n");
    expect((await post(mime({ to: await addressFor(a, chat), text }))).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    expect(lines).toHaveLength(10);
    expect(lines.map((line) => line.body).join("")).toBe(text);
  });

  test("refuses a partial reply but accepts a long quote after a complete marker", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    const gap = " ".repeat(500_000);
    expect((await post(mime({ to, text: `Hi\n${gap}\nLast sentence` }))).status).toBe(413);
    expect(await messagesOf(chat.conversationId)).toEqual([]);
    const text = `Thanks\nWrite your reply above this line\n${gap}Old text`;
    expect((await post(mime({ to, text }))).status).toBe(200);
    expect(await messagesOf(chat.conversationId)).toMatchObject([{ body: "Thanks" }]);
  });

  test("with more than 10 messages of text is refused, and adds nothing", async () => {
    const chat = await newChat();
    const text = Array.from({ length: 11 }, () => "x".repeat(MESSAGE_MAX)).join("\n\n");
    const answer = await post(mime({ to: await addressFor(a, chat), text }));
    expect(answer.status).toBe(413);
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });

  test.each([
    ["with a Message-ID", "<mail@example.com>", ["image", "text"]],
    ["without a Message-ID", null, ["image", "text", "image", "text"]],
  ])(
    "redelivery %s uses the ID when present and the raw bytes otherwise",
    async (_, messageId, kinds) => {
      const chat = await newChat();
      const to = await addressFor(a, chat);
      const image = { filename: "shot.png", type: "image/png", content: await png() };
      const raw = mime({ to, text: "Once", attachments: [image], messageId });
      expect((await post(raw)).status).toBe(200);
      expect((await post(raw)).status).toBe(200);
      expect((await messagesOf(chat.conversationId)).map((line) => line.kind)).toEqual([
        "image",
        "text",
      ]);
      const forwarded = `Received: by mx.example.com\r\n${raw}`;
      expect((await post(forwarded)).status).toBe(200);
      const lines = await messagesOf(chat.conversationId);
      expect(lines.map((line) => line.kind)).toEqual(kinds);
      expect(lines[0]?.clientId).toMatch(/^email:[0-9a-f]{64}:1$/);
      expect(lines[1]?.clientId).toMatch(/^email:[0-9a-f]{64}:text1$/);
    },
  );

  test("sent again after the visitor's bytes for the day are spent, it adds no note about its attachment", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    const image = { filename: "shot.png", type: "image/png", content: await png() };
    const raw = mime({ to, text: "", attachments: [image] });
    expect((await post(raw)).status).toBe(200);
    const wait = await spendVisitorUpload(
      createRateLimit(valkey, logger),
      { workspaceId: a.id, visitorId: chat.visitorId, clientAddress: null },
      100 * 1024 * 1024,
    );
    expect(wait).toBeGreaterThan(0);
    expect((await post(raw)).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => line.kind)).toEqual(["image"]);
  });

  test("from another address is taken, and the team sees it", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    await post(mime({ to, text: "Same person", from: "ADA@example.com" }));
    await post(mime({ to, text: "Forwarded", from: "ada.work@example.org" }));
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => line.metadata)).toEqual([
      { via: "email" },
      { via: "email", fromAddress: "ada.work@example.org" },
    ]);
    const { messages } = await withWorkspace(db, a.id, (tx) =>
      listConversationMessages(tx, a.id, chat.conversationId, { after: 0n }, 10),
    );
    expect(messages.map(({ via, fromAddress }) => ({ via, fromAddress }))).toEqual([
      { via: "email", fromAddress: null },
      { via: "email", fromAddress: "ada.work@example.org" },
    ]);
  });

  test("from a robot is dropped", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    for (const mail of [
      { headers: { "Auto-Submitted": "auto-replied" } },
      { headers: { Precedence: "bulk" } },
      { headers: { Precedence: "list" } },
      { subject: "Out of Office: Re: Acme replied to your message" },
      { subject: "Automatic reply: Acme replied to your message" },
      { subject: "Réponse automatique : Acme a répondu à votre message" },
      { subject: "Out of Office AutoReply: Acme replied to your message" },
      { subject: "Automatische Antwort: Acme hat auf Ihre Nachricht geantwortet" },
      { subject: "Abwesenheitsnotiz" },
      { subject: "Resposta automática: Acme respondeu à sua mensagem" },
      { subject: "Ausência temporária: Acme respondeu à sua mensagem" },
    ]) {
      expect((await post(mime({ to, text: "I am away", ...mail }))).status).toBe(200);
    }
    expect(await messagesOf(chat.conversationId)).toEqual([]);
    await post(mime({ to, text: "A person", headers: { "Auto-Submitted": "no" } }));
    expect(await messagesOf(chat.conversationId)).toHaveLength(1);
  });

  test.each([
    "Automatic reply does not work",
    "Absence de réponse à ma demande",
    "Respuesta automática no funciona",
    "Automatische Antworten deaktivieren",
    "Ausência de reembolso",
  ])("from a person who writes %j stays", async (subject) => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    await post(mime({ to, text: "Please help", subject }));
    expect(await messagesOf(chat.conversationId)).toHaveLength(1);
  });

  test("with no sender is dropped, so it never passes as the visitor's", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    const noSender = mime({ to, text: "Who am I?" }).replace(/^From: .*\r\n/m, "");
    expect((await post(noSender)).status).toBe(200);
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });

  test("from a blocked visitor is refused", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    await owner
      .update(visitor)
      .set({ blockedAt: new Date() })
      .where(eq(visitor.id, chat.visitorId));
    const answer = await post(mime({ to, text: "Let me in" }));
    expect(answer.status).toBe(403);
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });

  test("to a suspended workspace is refused as suspended", async () => {
    const space = await createWorkspace(db, "Paused", ["https://p.example.com"]);
    const chat = await newChat(space);
    const to = await addressFor(space, chat);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    const answer = await post(mime({ to, text: "Anyone there?" }));
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ error: { code: "suspended" } });
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });

  test("to a deleted workspace is refused as an unknown address", async () => {
    const space = await createWorkspace(db, "Gone", ["https://g.example.com"]);
    const chat = await newChat(space);
    const to = await addressFor(space, chat);
    await owner.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, space.id));
    const answer = await post(mime({ to, text: "Hello?" }));
    expect(answer.status).toBe(404);
    expect(await answer.json()).toMatchObject({ error: { code: "not_found" } });
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });
});

describe("attachments", () => {
  test("an image and a file become messages before the text", async () => {
    const chat = await newChat();
    const raw = mime({
      to: await addressFor(a, chat),
      text: "Here you go",
      attachments: [
        { filename: "shot.png", type: "image/png", content: await png() },
        { filename: "invoice.pdf", type: "application/pdf", content: pdf },
      ],
    });
    expect((await post(raw)).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => [line.kind, line.body])).toEqual([
      ["image", null],
      ["file", null],
      ["text", "Here you go"],
    ]);
    expect(lines[1]?.metadata).toMatchObject({ via: "email", file: { name: "invoice.pdf" } });
  });

  test("one too large, of a refused type or past the fifth is left out, and the text says so", async () => {
    const chat = await newChat();
    await owner.update(visitor).set({ locale: "fr" }).where(eq(visitor.id, chat.visitorId));
    const file = (filename: string) => ({ filename, type: "application/pdf", content: pdf });
    const raw = mime({
      to: await addressFor(a, chat),
      text: "Voici",
      attachments: [
        file("1.pdf"),
        { filename: "big.txt", type: "text/plain", content: Buffer.alloc(11 * 1024 * 1024, "a") },
        { filename: "run.exe", type: "application/octet-stream", content: Buffer.from("MZ") },
        file("2.pdf"),
        file("3.pdf"),
        file("4.pdf"),
        file("5.pdf"),
      ],
    });
    expect((await post(raw)).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => line.kind)).toEqual(["file", "file", "file", "text"]);
    expect(lines.at(-1)?.body).toBe(
      "Voici\n\n4 pièces jointes n'ont pas été ajoutées. Le chat accepte jusqu'à 5 pièces jointes par e-mail, aux formats et aux tailles qu'il autorise.",
    );
  });

  test("a small inline image, such as a signature logo, is skipped, and a large one or a file kept", async () => {
    const chat = await newChat();
    // Random pixels do not compress, so this PNG is well over 16 KB.
    const noise = Buffer.from(Array.from({ length: 96 * 96 * 3 }, () => randomInt(256)));
    const screenshot = await sharp(noise, { raw: { width: 96, height: 96, channels: 3 } })
      .png()
      .toBuffer();
    expect(screenshot.byteLength).toBeGreaterThan(16 * 1024);
    const raw = mime({
      to: await addressFor(a, chat),
      text: "See the screenshot",
      attachments: [
        { filename: "logo.png", type: "image/png", content: await png(), contentId: "logo" },
        { filename: "shot.png", type: "image/png", content: screenshot, contentId: "shot" },
        // A small file in the same part is no logo, so it stays.
        {
          filename: "terms.pdf",
          type: "application/pdf",
          content: Buffer.from("%PDF-1.4"),
          contentId: "terms",
        },
      ],
    });
    expect((await post(raw)).status).toBe(200);
    const lines = await messagesOf(chat.conversationId);
    expect(lines.map((line) => line.kind)).toEqual(["image", "file", "text"]);
    expect(lines[0]?.metadata).toMatchObject({ image: { width: 96, height: 96 } });
  });

  test("with no text, the note stands alone", async () => {
    const chat = await newChat();
    const raw = mime({
      to: await addressFor(a, chat),
      attachments: [
        { filename: "run.exe", type: "application/octet-stream", content: Buffer.from("MZ") },
      ],
    });
    expect((await post(raw)).status).toBe(200);
    expect((await messagesOf(chat.conversationId)).map((line) => line.body)).toEqual([
      "1 attachment was left out. The chat takes up to 5 per email, of the types and sizes it allows.",
    ]);
  });
});

describe("an email to the workspace's own address", () => {
  const TOKEN = "0123456789abcdefghijklmno";

  /** A workspace of its own that takes email, and the address. */
  async function inbox() {
    const space = await createWorkspace(db, "Acme", ["https://a.example.com"]);
    await owner.update(workspace).set({ emailInboxToken: TOKEN }).where(eq(workspace.id, space.id));
    return { space, to: inboundAddress(space.id, TOKEN, DOMAIN) };
  }

  const visitorsOf = (space: NewWorkspace) =>
    owner.select().from(visitor).where(eq(visitor.workspaceId, space.id));
  const chatsOf = (space: NewWorkspace) =>
    owner.select().from(conversation).where(eq(conversation.workspaceId, space.id));
  /** A forwarded email: To still names the team's address, and a header the one it went on to. */
  const forwarded = (to: string, mail: Omit<Mail, "to"> = {}, header = "Delivered-To") =>
    mime({
      to: "support@acme.example",
      subject: "Broken login",
      text: "I cannot sign in.",
      ...mail,
      headers: { [header]: to, ...mail.headers },
    });

  test("oversized mail from a new sender leaves no contact or chat", async () => {
    const { space, to } = await inbox();
    const text = "a".repeat(10 * MESSAGE_MAX + 1);
    expect((await post(forwarded(to, { text }))).status).toBe(413);
    expect(await visitorsOf(space)).toEqual([]);
    expect(await chatsOf(space)).toEqual([]);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    expect((await post(forwarded(to, { text }))).status).toBe(403);
  });

  test("an earlier current inbox address wins over a later reply in the same workspace", async () => {
    const { space, to } = await inbox();
    const chat = await newChat(space);
    const expired = to.replace(TOKEN, "a".repeat(25));
    const headers = { Cc: to, "Delivered-To": await addressFor(space, chat) };
    expect((await post(mime({ to: expired, headers, text: "New question" }))).status).toBe(200);
    expect(await chatsOf(space)).toHaveLength(2);
    expect(await messagesOf(chat.conversationId)).toEqual([]);
  });

  test("starts a chat with a new contact, under its subject", async () => {
    const { space, to } = await inbox();
    expect((await post(forwarded(to))).status).toBe(200);
    expect(await visitorsOf(space)).toMatchObject([
      { email: VISITOR_EMAIL, name: "Ada", userId: null },
    ]);
    const [chat] = await chatsOf(space);
    expect(chat?.status).toBe("open");
    expect(await messagesOf(chat?.id ?? "")).toMatchObject([
      {
        body: "Broken login\n\nI cannot sign in.",
        fromVisitor: true,
        metadata: { via: "email" },
      },
    ]);
  });

  test.each(["X-Forwarded-To", "X-Original-To", "Received"])(
    "is found by its %s header",
    async (header) => {
      const { space, to } = await inbox();
      const value = header === "Received" ? `from mx.example by mail.example for <${to}>` : to;
      expect((await post(forwarded(value, {}, header))).status).toBe(200);
      expect(await chatsOf(space)).toHaveLength(1);
    },
  );

  test("a second one from the same person goes in the open chat, without the subject of an answer", async () => {
    const { space, to } = await inbox();
    await post(forwarded(to));
    const answer = forwarded(to, {
      from: VISITOR_EMAIL.toUpperCase(),
      subject: "Re: Broken login",
      text: "It works now.",
      headers: { "In-Reply-To": "<one@mail.example.com>" },
    });
    // The forwarder's retry adds nothing.
    for (const raw of [answer, answer]) expect((await post(raw)).status).toBe(200);
    expect(await visitorsOf(space)).toHaveLength(1);
    const [chat, ...others] = await chatsOf(space);
    expect(others).toEqual([]);
    expect((await messagesOf(chat?.id ?? "")).map((line) => line.body)).toEqual([
      "Broken login\n\nI cannot sign in.",
      "It works now.",
    ]);
  });

  test.each(["pat=returns@example.com", "help&billing@example.com", "jörg@example.com"])(
    "from %s arrives",
    async (from) => {
      const { space, to } = await inbox();
      expect((await post(forwarded(to, { from }))).status).toBe(200);
      expect(await chatsOf(space)).toHaveLength(1);
      expect((await visitorsOf(space)).map((one) => one.email)).toEqual([from]);
    },
  );

  test("from the team's own sender address starts nothing", async () => {
    const { space, to } = await inbox();
    const from = "support@chat.acme.example";
    const [creator] = await owner
      .insert(operator)
      .values({ name: "Maya", email: `${randomUUID()}@example.com` })
      .returning({ id: operator.id });
    await owner.insert(senderAddress).values({
      workspaceId: space.id,
      createdBy: creator?.id ?? "",
      address: from,
      name: "Acme",
      domain: "chat.acme.example",
    });
    expect((await post(forwarded(to, { from }))).status).toBe(200);
    expect(await chatsOf(space)).toEqual([]);
  });

  test.each(["pat@example..com", "pat@-example.com", "pat@example-.com", "pat@10.0.0.10"])(
    "from %s starts nothing, as no answer could reach it",
    async (from) => {
      const { space, to } = await inbox();
      expect((await post(forwarded(to, { from }))).status).toBe(200);
      expect(await visitorsOf(space)).toEqual([]);
    },
  );

  test("never joins a visitor with the same email, because From can be faked", async () => {
    const { space, to } = await inbox();
    const known = await newChat(space);
    await post(forwarded(to));
    expect(await visitorsOf(space)).toHaveLength(2);
    expect(await messagesOf(known.conversationId)).toEqual([]);
  });

  test("a wrong or turned-off address, and one of another workspace, adds nothing", async () => {
    const { space, to } = await inbox();
    const moved = to.replace(space.id.replaceAll("-", ""), b.id.replaceAll("-", ""));
    expect((await post(forwarded(moved))).status).toBe(404);
    expect((await post(forwarded(to.replace(TOKEN, "a".repeat(25))))).status).toBe(404);
    await owner.update(workspace).set({ emailInboxToken: null }).where(eq(workspace.id, space.id));
    expect((await post(forwarded(to))).status).toBe(404);
    expect(await visitorsOf(space)).toEqual([]);
  });

  test("mail from Dinghy itself and automatic mail start nothing, but Gmail's code does", async () => {
    const { space, to } = await inbox();
    const bulk = { headers: { Precedence: "bulk" } };
    for (const mail of [
      { from: OWN_ADDRESS },
      bulk,
      { headers: { "Auto-Submitted": "auto-replied" } },
    ]) {
      expect((await post(forwarded(to, mail))).status).toBe(200);
    }
    expect(await visitorsOf(space)).toEqual([]);
    await post(
      forwarded(to, { from: "forwarding-noreply@google.com", text: "Code: 123", ...bulk }),
    );
    expect(await chatsOf(space)).toHaveLength(1);
  });

  test("from a blocked person, or to a closed workspace, is refused", async () => {
    const { space, to } = await inbox();
    await post(forwarded(to));
    await owner
      .update(visitor)
      .set({ blockedAt: new Date() })
      .where(eq(visitor.workspaceId, space.id));
    expect((await post(forwarded(to))).status).toBe(403);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    const closed = await post(forwarded(to, { from: "new@example.com" }));
    expect(await closed.json()).toMatchObject({ error: { code: "suspended" } });
    // A closed workspace gets no contact without a chat.
    expect(await visitorsOf(space)).toHaveLength(1);
  });

  test("one sender's emails are limited, and another's still arrive", async () => {
    const { space, to } = await inbox();
    for (let sent = 0; sent < 20; sent += 1) expect((await post(forwarded(to))).status).toBe(200);
    const over = await post(forwarded(to));
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).not.toBeNull();
    expect((await post(forwarded(to, { from: "bob@example.com" }))).status).toBe(200);
    expect(await visitorsOf(space)).toHaveLength(2);
  });

  /** The person's chat, a member who answers in it, and the emails the answers make. */
  async function answered(space: NewWorkspace, to: string) {
    await post(forwarded(to));
    const [chat] = await chatsOf(space);
    const [person] = await owner
      .insert(operator)
      .values({ name: "Maya", email: `${randomUUID()}@example.com` })
      .returning({ id: operator.id });
    const operatorId = person?.id ?? "";
    await owner
      .insert(workspaceMember)
      .values({ workspaceId: space.id, operatorId, role: "owner" });
    const say = (body: string, conversationId = chat?.id ?? "") =>
      withWorkspace(db, space.id, (tx) =>
        appendMessage(
          tx,
          space.id,
          { kind: "operator", operatorId, conversationId },
          { clientId: randomUUID(), body },
        ),
      );
    /** The reply emails that wait, each with the email it would send now. A worker has each one. */
    const emails = async () => {
      while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: true }));
      const rows = await owner
        .update(alertDelivery)
        .set({ claimedUntil: sql`now() + interval '1 minute'` })
        .where(
          and(
            eq(alertDelivery.workspaceId, space.id),
            isNotNull(alertDelivery.visitorId),
            isNull(alertDelivery.finishedAt),
          ),
        )
        .returning();
      const options = {
        publicUrl: PUBLIC_URL,
        secret: AUTH_SECRET,
        uploadsOrigin: PUBLIC_URL,
        inboundDomain: DOMAIN,
      };
      return Promise.all(
        rows.map(async (row) => ({
          row,
          plan: await planDelivery(
            workerDb,
            { ...row, eventSeq: String(row.eventSeq), isLate: false },
            options,
          ),
        })),
      );
    };
    /** The email went out an hour ago, so the gap before the next one is over. */
    const sent = async (row: typeof alertDelivery.$inferSelect) => {
      await finishDelivery(
        workerDb,
        { ...row, eventSeq: String(row.eventSeq), isLate: false },
        "sent",
      );
      await owner
        .update(alertDelivery)
        .set({ finishedAt: sql`now() - interval '1 hour'` })
        .where(eq(alertDelivery.id, row.id));
    };
    return { chat, say, emails, sent };
  }

  test("the team's reply goes out by email even when the workspace emails no visitor", async () => {
    const { space, to } = await inbox();
    await owner
      .update(workspace)
      .set({ replyEmailDelayMinutes: 0 })
      .where(eq(workspace.id, space.id));
    const { chat, say, emails } = await answered(space, to);
    await say("Try again now.");
    await say("Try again now.", (await newChat(space)).conversationId);
    // Only the person who has no widget. The other visitor has the chat.
    expect(await emails()).toMatchObject([
      { row: { conversationId: chat?.id }, plan: { channel: "email", to: VISITOR_EMAIL } },
    ]);
  });

  test("the email holds every reply, and the next one only the replies after it", async () => {
    const { space, to } = await inbox();
    const { chat, say, emails, sent } = await answered(space, to);
    for (let n = 1; n <= 7; n += 1) await say(`Step ${n} of the fix.`);
    const [first] = await emails();
    if (first?.plan?.channel !== "email") throw new Error("There is no email");
    for (let n = 1; n <= 7; n += 1) expect(first.plan.text).toContain(`Step ${n} of the fix.`);
    await sent(first.row);
    // An old email's row is pruned, and an import has none.
    await owner.delete(alertDelivery).where(eq(alertDelivery.id, first.row.id));
    expect((await post(forwarded(to, { text: "It works, thanks." }))).status).toBe(200);
    expect((await messagesOf(chat?.id ?? "")).at(-1)).toMatchObject({
      body: "Broken login\n\nIt works, thanks.",
      fromVisitor: true,
    });
    await say("Glad to hear it.");
    const [next] = await emails();
    if (next?.plan?.channel !== "email") throw new Error("There is no second email");
    expect(next.plan.text).toContain("Glad to hear it.");
    expect(next.plan.text).not.toContain("of the fix.");
  });

  test("says how many older replies did not fit, and counts them as handled", async () => {
    const { space, to } = await inbox();
    const { say, emails, sent } = await answered(space, to);
    for (let n = 1; n <= 102; n += 1) await say(`Step ${n} of the fix.`);
    const [first] = await emails();
    if (first?.plan?.channel !== "email") throw new Error("There is no email");
    expect(first.plan.text).toContain("2 earlier messages are not in this email.");
    expect(first.plan.html).toContain("2 earlier messages are not in this email.");
    expect(first.plan.text).not.toContain("Step 2 of the fix.");
    expect(first.plan.text).toContain("Step 3 of the fix.");
    expect(first.plan.text).toContain("Step 102 of the fix.");
    await sent(first.row);
    await say("Glad it works.");
    const [next] = await emails();
    expect(next?.plan).toMatchObject({ text: expect.not.stringContaining("of the fix.") });
  });

  test("stays under Gmail's 102 KB, and says how many replies that left out", async () => {
    const { space, to } = await inbox();
    const { say, emails } = await answered(space, to);
    for (let n = 1; n <= 30; n += 1) await say(`Step ${n}. ${"x".repeat(3500)}`);
    const [email] = await emails();
    if (email?.plan?.channel !== "email") throw new Error("There is no email");
    const { text, html } = email.plan;
    expect(Buffer.byteLength(html ?? "")).toBeLessThan(102_000);
    const held = text.match(/^Step \d+/gm) ?? [];
    expect(held.at(-1)).toBe("Step 30");
    expect(held.length).toBeLessThan(30);
    expect(text).toContain(`${30 - held.length} earlier messages are not in this email.`);
  });

  test("a reply written while the email is made is not one it left out", async () => {
    const { space, to } = await inbox();
    const { say, emails } = await answered(space, to);
    await say("Try again now.");
    // The email needs a chat link after it read the replies, so this holds it right there.
    const made = await owner.transaction(async (tx) => {
      await tx.execute(sql`lock table chat_link in exclusive mode`);
      const making = emails();
      await vi.waitFor(async () => {
        const waiting = await tx.execute(
          sql`select 1 from pg_locks where relation = 'chat_link'::regclass and not granted`,
        );
        expect(waiting.rows).toHaveLength(1);
      }, 5000);
      await say("And clear the cache.");
      return { making };
    });
    const [email] = await made.making;
    expect(email?.plan).toMatchObject({ text: expect.stringContaining("Try again now.") });
    expect(email?.plan).toMatchObject({ text: expect.not.stringContaining("not in this email") });
  });

  test("a reply past the address's emails of the day waits for room", async () => {
    const { space, to } = await inbox();
    const { say, emails, sent } = await answered(space, to);
    await say("Reply 0");
    const [first] = await emails();
    if (first === undefined) throw new Error("There is no email");
    await sent(first.row);
    const [row] = await owner
      .select()
      .from(alertDelivery)
      .where(eq(alertDelivery.id, first.row.id));
    if (row?.finishedAt == null) throw new Error("The email did not finish");
    await owner.insert(alertDelivery).values(
      Array.from({ length: ADDRESS_EMAILS_PER_DAY - 1 }, (_, index) => ({
        ...row,
        id: randomUUID(),
        eventSeq: BigInt(1000 + index),
      })),
    );
    await say("One more thing.");
    const until = new Date(row.finishedAt.getTime() + DAY_MS);
    expect(await emails()).toMatchObject([{ plan: { channel: "later", until } }]);
  });

  test("two emails to one person never go at the same time", async () => {
    const { space, to } = await inbox();
    const { say, emails } = await answered(space, to);
    await say("Try again now.");
    expect(await emails()).toHaveLength(1);
    // A worker has that email, so this reply gets its own. Then the first one's claim runs out.
    await say("And clear the cache.");
    await owner
      .update(alertDelivery)
      .set({ coveredFromSeq: null, coveredToSeq: null })
      .where(eq(alertDelivery.workspaceId, space.id));
    const both = await emails();
    expect(both.map(({ plan }) => plan?.channel).sort()).toEqual(["email", "later"]);
    const email = both.find(({ plan }) => plan?.channel === "email")?.plan;
    expect(email).toMatchObject({ text: expect.stringContaining("Try again now.") });
    expect(email).toMatchObject({ text: expect.stringContaining("And clear the cache.") });
  });

  test("a transcript's replies are not emailed again, also once its row is gone", async () => {
    const { space, to } = await inbox();
    const { chat, say, emails } = await answered(space, to);
    await say("Try again now.");
    const [newest] = await owner
      .select({ seq: max(message.seq) })
      .from(message)
      .where(eq(message.conversationId, chat?.id ?? ""));
    await owner
      .update(conversation)
      .set({ transcriptSentSeq: newest?.seq })
      .where(eq(conversation.id, chat?.id ?? ""));
    await say("Glad it works.");
    const [email] = await emails();
    if (email?.plan?.channel !== "email") throw new Error("There is no email");
    expect(email.plan.text).toContain("Glad it works.");
    expect(email.plan.text).not.toContain("Try again now.");
  });

  test("a sender with a name and no address starts nothing", async () => {
    const { space, to } = await inbox();
    for (const from of ["Ada", "Ada <ada>"]) {
      expect((await post(forwarded(to, { from }))).status).toBe(200);
    }
    expect(await visitorsOf(space)).toEqual([]);
  });
});

describe("the address", () => {
  test("takes 20 emails an hour", async () => {
    const chat = await newChat();
    const to = await addressFor(a, chat);
    for (let count = 0; count < 20; count += 1) {
      expect((await post(mime({ to, text: `Message ${count}` }))).status).toBe(200);
    }
    const answer = await post(mime({ to, text: "One more" }));
    expect(answer.status).toBe(429);
    expect(answer.headers.get("retry-after")).not.toBeNull();
    expect(await messagesOf(chat.conversationId)).toHaveLength(20);
    // Another address of the same visitor has its own count.
    expect((await post(mime({ to: await addressFor(a, chat), text: "New email" }))).status).toBe(
      200,
    );
  });

  test("expires 90 days after its last use, and the worker prunes it", async () => {
    const chat = await newChat();
    const used = await addressFor(a, chat);
    const unused = await addressFor(a, chat);
    const ago = (days: number) => new Date(Date.now() - days * DAY_MS);
    const ofVisitor = eq(replyAddress.visitorId, chat.visitorId);
    await owner
      .update(replyAddress)
      .set({ lastUsedAt: ago(89) })
      .where(ofVisitor);
    expect((await post(mime({ to: used, text: "Still here" }))).status).toBe(200);
    await owner
      .update(replyAddress)
      .set({ lastUsedAt: ago(91) })
      .where(and(ofVisitor, sql`${replyAddress.lastUsedAt} < now() - interval '1 day'`));
    const answer = await post(mime({ to: unused, text: "Too late" }));
    expect(answer.status).toBe(404);
    expect((await post(mime({ to: used, text: "Used yesterday" }))).status).toBe(200);
    expect(await pruneReplyAddresses(workerDb, 1000)).toBeGreaterThanOrEqual(1);
    expect(await owner.select().from(replyAddress).where(ofVisitor)).toHaveLength(1);
  });

  test("skips an expired recipient and delivers only to the first current address", async () => {
    const expired = await newChat(a);
    const to = await addressFor(a, expired);
    await owner
      .update(replyAddress)
      .set({ lastUsedAt: new Date(Date.now() - 91 * DAY_MS) })
      .where(eq(replyAddress.conversationId, expired.conversationId));
    const first = await newChat(b);
    const last = await newChat(a);
    const headers = { Cc: await addressFor(b, first), "Delivered-To": await addressFor(a, last) };
    expect((await post(mime({ to, headers, text: "One reply" }))).status).toBe(200);
    expect(await messagesOf(expired.conversationId)).toEqual([]);
    expect(await messagesOf(first.conversationId)).toMatchObject([{ body: "One reply" }]);
    expect(await messagesOf(last.conversationId)).toEqual([]);
  });

  test("names its workspace, and another workspace's ID finds nothing", async () => {
    const chat = await newChat(a);
    const to = await addressFor(a, chat);
    const other = to.replace(a.id.replaceAll("-", ""), b.id.replaceAll("-", ""));
    expect((await post(mime({ to: other, text: "Crossed" }))).status).toBe(404);
    expect(
      (await post(mime({ to: to.replace(DOMAIN, "elsewhere.example.com"), text: "Elsewhere" })))
        .status,
    ).toBe(404);
    // The case of the address does not matter, as some mail systems change it.
    expect((await post(mime({ to: to.toUpperCase(), text: "Loud" }))).status).toBe(200);
    expect(await messagesOf(chat.conversationId)).toHaveLength(1);
  });

  test("goes with its conversation", async () => {
    const chat = await newChat();
    await addressFor(a, chat);
    const addresses = () =>
      owner
        .select({ id: replyAddress.id })
        .from(replyAddress)
        .where(eq(replyAddress.conversationId, chat.conversationId));
    expect(await addresses()).toHaveLength(1);
    await owner.delete(conversation).where(eq(conversation.id, chat.conversationId));
    expect(await addresses()).toEqual([]);
  });
});

describe("the text", () => {
  test.each([
    ["en", "On Mon, Acme wrote:", "> Write your reply above this line"],
    ["fr", "Le lun. 13 nov., Acme a écrit :", "> Écrivez votre réponse au-dessus de cette ligne"],
    ["es", "El lun, 13 nov, Acme escribió:", "> Escribe tu respuesta encima de esta línea"],
    ["de", "Am Mo., 13. Nov. schrieb Acme:", "> Antworten Sie oberhalb dieser Zeile"],
    ["pt", "Em seg., 13 de nov., Acme escreveu:", "> Escreva a sua resposta acima desta linha"],
  ])("is cut at the marker line in %s, with the line that names the quote", (_, said, marker) => {
    expect(replyText(`Merci\n\n${said}\n${marker}\n> Hi,\n> More`)).toBe("Merci");
  });

  test("does not mistake a line cut at the read limit for a quote marker", () => {
    const start = "Hi\nWrite your reply above this line";
    expect(replyText(`${start} is what the email says`, start.length)).toBeNull();
  });

  test("keeps a reply that mentions the marker in a sentence", () => {
    const text = 'What does "Write your reply above this line" mean?\nI wrote below it.\n\nAda';
    expect(replyText(text)).toBe(text);
  });

  test("is cut at Outlook's headers above an unquoted copy", () => {
    const text = [
      "It works now, thanks.",
      "",
      "________________________________",
      "From: Acme <support@acme.example>",
      "Sent: Monday, November 13, 2026 10:00 AM",
      "To: Ada <ada@example.com>",
      "Subject: Acme replied to your message",
      "",
      "Write your reply above this line",
      "",
      "Hi,",
    ].join("\r\n");
    expect(replyText(text)).toBe("It works now, thanks.");
  });

  test("is cut at a Gmail attribution that wraps onto two lines", () => {
    const text = [
      "Thanks!",
      "",
      "On Mon, 13 Nov 2026 at 10:00, Acme Support Team <",
      "support@acme.example> wrote:",
      "",
      "> Write your reply above this line",
      ">",
      "> Hi,",
    ].join("\n");
    expect(replyText(text)).toBe("Thanks!");
  });

  test.each([
    "On Mon, Nov 13, 2026 at 10:00 AM Acme Support <support@acme.example>\nwrote:",
    "Le lun. 13 nov. 2026 à 10:00, Acme Support Team <support@acme.example>\na écrit :",
    "On Mon, 13 Nov 2026 at 10:00, The Customer Support Team at\nAcme Incorporated of Springfield <support@customers.acme.example>\nwrote:",
  ])("is cut at the wrapped attribution %j", (said) => {
    expect(replyText(`Yes\n\n${said}\n\n> Write your reply above this line`)).toBe("Yes");
  });

  test.each([
    "Am Fr., 13. Nov. 2026 um 08:15 Uhr schrieb Acme Support\n<support@acme.example>:",
    "Am 13.11.2026 um 01:00 hat Acme geschrieben:",
    "Acme schrieb am 13.11.2026 10:00:",
    "No dia 13/11/2026, às 12:34, Acme Support\n<support@acme.example> escreveu:",
    "A 13/11/2026, às 12:34, Acme Support Team\n<support@acme.example> escreveu:",
  ])("is cut at the German or Portuguese attribution %j", (said) => {
    expect(replyText(`Sim\n\n${said}\n> Write your reply above this line`)).toBe("Sim");
  });

  test.each([
    ["Em janeiro, por favor.", "Acme escreveu:"],
    ["On Tuesday, please.", "Acme wrote:"],
    ["On invoice 482 I was charged twice.", "Acme wrote:"],
    ["On invoice 2026-482 I was charged twice", "Acme wrote:"],
    ["On invoice 482 I paid $19.99 with pat@example.com", "Acme wrote:"],
    ["On 3 May 2026 at 10:30 I paid with my other address, pat@example.com", "Acme wrote:"],
    ["On 3 May 2026 at 10:30 I was charged twice", "Acme <support@acme.example> wrote:"],
    [
      "On 3 May 2026 at 10:30 I was charged twice for the same order.",
      "Acme Customer Support Team <support@acme.example> wrote:",
    ],
    [
      "On 3 May 2026 at 10:30 I was charged twice for the same order",
      "On 12/21/26 3:21 PM, Acme Customer Support Team\n<support@customers.acme.example> wrote:",
    ],
    [
      "Am 3. Mai 2026 um 10:30 habe ich doppelt bezahlt, zweimal 20 Euro",
      "Am 21.12.26 um 15:21 schrieb Acme Kundenbetreuung\n<support@customers.acme.example>:",
    ],
    [
      "Am 3. Mai 2026 um 10:30 schrieb ich Ihnen wegen der doppelten Abbuchung",
      "Am 21.12.2026 um 15:21 antwortete der Acme Kundendienst\n<support@customers.acme.example>:",
    ],
    [
      "On 3 May 2026 at 10:30 the app displayed “Your card was declined.”",
      "Acme Support <support@acme.example> wrote:",
    ],
    [
      "Die Zahlung vom 3. Mai 2026 um 10:30 steht zweimal auf meiner Abrechnung",
      "Acme Kundenbetreuung schrieb am 21.12.26 um 15:21 Uhr\n<support@customers.acme.example>:",
    ],
    [
      "Le 3 mai 2026 à 10:30, le site affiche « Votre carte a été refusée.\u00a0»",
      "Acme Support <support@acme.example> a écrit :",
    ],
    ["On 3 May 2026 I was charged twice.", "Acme <support@acme.example> wrote:"],
    ["Em 3 de maio de 2026 paguei duas vezes", "Acme escreveu:"],
    ["Am 3. Mai 2026 habe ich doppelt bezahlt.", "Acme schrieb am 13.11.2026:"],
    ["Am 3. Mai 2026 habe ich doppelt bezahlt.", "Der Support schrieb mir:"],
  ])("keeps %j right above the quote's name", (said, name) => {
    expect(replyText(`${said}\n${name}\n> Write your reply above this line`)).toContain(said);
  });

  test("keeps the visitor's own sentence with schrieb in it", () => {
    const said = "Der Support schrieb mir:";
    expect(replyText(`${said}\n\n> Antworten Sie oberhalb dieser Zeile`)).toBe(said);
  });

  test("keeps the visitor's lines right above a quote's name, with no blank line between", () => {
    // HTML mail has no blank line between paragraphs once it becomes text.
    const said = "Yes, please.\nOn Monday, Acme wrote:\n> Write your reply above this line";
    expect(replyText(said)).toBe("Yes, please.");
    const outlook =
      "It works.\nFrom: Acme\nSent: Monday\nSubject: Re\nWrite your reply above this line";
    expect(replyText(outlook)).toBe("It works.");
  });

  test("keeps a paragraph that starts like a quote's name, above a blank line", () => {
    const text = [
      "On Tuesday I'm free.",
      "",
      "Acme Support <support@acme.example> wrote:",
      "> Write your reply above this line",
    ].join("\n");
    expect(replyText(text)).toBe("On Tuesday I'm free.");
  });

  test("keeps the visitor's text right above the quote when nothing names it", () => {
    expect(replyText("Thanks\nAda\n\n> Write your reply above this line\n> Hi,")).toBe(
      "Thanks\nAda",
    );
  });

  test.each(["Order: 1042", "My order:", "Date: tomorrow works"])(
    "keeps %j above the quote, which names no quote",
    (said) => {
      expect(replyText(`${said}\n\n> Write your reply above this line\n> Hi,`)).toBe(said);
    },
  );

  test("is cut at French Outlook headers", () => {
    const text =
      "Merci\n\nDe : Acme\nEnvoyé : lundi\nÀ : Ada\nObjet : Re\n\n> Write your reply above this line";
    expect(replyText(text)).toBe("Merci");
  });

  test.each([
    "Von: Acme\nGesendet: Montag\nAn: Ada\nBetreff: Re",
    "De: Acme\nEnviada em: segunda\nPara: Ada\nAssunto: Re",
    "De: Acme\nEnviado em: segunda\nPara: Ada\nAssunto: Re",
    "De: Acme\nEnviada: segunda\nPara: Ada\nAssunto: Re",
  ])("is cut at German and Portuguese Outlook headers", (headers) => {
    expect(replyText(`Danke\n\n${headers}\n\nWrite your reply above this line`)).toBe("Danke");
  });

  test.each(["-", "_", " ", ">", "From: ", "am 1 schrieb "])(
    "reads a very long line of %j above the headers in no time",
    (repeated) => {
      const line = `${repeated.repeat(300_000)}x`;
      const text = `Hi\n${line}\nFrom: a\nWrite your reply above this line`;
      const started = performance.now();
      expect(replyText(text)).toContain("x");
      expect(performance.now() - started).toBeLessThan(1000);
    },
  );

  test("is cut at a rule of dashes, with or without words in it", () => {
    for (const rule of ["------", "-----Original Message-----"]) {
      const text = `Thanks\n${rule}\nFrom: Acme\n\nWrite your reply above this line`;
      expect(replyText(text)).toBe("Thanks");
    }
  });

  test("keeps everything without a marker, signatures too", () => {
    const text = "Thanks:\n\n> Some quote\n\n-- \nAda Lovelace\nAnalytical Engines Ltd";
    expect(replyText(text)).toBe(text);
  });

  test("is split into messages within the limit, at a paragraph or line break near the end", () => {
    const paragraph = "a".repeat(MESSAGE_MAX - 10);
    expect(textParts(`${paragraph}\n\n${"b".repeat(20)}`)).toEqual([paragraph, "b".repeat(20)]);
    const line = "c".repeat(MESSAGE_MAX - 5);
    expect(textParts(`${line}\n${"d".repeat(20)}`)).toEqual([line, "d".repeat(20)]);
    // With no break near, the cut falls at the limit and never inside an emoji.
    const emoji = `${"e".repeat(MESSAGE_MAX - 1)}😀f`;
    expect(textParts(emoji)).toEqual(["e".repeat(MESSAGE_MAX - 1), "😀f"]);
    expect(textParts("g".repeat(MESSAGE_MAX * 10))).toHaveLength(10);
    expect(textParts("g".repeat(MESSAGE_MAX * 10 + 1))).toBeNull();
  });
});

test.each([
  { via: "email", fromAddress: "ada.work@example.org" } as const,
  { via: "email", fromAddress: null } as const,
  undefined,
])("a stored message says how it came, with fromAddress only by email", async (source) => {
  const chat = await newChat();
  const result = await withWorkspace(db, a.id, (tx) =>
    appendMessage(
      tx,
      a.id,
      { kind: "visitor", visitorId: chat.visitorId, conversationId: chat.conversationId },
      { clientId: randomUUID(), body: "Hi", source },
    ),
  );
  expect(result.message).toMatchObject(source ?? { via: null });
  expect("fromAddress" in result.message).toBe(source !== undefined);
});
