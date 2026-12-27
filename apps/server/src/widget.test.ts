import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { SignJWT } from "jose";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { type App, createApp } from "./app.ts";
import { createChatLink } from "./chat-link.ts";
import * as schema from "./db/schema.ts";
import {
  chatLink,
  conversation,
  operator,
  replyAddress,
  visitor,
  workspaceMember,
} from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { withWorkspace } from "./db/tenant.ts";
import { newBrowserToken, normalizeOrigin, sha256Hex, verifyHostToken } from "./identity.ts";
import { createReplyAddress } from "./inbound-email.ts";
import { editMessage } from "./message-changes.ts";
import { appendMessage, setConversationStatus } from "./messages.ts";
import { tokenKind, widgetToken } from "./widget.ts";
import { createWorkspace, type NewWorkspace, widgetWorkspace } from "./workspaces.ts";

const ORIGIN = "https://app.example.com";
const OTHER_ORIGIN = "https://other.example.com";

let database: TestDatabase;
let db: Database;
let app: App;
let a: NewWorkspace;
let b: NewWorkspace;

interface TokenOptions {
  secret?: string;
  audience?: string;
  subject?: string | null;
  expires?: string | number | null;
  issued?: number | null;
  payload?: Record<string, unknown>;
}

function hostToken(options: TokenOptions = {}): Promise<string> {
  let builder = new SignJWT(options.payload ?? {})
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(options.audience ?? a.publicKey);
  if (options.issued !== null) builder = builder.setIssuedAt(options.issued);
  if (options.subject !== null) builder = builder.setSubject(options.subject ?? "user-1");
  if (options.expires !== null) builder = builder.setExpirationTime(options.expires ?? "1h");
  return builder.sign(new TextEncoder().encode(options.secret ?? a.signingSecret));
}

function me(token: string, key = a.publicKey, origin = ORIGIN) {
  return app.request(`/v1/widget/${key}/me`, {
    headers: { origin, authorization: `Bearer ${token}` },
  });
}

function newVisitor(key = a.publicKey, origin = ORIGIN) {
  return app.request(`/v1/widget/${key}/visitors`, { method: "POST", headers: { origin } });
}

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app").db;
  const ok = async () => {};
  app = createApp({
    db,
    logger: pino({ level: "silent" }),
    checks: { postgres: ok, valkey: ok },
  });
  a = await createWorkspace(db, "A", [ORIGIN]);
  b = await createWorkspace(db, "B", [OTHER_ORIGIN]);
});

afterAll(async () => {
  await database.drop();
});

describe("token kinds", () => {
  // The worker makes chat links, so this uses the owner's role.
  async function chatLinkToken() {
    return withWorkspace(database.connect("migrator").db, a.id, async (tx) => {
      const [row] = await tx
        .insert(visitor)
        .values({ workspaceId: a.id, userId: `kinds-${Date.now()}` })
        .returning({ id: visitor.id });
      if (row === undefined) throw new Error("No visitor");
      const [chat] = await tx
        .insert(conversation)
        .values({ workspaceId: a.id, visitorId: row.id })
        .returning({ id: conversation.id });
      if (chat === undefined) throw new Error("No conversation");
      return createChatLink(tx, a.id, row.id, chat.id, Date.now());
    });
  }

  test.each<[string, () => Promise<string> | string]>([
    ["browser", newBrowserToken],
    ["link", chatLinkToken],
    ["host", () => hostToken()],
  ])("a %s token is named by the one function, read from the bearer header", async (kind, make) => {
    const token = await make();
    expect(tokenKind(token)).toBe(kind);
    expect(widgetToken(`Bearer ${token}`)).toEqual({ value: token, kind });
  });

  test("no token, or another scheme, has no kind", () => {
    expect(tokenKind("")).toBeNull();
    expect(widgetToken(undefined)).toEqual({ value: "", kind: null });
    expect(widgetToken(`Basic ${newBrowserToken()}`)).toEqual({ value: "", kind: null });
  });
});

describe("host tokens", () => {
  test("a valid token identifies a signed-in visitor", async () => {
    const response = await me(await hostToken());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ signedIn: true });
  });

  test("the same user gets the same visitor on every request", async () => {
    const first = (await (await me(await hostToken({ subject: "same" }))).json()) as {
      visitorId: string;
    };
    const second = (await (await me(await hostToken({ subject: "same" }))).json()) as {
      visitorId: string;
    };
    expect(second.visitorId).toBe(first.visitorId);
  });

  test("two first requests together create one visitor", async () => {
    const token = await hostToken({ subject: "racing" });
    const responses = await Promise.all(Array.from({ length: 8 }, () => me(token)));
    const ids = await Promise.all(
      responses.map(async (r) => ((await r.json()) as { visitorId: string }).visitorId),
    );
    expect(new Set(ids).size).toBe(1);
  });

  test("the email and attributes in a token reach the visitor row", async () => {
    const token = await hostToken({
      subject: "context",
      payload: { email: "pat@example.com", attributes: { plan: "pro" } },
    });
    const { visitorId } = (await (await me(token)).json()) as { visitorId: string };
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, visitorId)),
    );
    expect(row?.email).toBe("pat@example.com");
    expect(row?.attributes).toEqual({ plan: "pro" });
  });

  test("a refused send keeps the contact as it was before its token", async () => {
    const issued = Math.floor(Date.now() / 1000);
    const before = await hostToken({
      subject: "refused",
      issued: issued - 60,
      payload: { email: "old@example.com", attributes: { plan: "free" } },
    });
    const { visitorId } = (await (await me(before)).json()) as { visitorId: string };
    const after = await hostToken({
      subject: "refused",
      issued,
      payload: { email: "new@example.com", attributes: { plan: "pro" } },
    });
    const sent = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${after}`,
        "content-type": "application/json",
      },
      // A quote of a message that does not exist refuses the send inside its transaction.
      body: JSON.stringify({
        clientId: "refused-send",
        body: "Quoting nothing",
        replyToMessageId: crypto.randomUUID(),
      }),
    });
    expect(sent.status).toBe(400);
    expect(((await sent.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_reply_to",
    );
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, visitorId)),
    );
    expect(row?.email).toBe("old@example.com");
    expect(row?.attributes).toEqual({ plan: "free" });
  });

  test.each<[string, TokenOptions]>([
    ["an expired token", { expires: "-1m" }],
    ["a token with no expiry", { expires: null }],
    ["a token that lives past the 24-hour limit", { expires: "25h" }],
    ["a token with no subject", { subject: null }],
    ["a token for another audience", { audience: "wk_other" }],
    ["a token signed with the wrong secret", { secret: "a-different-secret-of-enough-length" }],
    ["a token with oversized attributes", { payload: { attributes: { big: "x".repeat(3000) } } }],
    ["a token with no issue time", { issued: null }],
  ])("%s fails", async (_name, options) => {
    expect((await me(await hostToken(options))).status).toBe(401);
  });

  test("an oversized token stays invalid as it ages", async () => {
    const issued = Math.floor(Date.now() / 1000);
    const token = await hostToken({ issued, expires: issued + 25 * 60 * 60 });
    const later = new Date((issued + 2 * 60 * 60) * 1000);
    expect(await verifyHostToken(token, a.signingSecret, a.publicKey, later)).toBeNull();
  });

  test("a future-dated token fails", async () => {
    const issued = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    const token = await hostToken({ issued, expires: issued + 60 * 60 });
    expect((await me(token)).status).toBe(401);
  });

  test.each([["josé@münchen.de"], [""], [null], ["x".repeat(400)]])(
    "the email %j does not lock the user out",
    async (email) => {
      const token = await hostToken({
        subject: `email-${String(email).slice(0, 32)}`,
        payload: { email },
      });
      expect((await me(token)).status).toBe(200);
    },
  );

  test.each([
    ["a@example.com, b@example.com"],
    ["a@example.com;b@example.com"],
    ["Pat <a@example.com>"],
  ])("the email %j is dropped, so a reply goes to one address at most", async (email) => {
    const token = await hostToken({ subject: `list-${email}`, payload: { email } });
    const response = await me(token);
    expect(response.status).toBe(200);
    const { visitorId } = (await response.json()) as { visitorId: string };
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, visitorId)),
    );
    expect(row?.email).toBeNull();
  });

  test("a repeated token causes no write", async () => {
    const issued = Math.floor(Date.now() / 1000);
    const token = await hostToken({
      subject: "unchanged",
      issued,
      payload: { attributes: { plan: "pro" } },
    });
    await me(token);
    const version = async () => {
      const { rows } = await database
        .connect("migrator")
        .db.execute<{ xmin: string }>(sql`select xmin from visitor where user_id = 'unchanged'`);
      return rows[0]?.xmin;
    };
    const before = await version();
    await me(token);
    expect(await version()).toBe(before);
  });

  test("a token with the none algorithm fails", async () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${encode({ alg: "none" })}.${encode({
      sub: "attacker",
      aud: a.publicKey,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    })}.`;
    expect((await me(token)).status).toBe(401);
  });

  test("workspace B's secret cannot sign for workspace A", async () => {
    const token = await hostToken({ secret: b.signingSecret, audience: a.publicKey });
    expect((await me(token)).status).toBe(401);
  });

  test("a valid token for A does not work at B's key", async () => {
    expect((await me(await hostToken(), b.publicKey, OTHER_ORIGIN)).status).toBe(401);
  });
});

describe("browser tokens", () => {
  test("a token unused for a year stops working, and each use renews it", async () => {
    const owner = database.connect("migrator").db;
    const created = (await (await newVisitor()).json()) as { visitorId: string; token: string };
    const usedAt = async () => {
      const [row] = await owner
        .select({ at: visitor.tokenUsedAt })
        .from(visitor)
        .where(eq(visitor.id, created.visitorId));
      return row?.at.getTime() ?? 0;
    };
    const setUsed = (ago: string) =>
      owner.execute(
        sql`update visitor set token_used_at = now() - ${ago}::interval where id = ${created.visitorId}`,
      );

    // Used two days ago: it works, and the use moves its expiry forward.
    await setUsed("2 days");
    const before = await usedAt();
    expect((await me(created.token)).status).toBe(200);
    expect(await usedAt()).toBeGreaterThan(before);

    // A use within the day writes nothing.
    const renewed = await usedAt();
    expect((await me(created.token)).status).toBe(200);
    expect(await usedAt()).toBe(renewed);

    // Unused for a year and a day: refused, and a refusal renews nothing.
    await setUsed("366 days");
    const expired = await usedAt();
    expect((await me(created.token)).status).toBe(401);
    expect(await usedAt()).toBe(expired);
  });

  test("a new visitor's token identifies it as signed out", async () => {
    const created = (await (await newVisitor()).json()) as { visitorId: string; token: string };
    const response = await me(created.token);
    expect(await response.json()).toEqual({
      visitorId: created.visitorId,
      signedIn: false,
      openConversation: false,
      chatted: false,
      hasEmail: false,
      lastReadSeq: "0",
      unread: 0,
      readCursor: expect.stringMatching(/^\d+\.0$/),
    });
  });

  test("says when the visitor gave an email, so the widget does not ask again", async () => {
    const { token } = (await (await newVisitor()).json()) as { token: string };
    expect(((await (await me(token)).json()) as { hasEmail: boolean }).hasEmail).toBe(false);
    const saved = await app.request(`/v1/widget/${a.publicKey}/me`, {
      method: "PATCH",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "ana@example.com" }),
    });
    expect(saved.status).toBe(200);
    expect(await (await me(token)).json()).toMatchObject({
      hasEmail: true,
      chatted: false,
      openConversation: false,
      lastReadSeq: "0",
      unread: 0,
    });
  });

  test("the database stores only a hash of the token", async () => {
    const created = (await (await newVisitor()).json()) as { visitorId: string; token: string };
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, created.visitorId)),
    );
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.values(row ?? {}).map(String)).not.toContain(created.token);
  });

  test("an unknown token fails", async () => {
    expect((await me("dbt_unknown")).status).toBe(401);
  });

  test("a token from workspace A does not work at workspace B", async () => {
    const created = (await (await newVisitor()).json()) as { token: string };
    expect((await me(created.token, b.publicKey, OTHER_ORIGIN)).status).toBe(401);
  });

  test("a signed-out visitor never merges into a signed-in user", async () => {
    const created = (await (await newVisitor()).json()) as { visitorId: string };
    const signedIn = (await (await me(await hostToken({ subject: "merge" }))).json()) as {
      visitorId: string;
    };
    expect(signedIn.visitorId).not.toBe(created.visitorId);
  });

  test("a request with no token fails", async () => {
    const response = await app.request(`/v1/widget/${a.publicKey}/me`, {
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(401);
  });

  const send = (token: string, body: string) =>
    app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: crypto.randomUUID(), body }),
    });

  test("a send reads its token in the message's own transaction", async () => {
    const { token } = (await (await newVisitor()).json()) as { token: string };
    await widgetWorkspace(db, a.publicKey);
    let checkouts = 0;
    const count = () => {
      checkouts += 1;
    };
    db.$client.on("acquire", count);
    try {
      expect((await send(token, "one transaction")).status).toBe(201);
    } finally {
      db.$client.off("acquire", count);
    }
    // Only the send: the key's lookup at the door is cached.
    expect(checkouts).toBe(1);
  });

  test("a forged host token is refused before the send opens a transaction", async () => {
    await widgetWorkspace(db, a.publicKey);
    let checkouts = 0;
    const count = () => {
      checkouts += 1;
    };
    db.$client.on("acquire", count);
    try {
      expect((await send("not.a.signed-token", "forged")).status).toBe(401);
    } finally {
      db.$client.off("acquire", count);
    }
    expect(checkouts).toBe(0);
  });

  test("a send with an expired or unknown token is refused, and writes nothing", async () => {
    const owner = database.connect("migrator").db;
    const created = (await (await newVisitor()).json()) as { visitorId: string; token: string };
    await owner.execute(
      sql`update visitor set token_used_at = now() - interval '366 days' where id = ${created.visitorId}`,
    );
    expect((await send(created.token, "expired")).status).toBe(401);
    expect((await send("dbt_unknown", "unknown")).status).toBe(401);
    const rows = await owner
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.visitorId, created.visitorId));
    expect(rows).toEqual([]);
  });
});

describe("signing in where the visitor chatted", () => {
  function merge(token: string, browserToken: string, key = a.publicKey, origin = ORIGIN) {
    return app.request(`/v1/widget/${key}/me/merge`, {
      method: "POST",
      headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ browserToken }),
    });
  }

  async function chattedVisitor(key = a.publicKey, origin = ORIGIN) {
    const created = (await (await newVisitor(key, origin)).json()) as {
      visitorId: string;
      token: string;
    };
    const sent = await app.request(`/v1/widget/${key}/messages`, {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${created.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "before-sign-in", body: "hello" }),
    });
    expect(sent.status).toBe(201);
    return created;
  }

  const owner = () => database.connect("migrator").db;
  const conversationsOf = (visitorId: string) =>
    owner()
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.visitorId, visitorId));
  const OPERATOR = "6c0f43e5-5d5e-4f0c-9a3c-1d6f8f0e7a21";
  beforeAll(async () => {
    await owner()
      .insert(operator)
      .values({ id: OPERATOR, name: "Anna", email: "anna@example.com" });
    await owner()
      .insert(workspaceMember)
      .values({ workspaceId: a.id, operatorId: OPERATOR, role: "owner" });
  });
  /** A team reply in the conversation, answering its seq. */
  const teamReply = (conversationId: string) =>
    withWorkspace(owner(), a.id, async (tx) => {
      const { message } = await appendMessage(
        tx,
        a.id,
        { kind: "operator", operatorId: OPERATOR, conversationId },
        { clientId: `reply-${conversationId}`, body: "Here is how" },
      );
      return message.seq;
    });
  const readPosition = async (visitorId: string) =>
    (
      await owner()
        .select({ seq: visitor.lastReadSeq })
        .from(visitor)
        .where(eq(visitor.id, visitorId))
    )[0]?.seq;
  const visitorExists = async (visitorId: string) =>
    (await owner().select({ id: visitor.id }).from(visitor).where(eq(visitor.id, visitorId)))
      .length === 1;

  test("the browser's anonymous chats move to the signed-in visitor, which keeps its own email", async () => {
    const anonymous = await chattedVisitor();
    const [chat] = await conversationsOf(anonymous.visitorId);
    await owner()
      .update(visitor)
      .set({ note: "Asked about invoices", email: "typed@example.com" })
      .where(eq(visitor.id, anonymous.visitorId));
    const token = await hostToken({ subject: "merging", payload: { email: "real@example.com" } });

    const response = await merge(token, anonymous.token);
    expect(response.status).toBe(200);
    const merged = (await response.json()) as { visitorId: string; chatted: boolean };
    expect(merged.chatted).toBe(true);

    expect(await visitorExists(anonymous.visitorId)).toBe(false);
    expect(await conversationsOf(merged.visitorId)).toEqual([{ id: chat?.id }]);
    const authors = await owner().execute<{ author: string }>(
      sql`select author_visitor_id as author from message where conversation_id = ${chat?.id}`,
    );
    expect(authors.rows).toEqual([{ author: merged.visitorId }]);
    const [row] = await owner()
      .select({ email: visitor.email, note: visitor.note })
      .from(visitor)
      .where(eq(visitor.id, merged.visitorId));
    expect(row).toEqual({ email: "real@example.com", note: "Asked about invoices" });
    // The old token is gone with its visitor, and a second merge changes nothing.
    expect((await me(anonymous.token)).status).toBe(401);
    expect((await merge(token, anonymous.token)).status).toBe(200);
  });

  test("a merge keeps a reply address only when both visitors have the same email", async () => {
    for (const [typed, kept] of [
      ["Same@example.com", true],
      ["other@example.com", false],
    ] as const) {
      const anonymous = await chattedVisitor();
      const [chat] = await conversationsOf(anonymous.visitorId);
      if (chat === undefined) throw new Error("No conversation");
      await owner()
        .update(visitor)
        .set({ email: typed })
        .where(eq(visitor.id, anonymous.visitorId));
      await withWorkspace(owner(), a.id, (tx) =>
        createReplyAddress(tx, a.id, anonymous.visitorId, chat.id, "in.example.com"),
      );
      const token = await hostToken({
        subject: `reply-${kept}`,
        payload: { email: "same@example.com" },
      });
      expect((await merge(token, anonymous.token)).status).toBe(200);
      const addresses = await owner()
        .select({ id: replyAddress.id })
        .from(replyAddress)
        .where(eq(replyAddress.conversationId, chat.id));
      expect(addresses).toHaveLength(kept ? 1 : 0);
    }
  });

  test("a new email ends the chat links and reply addresses the old one got", async () => {
    const writer = await chattedVisitor();
    const [chat] = await conversationsOf(writer.visitorId);
    if (chat === undefined) throw new Error("No conversation");
    const save = async (email: string) =>
      (
        await app.request(`/v1/widget/${a.publicKey}/me`, {
          method: "PATCH",
          headers: {
            origin: ORIGIN,
            authorization: `Bearer ${writer.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ email }),
        })
      ).status;
    const emailed = async () => {
      const links = await owner()
        .select({ id: chatLink.id })
        .from(chatLink)
        .where(eq(chatLink.visitorId, writer.visitorId));
      const addresses = await owner()
        .select({ id: replyAddress.id })
        .from(replyAddress)
        .where(eq(replyAddress.visitorId, writer.visitorId));
      return links.length + addresses.length;
    };
    expect(await save("first@example.com")).toBe(200);
    await withWorkspace(owner(), a.id, async (tx) => {
      await createChatLink(tx, a.id, writer.visitorId, chat.id);
      await createReplyAddress(tx, a.id, writer.visitorId, chat.id, "in.example.com");
    });
    expect(await save("First@Example.com")).toBe(200);
    expect(await emailed()).toBe(2);
    expect(await save("second@example.com")).toBe(200);
    expect(await emailed()).toBe(0);
  });

  test("a merge keeps an unread reply unread, takes a clashing client ID and drops the browser's chat links", async () => {
    const anonymous = await chattedVisitor();
    const [chat] = await conversationsOf(anonymous.visitorId);
    if (chat === undefined) throw new Error("No conversation");
    // The worker makes chat links, so this uses the owner's role.
    const link = await withWorkspace(owner(), a.id, (tx) =>
      createChatLink(tx, a.id, anonymous.visitorId, chat.id, Date.now()),
    );
    const token = await hostToken({ subject: "clashing" });
    const unreadReply = await teamReply(chat.id);
    // The signed-in visitor used the same client ID, and read further.
    const sent = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "before-sign-in", body: "signed in" }),
    });
    expect(sent.status).toBe(201);
    const { visitorId } = (await (await me(token)).json()) as { visitorId: string };
    await owner().update(visitor).set({ lastReadSeq: 1000n }).where(eq(visitor.id, visitorId));

    const response = await merge(token, anonymous.token);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { unread: number }).unread).toBe(1);

    const moved = await owner().execute<{ id: string; clientId: string }>(
      sql`select id, client_id as "clientId" from message
        where conversation_id = ${chat.id} and author_visitor_id = ${visitorId}`,
    );
    expect(moved.rows).toEqual([
      { id: moved.rows[0]?.id, clientId: `merged:${moved.rows[0]?.id}` },
    ]);
    expect(await readPosition(visitorId)).toBe(unreadReply - 1n);
    // The link reached an email nobody checked, so it opens nothing of the signed-in visitor.
    const links = await owner().execute(
      sql`select 1 from chat_link where token_hash = ${sha256Hex(link)}`,
    );
    expect(links.rows).toEqual([]);
  });

  test("a reply read before sign-in stays read", async () => {
    const anonymous = await chattedVisitor();
    const [chat] = await conversationsOf(anonymous.visitorId);
    if (chat === undefined) throw new Error("No conversation");
    const read = await teamReply(chat.id);
    await owner()
      .update(visitor)
      .set({ lastReadSeq: read })
      .where(eq(visitor.id, anonymous.visitorId));
    const token = await hostToken({ subject: "first-sign-in" });

    const response = await merge(token, anonymous.token);
    const merged = (await response.json()) as { visitorId: string; unread: number };
    expect(merged.unread).toBe(0);
    expect(await readPosition(merged.visitorId)).toBe(read);
  });

  test("a later read reply stays read when an earlier unread history merges", async () => {
    const anonymous = await chattedVisitor();
    const [anonymousChat] = await conversationsOf(anonymous.visitorId);
    if (anonymousChat === undefined) throw new Error("No anonymous conversation");
    await teamReply(anonymousChat.id);
    const token = await hostToken({ subject: "read-before-merge" });
    const { visitorId } = (await (await me(token)).json()) as { visitorId: string };
    const [signedInChat] = await owner()
      .insert(conversation)
      .values({
        workspaceId: a.id,
        visitorId,
      })
      .returning({ id: conversation.id });
    if (signedInChat === undefined) throw new Error("No signed-in conversation");
    const read = await teamReply(signedInChat.id);
    await owner().update(visitor).set({ lastReadSeq: read }).where(eq(visitor.id, visitorId));

    const response = await merge(token, anonymous.token);
    expect(await response.json()).toMatchObject({ unread: 1 });
    const edited = await withWorkspace(db, a.id, async (tx) => {
      const found = await tx.execute<{ id: string }>(
        sql`select id from message where workspace_id = ${a.id} and seq = ${read}`,
      );
      const reply = found.rows[0];
      if (reply === undefined) throw new Error("No reply");
      return editMessage(tx, a.id, signedInChat.id, reply.id, OPERATOR, { body: "Changed" });
    });
    expect(edited.kind).toBe("seen");
  });

  test("only a host token merges: a browser token never takes another browser's visitor", async () => {
    const first = await chattedVisitor();
    const second = await chattedVisitor();
    const response = await merge(second.token, first.token);
    expect(response.status).toBe(200);
    expect(await visitorExists(first.visitorId)).toBe(true);
    expect(await conversationsOf(first.visitorId)).toHaveLength(1);
  });

  test("a signed-in visitor is never merged into another", async () => {
    const other = (await (await me(await hostToken({ subject: "kept" }))).json()) as {
      visitorId: string;
    };
    const token = await hostToken({ subject: "taker" });
    // A signed-in visitor holds no browser token, so nothing names it.
    expect((await merge(token, newBrowserToken())).status).toBe(200);
    expect(await visitorExists(other.visitorId)).toBe(true);
  });

  test("a browser token of another workspace is ignored", async () => {
    const elsewhere = await chattedVisitor(b.publicKey, OTHER_ORIGIN);
    const response = await merge(await hostToken({ subject: "cross" }), elsewhere.token);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { chatted: boolean }).chatted).toBe(false);
    expect(await visitorExists(elsewhere.visitorId)).toBe(true);
    expect(await conversationsOf(elsewhere.visitorId)).toHaveLength(1);
  });
});

describe("origins", () => {
  test("an allowed origin gets the CORS header for itself", async () => {
    const response = await newVisitor();
    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  test.each([
    ["another site", OTHER_ORIGIN],
    ["a longer host that starts the same", `${ORIGIN}.evil.test`],
    ["a different scheme", "http://app.example.com"],
    ["a different port", `${ORIGIN}:8443`],
    ["an opaque origin", "null"],
  ])("%s is refused and gets no CORS header", async (_name, origin) => {
    const response = await newVisitor(a.publicKey, origin);
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("a request with no Origin header is refused", async () => {
    const response = await app.request(`/v1/widget/${a.publicKey}/visitors`, { method: "POST" });
    expect(response.status).toBe(403);
  });

  test("an unknown key gets the same answer as a refused site", async () => {
    const unknown = await newVisitor(`wk_${"0".repeat(32)}`);
    const refused = await newVisitor(a.publicKey, OTHER_ORIGIN);
    expect(unknown.status).toBe(refused.status);
    expect(await unknown.text()).toBe(await refused.text());
  });

  test.each(["%00", "wk_%00", "wk_short"])(
    "a malformed key %s gets the same refusal, not a server error",
    async (key) => {
      const response = await app.request(`/v1/widget/${key}/visitors`, {
        method: "POST",
        headers: { origin: ORIGIN },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    },
  );

  test("a workspace with no allowed origins allows no site", async () => {
    const empty = await createWorkspace(db, "Empty", []);
    expect((await newVisitor(empty.publicKey)).status).toBe(403);
  });

  test("a preflight from an allowed origin passes, and one from another site fails", async () => {
    const preflight = (origin: string) =>
      app.request(`/v1/widget/${a.publicKey}/me`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "GET" },
      });
    const allowed = await preflight(ORIGIN);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-headers")).toContain("authorization");
    expect((await preflight(OTHER_ORIGIN)).status).toBe(403);
  });

  test("a browser keeps no answer, except what the server says it may", async () => {
    expect((await me(await hostToken())).headers.get("cache-control")).toBe("no-store");
    const appearance = await app.request(`/v1/widget/${a.publicKey}/appearance`, {
      headers: { origin: ORIGIN },
    });
    expect(appearance.headers.get("cache-control")).toMatch(/^public, max-age=/);
  });

  test("no widget response holds the signing secret", async () => {
    const responses = [await newVisitor(), await me(await hostToken())];
    for (const response of responses) {
      expect(await response.text()).not.toContain(a.signingSecret);
    }
  });

  test("normalizeOrigin accepts only a plain origin", () => {
    expect(normalizeOrigin("https://App.Example.com")).toBe(ORIGIN);
    expect(normalizeOrigin("https://app.example.com/path")).toBeNull();
    expect(normalizeOrigin("https://user@app.example.com")).toBeNull();
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("not a url")).toBeNull();
  });
});

describe("saving an email", () => {
  const save = (token: string, email: string, key = a.publicKey) =>
    app.request(`/v1/widget/${key}/me`, {
      method: "PATCH",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email }),
    });

  test("a signed-out visitor can save an email", async () => {
    const created = (await (await newVisitor()).json()) as { visitorId: string; token: string };
    expect((await save(created.token, "pat@example.com")).status).toBe(200);
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, created.visitorId)),
    );
    expect(row?.email).toBe("pat@example.com");
  });

  test("a signed-in visitor cannot replace the email the host signed", async () => {
    const token = await hostToken({ subject: "owned", payload: { email: "owner@example.com" } });
    const { visitorId } = (await (await me(token)).json()) as { visitorId: string };
    expect((await save(token, "attacker@example.com")).status).toBe(403);
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.id, visitorId)),
    );
    expect(row?.email).toBe("owner@example.com");
  });

  test("an invalid email or a missing token is refused", async () => {
    const created = (await (await newVisitor()).json()) as { token: string };
    expect((await save(created.token, "not-an-email")).status).toBe(400);
    expect((await save("dbt_wrong", "pat@example.com")).status).toBe(401);
  });

  test("a preflight allows PATCH", async () => {
    const response = await app.request(`/v1/widget/${a.publicKey}/me`, {
      method: "OPTIONS",
      headers: { origin: ORIGIN, "access-control-request-method": "PATCH" },
    });
    expect(response.headers.get("access-control-allow-methods")).toContain("PATCH");
  });
});

describe("open conversations", () => {
  test("me prefers an open chat to a newer closed chat in three reads after identification", async () => {
    const { visitorId, token } = (await (await newVisitor()).json()) as {
      visitorId: string;
      token: string;
    };
    const chat = { workspaceId: a.id, visitorId };
    const yesterday = sql`now() - interval '1 day'`;
    await withWorkspace(db, a.id, (tx) =>
      tx.insert(conversation).values([
        { ...chat, status: "closed" },
        { ...chat, status: "open", createdAt: yesterday, updatedAt: yesterday },
      ]),
    );
    const queries: string[] = [];
    const ok = async () => {};
    const traced = createApp({
      db: drizzle(db.$client, { schema, logger: { logQuery: (query) => queries.push(query) } }),
      logger: pino({ level: "silent" }),
      checks: { postgres: ok, valkey: ok },
    });
    const response = await traced.request(`/v1/widget/${a.publicKey}/me`, {
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(await response.json()).toMatchObject({ openConversation: true, chatted: true });
    const context = queries.findLastIndex((query) => query.includes("set_config"));
    const reads = queries.slice(context + 1).filter((query) => query.startsWith("select"));
    expect(reads).toHaveLength(3);
    expect(reads.at(-1)).toContain("feed_generation");
  });

  test("me reports an open conversation, and not a closed one", async () => {
    const { token } = (await (await newVisitor()).json()) as { token: string };
    const read = async () =>
      ((await (await me(token)).json()) as { openConversation: boolean }).openConversation;
    expect(await read()).toBe(false);
    await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "open", body: "hello" }),
    });
    expect(await read()).toBe(true);
    await withWorkspace(db, a.id, (tx) => tx.update(conversation).set({ status: "closed" }));
    expect(await read()).toBe(false);
  });

  test("a send says when it started a conversation, and so does its retry", async () => {
    const { token } = (await (await newVisitor()).json()) as { token: string };
    const send = async (clientId: string) =>
      (
        (await (
          await app.request(`/v1/widget/${a.publicKey}/messages`, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ clientId, body: "hello" }),
          })
        ).json()) as { conversationStarted: boolean }
      ).conversationStarted;
    expect(await send("s1")).toBe(true);
    // A retry after a lost answer still says so, or the page would miss the start.
    expect(await send("s1")).toBe(true);
    expect(await send("s2")).toBe(false);
    // A close from the inbox, then a send: the server reopens it, so nothing starts.
    await withWorkspace(db, a.id, (tx) => tx.update(conversation).set({ status: "closed" }));
    expect(await send("s3")).toBe(false);
  });
});

describe("a rating", () => {
  /** A visitor whose chat was closed, with the line that says so. */
  async function closedChat() {
    const { token, visitorId } = (await (await newVisitor()).json()) as {
      token: string;
      visitorId: string;
    };
    const closed = await withWorkspace(db, a.id, async (tx) => {
      const visitorAuthor = { kind: "visitor" as const, visitorId };
      const { message: sent } = await appendMessage(tx, a.id, visitorAuthor, {
        clientId: crypto.randomUUID(),
        body: "hello",
      });
      await setConversationStatus(tx, a.id, sent.conversationId, "closed", visitorAuthor);
      return sent;
    });
    const lines = async () =>
      (
        (await (
          await app.request(`/v1/widget/${a.publicKey}/messages`, {
            headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
          })
        ).json()) as { messages: { id: string; kind: string; rating: string | null }[] }
      ).messages;
    const line = (await lines()).find((one) => one.kind === "closed");
    return { token, sentId: closed.id, lineId: line?.id ?? "", lines };
  }

  const rate = (token: string, messageId: string, rating: string) =>
    app.request(`/v1/widget/${a.publicKey}/ratings`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ messageId, rating }),
    });

  test("stays on the line of the close, and a later one replaces it", async () => {
    const chat = await closedChat();
    const shown = async () => (await chat.lines()).map((one) => one.rating);
    expect(await shown()).toEqual([null, null]);
    expect((await rate(chat.token, chat.lineId, "bad")).status).toBe(200);
    expect(await shown()).toEqual([null, "bad"]);
    expect((await rate(chat.token, chat.lineId, "good")).status).toBe(200);
    expect(await shown()).toEqual([null, "good"]);
  });

  test("is refused on a message, on another visitor's close and for another word", async () => {
    const chat = await closedChat();
    const other = await closedChat();
    expect((await rate(chat.token, chat.sentId, "good")).status).toBe(404);
    expect((await rate(chat.token, other.lineId, "bad")).status).toBe(404);
    expect((await rate(chat.token, chat.lineId, "great")).status).toBe(400);
    expect((await other.lines()).map((one) => one.rating)).toEqual([null, null]);
  });
});

describe("what the page sends with setContext", () => {
  const post = (token: string, path: string, body: unknown) =>
    app.request(`/v1/widget/${a.publicKey}/${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const contextOf = async (visitorId: string) =>
    (
      await withWorkspace(db, a.id, (tx) =>
        tx.select().from(visitor).where(eq(visitor.id, visitorId)),
      )
    )[0]?.pageContext;

  test("is kept only for a visitor who chatted, and each report replaces the last", async () => {
    const { visitorId, token } = (await (await newVisitor()).json()) as {
      visitorId: string;
      token: string;
    };
    expect((await post(token, "context", { context: { plan: "pro" } })).status).toBe(200);
    expect(await contextOf(visitorId)).toBeNull();
    await post(token, "messages", { clientId: "context-1", body: "hello" });
    await post(token, "context", {
      context: { plan: "pro", seats: 3, trial: false, coupon: null },
    });
    expect(await contextOf(visitorId)).toEqual({
      plan: "pro",
      seats: 3,
      trial: false,
      coupon: null,
    });
    await post(token, "context", { context: { cart: 42.5 } });
    expect(await contextOf(visitorId)).toEqual({ cart: 42.5 });
    await post(token, "context", { context: {} });
    expect(await contextOf(visitorId)).toBeNull();
  });

  test("the widget's language is kept with it, or alone, and a report with neither is refused", async () => {
    const { visitorId, token } = (await (await newVisitor()).json()) as {
      visitorId: string;
      token: string;
    };
    const visitorRow = async () =>
      (
        await withWorkspace(db, a.id, (tx) =>
          tx.select().from(visitor).where(eq(visitor.id, visitorId)),
        )
      )[0];
    await post(token, "messages", { clientId: "locale-1", body: "hola" });
    expect((await post(token, "context", { locale: "es", context: { plan: "pro" } })).status).toBe(
      200,
    );
    expect(await visitorRow()).toMatchObject({ locale: "es", pageContext: { plan: "pro" } });
    // The language alone leaves what the page sent as it was.
    expect((await post(token, "context", { locale: "fr" })).status).toBe(200);
    expect(await visitorRow()).toMatchObject({ locale: "fr", pageContext: { plan: "pro" } });
    expect((await post(token, "context", { locale: "it" })).status).toBe(400);
    expect((await post(token, "context", {})).status).toBe(400);
    expect((await visitorRow())?.locale).toBe("fr");
  });

  test("refuses more than 20 keys, a long key or string, and anything but a flat value", async () => {
    const { token } = (await (await newVisitor()).json()) as { token: string };
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`k${index}`, index]));
    for (const context of [
      many,
      { ["k".repeat(41)]: 1 },
      { "": 1 },
      { note: "x".repeat(201) },
      { nested: { deep: true } },
      { list: [1, 2] },
      "plan=pro",
    ]) {
      expect((await post(token, "context", { context })).status).toBe(400);
    }
    const twenty = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`k${index}`, index]),
    );
    expect((await post(token, "context", { context: twenty })).status).toBe(200);
    expect(
      (await post(token, "context", { context: { ["k".repeat(40)]: "x".repeat(200) } })).status,
    ).toBe(200);
  });

  test("needs the visitor's token", async () => {
    expect((await post("dbt_wrong", "context", { context: { plan: "pro" } })).status).toBe(401);
  });
});

describe("the widget files", () => {
  test("only the listed files are served, and a path cannot leave the directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dinghy-files-"));
    await writeFile(join(directory, "loader.js"), "// loader");
    await writeFile(join(directory, "fr.json"), '{"send":"Envoyer"}');
    await writeFile(join(directory, "en.json"), "{}");
    await writeFile(join(directory, "secret.txt"), "secret");
    const served = createApp({
      db,
      logger: pino({ level: "silent" }),
      checks: { postgres: async () => {}, valkey: async () => {} },
      widgetDirectory: directory,
    });
    const loader = await served.request("/widget/loader.js");
    expect(loader.status).toBe(200);
    expect(loader.headers.get("content-type")).toContain("javascript");
    expect(loader.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    // The chat fetches a language's texts from the host page, so they answer any origin.
    const french = await served.request("/widget/fr.json");
    expect(french.headers.get("content-type")).toContain("application/json");
    expect(french.headers.get("access-control-allow-origin")).toBe("*");
    expect(await french.json()).toEqual({ send: "Envoyer" });
    expect(loader.headers.get("access-control-allow-origin")).toBeNull();
    // English is in the chat bundle, so it has no file.
    for (const path of ["secret.txt", "..%2Fpackage.json", "widget.js", "en.json"]) {
      expect((await served.request(`/widget/${path}`)).status).toBe(404);
    }
    await rm(directory, { recursive: true, force: true });
  });
});

describe("the widget lookup", () => {
  test("the worker role cannot call it", async () => {
    const { db: worker } = database.connect("worker");
    await expect(
      worker.execute(sql`select * from widget_workspace(${a.publicKey})`),
    ).rejects.toThrow();
  });

  test("a visitor must have exactly one identity", async () => {
    const { db: owner } = database.connect("migrator");
    await expect(owner.insert(visitor).values({ workspaceId: a.id })).rejects.toThrow();
    await expect(
      owner.insert(visitor).values({ workspaceId: a.id, userId: "x", tokenHash: "y" }),
    ).rejects.toThrow();
  });
});
