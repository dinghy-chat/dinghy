// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { Redis } from "iovalkey";
import pg from "pg";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { type App, createApp } from "../../apps/server/src/app.ts";
import { createAuth } from "../../apps/server/src/auth.ts";
import { loadConfig } from "../../apps/server/src/config.ts";
import {
  event,
  invite,
  message,
  operator,
  subscription,
  visitor,
  workspace,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import type { Mailer } from "../../apps/server/src/mailer.ts";
import { appendMessage } from "../../apps/server/src/messages.ts";
import { localStore } from "../../apps/server/src/storage.ts";
import { createUploads } from "../../apps/server/src/uploads.ts";
import { widgetWorkspace } from "../../apps/server/src/workspaces.ts";
import { createTestDatabase, type TestDatabase } from "../../apps/server/test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../../apps/server/test/env.ts";
import {
  deletedDuring,
  openSignInLink,
  pressLinkButton,
  signIn,
} from "../../apps/server/test/operators.ts";
import { ORIGIN } from "../../apps/server/test/requests.ts";
import { runCli as runCommand } from "../../apps/server/test/run-cli.ts";
import { createBilling } from "./billing.ts";
import { runLifecycle } from "./lifecycle.ts";
import { signupsCsv } from "./signup.ts";
import { type FakeStripe, startFakeStripe } from "./test/fake-stripe.ts";
import { cloudRequests, deliver, newIp, sessionIdOf } from "./test/requests.ts";

const SITE = "https://site.example";
const DAY_MS = 86_400_000;
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let workerDb: Database;
let valkey: Redis;
let stripe: FakeStripe;
let directory: string;
let auth: ReturnType<typeof createAuth>;
/** Early signup on, billing off: the cloud before it takes payments. */
let early: App;
/** The same server once Stripe keys are set. */
let paying: App;
/** A self-hosted install: neither setting. */
let selfHosted: App;
/** Early signup with the admins' Telegram notices on. */
let noticed: App;

const SIGNUPS_TOPIC = 11;
/** The Telegram messages that `noticed` sent, by topic. */
const telegram: { thread: unknown; text: string }[] = [];
const recordTelegram = async (_url: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as { message_thread_id?: number; text: string };
  telegram.push({ thread: body.message_thread_id, text: body.text });
  return Response.json({ ok: true });
};

const mails: { to: string; subject: string; text: string; html: string | undefined }[] = [];
const mailer: Mailer = {
  async send(to, subject, text, extras) {
    mails.push({ to, subject, text, html: extras?.html });
  },
};

const IP = newIp();
const request = cloudRequests(IP);
const welcomes = () => mails.filter((mail) => mail.subject.endsWith(" is ready"));

/** The link in the latest email to `to`, once it arrives: links go out after the answer. */
async function linkFor(to: string, subject: string, before = 0): Promise<string> {
  const latest = () =>
    mails.slice(before).findLast((mail) => mail.to === to && mail.subject === subject);
  await expect.poll(latest).toBeDefined();
  const sent = latest();
  return /https?:\/\/[^\s)]+/.exec(sent?.text ?? "")?.[0] ?? "";
}

/** Asks for a signup link, from an address of its own, since link counts outlast a run. */
const askSignup = (server: App, email: string, from = newIp()) =>
  request(server, "POST", "/v1/signup", { body: { email }, from });

/** Signs up by link and returns the session: a new email gets one email, a known one another. */
async function linkSignup(server: App, email: string, known = false) {
  const before = mails.length;
  const answer = await askSignup(server, email);
  expect(answer.status).toBe(200);
  const subject = known ? "Your Dinghy sign-in link" : "Finish signing up for Dinghy";
  return openSignInLink(server, await linkFor(email, subject, before));
}

/** Asks for a link on the sign-in page, from an address of its own, as `askSignup` does. */
const askSignIn = (server: App, email: string, from = newIp()) =>
  request(server, "POST", "/v1/auth/sign-in/magic-link", { body: { email }, from });

/** Cloud signup's two steps: the account by link, then the onboarding's name and workspace. */
async function signup(
  server: App,
  workspaceName = "Acme",
  email = `early-${randomUUID()}@example.com`,
  known = false,
) {
  const cookie = await linkSignup(server, email, known);
  const response = await request(server, "POST", "/v1/operator/workspaces", {
    cookie,
    body: { name: "Nora", workspaceName, discovery: { source: "friend" } },
  });
  const body = (await response.json()) as { workspaceId: string };
  return { response, email, workspaceId: body.workspaceId, cookie };
}

/** Each run starts a Node process, which takes over a second on a CI runner. */
const CLI_TEST_MS = 20_000;

/** The chat command, as an operator runs it on the server. */
const runCli = (args: string[]) => runCommand(args, { ADMIN_DATABASE_URL: database.adminUrl() });

async function workspaceRow(id: string) {
  const [row] = await owner.select().from(workspace).where(eq(workspace.id, id));
  if (row === undefined) throw new Error("The workspace is missing");
  return row;
}

async function allowWidget(workspaceId: string) {
  const [found] = await owner
    .update(workspace)
    .set({ allowedOrigins: [SITE] })
    .where(eq(workspace.id, workspaceId))
    .returning({ publicKey: workspace.publicKey });
  if (!found) throw new Error("The workspace is missing");
  return found.publicKey;
}

const visitorsFrom = (server: App, publicKey: string) =>
  server.request(`/v1/widget/${publicKey}/visitors`, {
    method: "POST",
    headers: { origin: SITE, "x-forwarded-for": IP },
  });

/** A visitor's conversation in a workspace, as the widget would start one. */
async function visitorConversation(workspaceId: string): Promise<string> {
  const [guest] = await owner
    .insert(visitor)
    .values({ workspaceId, tokenHash: randomUUID() })
    .returning({ id: visitor.id });
  const sent = await withWorkspace(db, workspaceId, (tx) =>
    appendMessage(
      tx,
      workspaceId,
      { kind: "visitor", visitorId: guest?.id ?? "" },
      { clientId: randomUUID(), body: "Hello" },
    ),
  );
  return sent.message.conversationId;
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 20).db;
  owner = database.connect("migrator").db;
  workerDb = database.connect("worker", 2).db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  stripe = await startFakeStripe();
  directory = await mkdtemp(join(tmpdir(), "dinghy-signup-"));
  await writeFile(join(directory, "index.html"), "<!doctype html><title>Dinghy</title>");
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const shared = {
    auth,
    db,
    logger,
    valkey,
    trustedProxyHops: 1,
    limitScale: 100,
    operatorDirectory: directory,
    alerts: { emailAvailable: true, secret: AUTH_SECRET },
    uploads: createUploads({
      store: localStore(join(directory, "uploads")),
      secret: AUTH_SECRET,
      publicUrl: PUBLIC_URL,
    }),
    checks: { postgres: ok, valkey: ok },
  };
  early = createApp({ ...shared, cloud: { signup: "early" }, mailer });
  const telegramSettings = {
    token: "bot-token",
    chatId: "-100",
    topics: { signups: SIGNUPS_TOPIC },
    fetch: recordTelegram as typeof fetch,
  };
  paying = createApp({
    ...shared,
    mailer,
    cloud: {
      signup: "early",
      billing: stripe.billing,
      telegram: telegramSettings,
    },
  });
  selfHosted = createApp(shared);
  noticed = createApp({
    ...shared,
    mailer,
    cloud: {
      signup: "early",
      telegram: telegramSettings,
    },
  });
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await stripe.stop();
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

beforeEach(() => {
  mails.length = 0;
});

describe("early signup", () => {
  test("the setting is cloud only, and anything but early is refused", () => {
    const base = { DATABASE_URL: "postgres://x/y", VALKEY_URL: "redis://x", AUTH_SECRET };
    expect(loadConfig(base).CLOUD_SIGNUP).toBeUndefined();
    expect(loadConfig({ ...base, CLOUD_SIGNUP: "early" }).CLOUD_SIGNUP).toBe("early");
    expect(() => loadConfig({ ...base, CLOUD_SIGNUP: "open" })).toThrow();
  });

  test("creates the account, a workspace that waits for the cloud, an empty inbox and a welcome email", async () => {
    const created = await signup(early, "Harbor");
    expect(created.response.status).toBe(200);
    expect(created.cookie).toContain("better-auth.session_token=");

    const meta = await (await early.request("/v1/meta")).json();
    expect(meta).toMatchObject({ billing: false, signup: "early" });
    expect((await early.request("/signup")).status).toBe(200);
    const me = await request(early, "GET", "/v1/operator/me", { cookie: created.cookie });
    expect(await me.json()).toMatchObject({
      email: created.email,
      name: "Nora",
      billing: false,
      workspaces: [
        {
          workspaceId: created.workspaceId,
          role: "owner",
          name: "Harbor",
          active: false,
          readOnly: false,
          waiting: true,
        },
      ],
    });
    const row = await workspaceRow(created.workspaceId);
    expect(row.active).toBe(false);
    expect(row.waitingSince).toBeInstanceOf(Date);

    // No welcome chat, because this server does not name one.
    const list = await request(
      early,
      "GET",
      `/v1/operator/workspaces/${created.workspaceId}/conversations?status=open`,
      { cookie: created.cookie },
    );
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ conversations: [] });
    expect(
      await owner.select().from(event).where(eq(event.workspaceId, created.workspaceId)),
    ).toEqual([]);

    expect(welcomes()).toMatchObject([{ to: created.email, subject: "Harbor is ready" }]);
    // The link proved this address before the operator typed these names, so they are safe here.
    // Only steps that work in a workspace that waits for the cloud: the widget does not run yet.
    expect(welcomes()[0]?.text).toBe(
      [
        "Hi Nora,",
        "Welcome to Dinghy! Your workspace Harbor is set up. Here's what to do next:",
        "- Invite your team from Settings, under Team.\n" +
          "- Turn on alerts there too, so you hear about new messages.",
        `Sign in (${PUBLIC_URL}) any time.`,
        "Questions? Write to us at hello@dinghy.chat.",
        "Cheers,\nThe Dinghy team",
      ].join("\n\n"),
    );
    // The HTML puts the link behind its words.
    expect(welcomes()[0]?.html).toContain(
      `<a href="${PUBLIC_URL}" style="color:#1d4ed8">Sign in</a>`,
    );
  });

  test("the link alone makes a signed-in account with no name and no workspace, and no welcome", async () => {
    const email = `early-${randomUUID()}@example.com`;
    const cookie = await linkSignup(early, email);
    const me = await request(early, "GET", "/v1/operator/me", { cookie });
    expect(await me.json()).toMatchObject({ email, name: "", workspaces: [] });
    expect(welcomes()).toEqual([]);

    // Signing in later finds the same account, which can still finish its onboarding.
    const later = await request(early, "POST", "/v1/operator/workspaces", {
      cookie: await signIn(early, auth, email),
      body: { name: "Nora", workspaceName: "Later", discovery: { source: "search" } },
    });
    expect(later.status).toBe(200);
    expect(welcomes().map((mail) => mail.to)).toEqual([email]);
  });

  test("an account deleted while its onboarding ran gets no name and no workspace", async () => {
    const email = `early-${randomUUID()}@example.com`;
    const cookie = await linkSignup(early, email);
    const [account] = await owner
      .select({ id: operator.id })
      .from(operator)
      .where(eq(operator.email, email));
    const operatorId = account?.id ?? "";
    const answer = await deletedDuring(owner, operatorId, () =>
      request(early, "POST", "/v1/operator/workspaces", {
        cookie,
        body: { name: "Nora", workspaceName: "Ghost" },
      }),
    );
    expect(answer.status).toBe(401);
    const [row] = await owner.select().from(operator).where(eq(operator.id, operatorId));
    expect(row?.name).toBe("Former team member");
    expect(
      await owner.select().from(workspaceMember).where(eq(workspaceMember.operatorId, operatorId)),
    ).toEqual([]);
  });

  test("the onboarding needs a session, a name and a workspace name", async () => {
    const noSession = await request(early, "POST", "/v1/operator/workspaces", {
      body: { name: "Nora", workspaceName: "X" },
    });
    expect(noSession.status).toBe(401);
    const cookie = await linkSignup(early, `early-${randomUUID()}@example.com`);
    for (const body of [
      { name: " ", workspaceName: "X" },
      { name: "Nora", workspaceName: " " },
    ]) {
      const blank = await request(early, "POST", "/v1/operator/workspaces", { cookie, body });
      expect(blank.status).toBe(400);
    }
    const otherSite = await early.request("/v1/operator/workspaces", {
      method: "POST",
      headers: { origin: "https://evil.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Nora", workspaceName: "X" }),
    });
    expect(otherSite.status).toBe(403);
  });

  test("a known email signs in by link and adds a waiting workspace, with no second welcome", async () => {
    const first = await signup(early, "First");
    mails.length = 0;
    const again = await signup(early, "Second", first.email, true);
    expect(again.response.status).toBe(200);
    expect((await workspaceRow(again.workspaceId)).waitingSince).toBeInstanceOf(Date);
    const me = await request(early, "GET", "/v1/operator/me", { cookie: again.cookie });
    const body = (await me.json()) as { workspaces: { workspaceId: string }[] };
    expect(body.workspaces.map((one) => one.workspaceId).sort()).toEqual(
      [first.workspaceId, again.workspaceId].sort(),
    );
    expect(welcomes()).toEqual([]);
  });

  test("deleting the only workspace and making another sends no second welcome", async () => {
    const first = await signup(early, "Gone Soon");
    expect(welcomes()).toHaveLength(1);
    const deleted = await request(early, "DELETE", `/v1/operator/workspaces/${first.workspaceId}`, {
      cookie: first.cookie,
      body: { name: "Gone Soon" },
    });
    expect(deleted.status).toBe(200);
    const again = await request(early, "POST", "/v1/operator/workspaces", {
      cookie: first.cookie,
      body: { name: "Nora", workspaceName: "Back Again" },
    });
    expect(again.status).toBe(200);
    expect(welcomes()).toHaveLength(1);
  });

  test("two onboardings at once send one welcome", async () => {
    const email = `twice-${randomUUID()}@example.com`;
    const cookie = await linkSignup(early, email);
    const both = await Promise.all(
      ["One", "Two"].map((workspaceName) =>
        request(early, "POST", "/v1/operator/workspaces", {
          cookie,
          body: { name: "Nora", workspaceName, discovery: { source: "friend" } },
        }),
      ),
    );
    expect(both.map((one) => one.status)).toEqual([200, 200]);
    const created = await Promise.all(
      both.map(async (response) => {
        const { workspaceId } = (await response.json()) as { workspaceId: string };
        return workspaceRow(workspaceId);
      }),
    );
    expect(created.filter((row) => row.reportedSource === "friend")).toHaveLength(1);
    expect(welcomes().map((mail) => mail.to)).toEqual([email]);
  });

  const earlyOptions = () => ({
    auth,
    db,
    logger,
    valkey,
    trustedProxyHops: 1,
    cloud: { signup: "early" as const },
    checks: { postgres: ok, valkey: ok },
  });

  test("one account creates at most 5 workspaces a day", async () => {
    const strict = createApp(earlyOptions());
    const from = newIp();
    const email = `early-${randomUUID()}@example.com`;
    const cookie = await signIn(strict, auth, email);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const response = await request(strict, "POST", "/v1/operator/workspaces", {
        from,
        cookie,
        body: { name: "Nora", workspaceName: `Shop ${i}`, discovery: { source: "search" } },
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    const me = await request(strict, "GET", "/v1/operator/me", { cookie });
    expect(((await me.json()) as { workspaces: unknown[] }).workspaces).toHaveLength(5);
  });

  test("without SMTP, signup says it cannot send email, for any address", async () => {
    const noMail = createApp({ ...earlyOptions(), limitScale: 100 });
    const response = await askSignup(noMail, `early-${randomUUID()}@example.com`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "email_unavailable" } });
  });

  test("a failing mail server does not fail the answer", async () => {
    const broken = createApp({
      ...earlyOptions(),
      limitScale: 100,
      mailer: { send: () => Promise.reject(new Error("SMTP is down")) },
    });
    expect((await askSignup(broken, `early-${randomUUID()}@example.com`)).status).toBe(200);
  });

  test("the sign-in page's signup links count in the signup page's limit", async () => {
    const strict = createApp({ ...earlyOptions(), mailer });
    const from = newIp();
    const emails = Array.from({ length: 10 }, () => `counted-${randomUUID()}@example.com`);
    for (const email of emails) expect((await askSignIn(strict, email, from)).status).toBe(200);
    // Each link goes out after the answer, and counts when it does.
    for (const email of emails) await linkFor(email, "Finish signing up for Dinghy");
    const over = await askSignup(strict, `over-${randomUUID()}@example.com`, from);
    expect(over.status).toBe(429);
  });

  test("keeps the signup limit per address", async () => {
    const strict = createApp(earlyOptions());
    const from = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await askSignup(strict, "bad", from);
      statuses.push(response.status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 429]);
  });
});

describe("signup by link", () => {
  const operatorRow = async (email: string) =>
    (await owner.select().from(operator).where(eq(operator.email, email)))[0];

  test("a new and a known email get the same answer, and no account exists before the link", async () => {
    const known = `known-${randomUUID()}@example.com`;
    await linkSignup(early, known);
    const fresh = `fresh-${randomUUID()}@example.com`;
    const answers = [await askSignup(early, fresh), await askSignup(early, known)];
    expect(answers.map((one) => one.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(answers.map((one) => one.text()));
    expect(first).toBe(JSON.stringify({ ok: true }));
    expect(second).toBe(first);
    expect(answers.flatMap((one) => one.headers.getSetCookie())).toEqual([]);
    await linkFor(fresh, "Finish signing up for Dinghy");
    expect(await operatorRow(fresh)).toBeUndefined();
  });

  test("a new Cloud owner must answer once and the follow-up must match the source", async () => {
    const email = `found-${randomUUID()}@example.com`;
    const cookie = await linkSignup(early, email);
    const create = (discovery?: unknown) =>
      request(early, "POST", "/v1/operator/workspaces", {
        cookie,
        body: { name: "Nora", workspaceName: "River", discovery },
      });
    for (const invalid of [
      undefined,
      { source: "fake" },
      { source: "ai", detail: "r/SaaS" },
      { source: "friend", detail: "Alex" },
      { source: "other", detail: "x".repeat(201) },
    ]) {
      expect((await create(invalid)).status).toBe(400);
    }
    const before = await request(early, "GET", "/v1/operator/me", { cookie });
    expect(await before.json()).toMatchObject({ name: "", workspaces: [] });
    const first = await create({ source: "other", detail: "  Local meetup  " });
    expect(first.status).toBe(200);
    const { workspaceId } = (await first.json()) as { workspaceId: string };
    expect(await workspaceRow(workspaceId)).toMatchObject({
      reportedSource: "other",
      sourceDetail: "Local meetup",
    });
    const after = await request(early, "GET", "/v1/operator/me", { cookie });
    expect(await after.json()).toHaveProperty("hasCreatedWorkspace", true);
    expect((await create()).status).toBe(200);
  });

  test("only a known source category follows the signup link to the new workspace", async () => {
    const email = `source-${randomUUID()}@example.com`;
    const ask = (signupSource: string) =>
      request(early, "POST", "/v1/signup", { body: { email, signupSource }, from: newIp() });
    expect((await ask("https://private.example")).status).toBe(400);
    expect((await ask("docs")).status).toBe(200);
    const link = await linkFor(email, "Finish signing up for Dinghy");
    const signupSource = new URL(link).searchParams.get("from");
    expect(signupSource).toBe("docs");
    const cookie = await openSignInLink(early, link);
    const created = await request(early, "POST", "/v1/operator/workspaces", {
      cookie,
      body: {
        name: "Nora",
        workspaceName: "From docs",
        signupSource,
        discovery: { source: "ai", detail: "Claude" },
      },
    });
    const { workspaceId } = (await created.json()) as { workspaceId: string };
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, workspaceId));
    expect(row).toMatchObject({
      signupSource: "docs",
      reportedSource: "ai",
      sourceDetail: "Claude",
    });
  });

  test("a new email's link creates a proven account with no name, signs in, and onboarding follows", async () => {
    const email = `new-${randomUUID()}@example.com`;
    await askSignup(early, email);
    const link = await linkFor(email, "Finish signing up for Dinghy");
    const sent = mails.find((mail) => mail.to === email);
    expect(sent?.text.startsWith("Hi,\n\n")).toBe(true);
    expect(sent?.text).toContain("15 minutes");
    expect(sent?.text.endsWith("\n\nCheers,\nThe Dinghy team")).toBe(true);
    expect(link.startsWith(`${ORIGIN}/link?for=signup&token=`)).toBe(true);
    const cookie = await openSignInLink(early, link);
    expect(await operatorRow(email)).toMatchObject({ name: "", emailVerified: true });
    const created = await request(early, "POST", "/v1/operator/workspaces", {
      cookie,
      body: { name: "Nora", workspaceName: "Proven", discovery: { source: "search" } },
    });
    expect(created.status).toBe(200);
  });

  test("an unknown email on the sign-in page gets the signup link, and no account before it", async () => {
    const email = `lost-${randomUUID()}@example.com`;
    expect((await askSignIn(early, email)).status).toBe(200);
    const link = await linkFor(email, "Finish signing up for Dinghy");
    expect(link.startsWith(`${ORIGIN}/link?for=signup&token=`)).toBe(true);
    expect(await operatorRow(email)).toBeUndefined();
    await openSignInLink(early, link);
    expect(await operatorRow(email)).toMatchObject({ name: "", emailVerified: true });
  });

  test("a known email gets the sign-in page's own link to the same account", async () => {
    const email = `taken-${randomUUID()}@example.com`;
    await linkSignup(early, email);
    const { id } = (await operatorRow(email)) ?? { id: "" };
    mails.length = 0;
    await askSignup(early, email);
    const link = await linkFor(email, "Your Dinghy sign-in link");
    const sent = mails.find((mail) => mail.to === email);
    expect(sent?.text).toContain("Here's your link to sign in to Dinghy");
    expect(sent?.text).toContain("15 minutes");
    // It signs in, and the app opens the account's workspaces.
    expect(link.startsWith(`${ORIGIN}/link?for=sign-in&token=`)).toBe(true);
    const cookie = await openSignInLink(early, link);
    const me = await request(early, "GET", "/v1/operator/me", { cookie });
    expect(await me.json()).toMatchObject({ id, email });
  });

  test("an account gets at most 5 links an hour from one address", async () => {
    const email = `limited-${randomUUID()}@example.com`;
    const from = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await askSignup(early, email, from)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe("a workspace that waits for the cloud", () => {
  test("every operator route works, with no 402", async () => {
    const created = await signup(early);
    const base = `/v1/operator/workspaces/${created.workspaceId}`;
    const as = (method: string, path: string, body?: unknown) =>
      request(early, method, `${base}${path}`, {
        cookie: created.cookie,
        ...(body === undefined ? {} : { body }),
      });
    const conversationId = await visitorConversation(created.workspaceId);

    expect((await as("GET", "")).status).toBe(200);
    expect((await as("GET", `/conversations/${conversationId}/messages`)).status).toBe(200);
    const reply = await as("POST", `/conversations/${conversationId}/messages`, {
      clientId: "reply-1",
      body: "Thanks!",
    });
    expect(reply.status).toBe(201);
    expect(
      (await as("PATCH", `/conversations/${conversationId}`, { status: "closed" })).status,
    ).toBe(200);
    expect((await as("GET", "/settings")).status).toBe(200);
    expect((await as("PATCH", "/settings", { allowedOrigins: [SITE] })).status).toBe(200);
    expect((await as("GET", "/members")).status).toBe(200);
    const invited = { email: "invited@example.com", role: "member" };
    expect((await as("POST", "/invites", invited)).status).toBe(201);
    expect((await as("GET", "/alerts")).status).toBe(200);
    expect((await as("PATCH", "/alerts", { email: true })).status).toBe(200);
    const exported = await as("GET", "/export");
    expect(exported.status).toBe(200);
    await exported.arrayBuffer();
    expect((await as("DELETE", `/conversations/${conversationId}`)).status).toBe(200);
    expect(
      await owner.select().from(message).where(eq(message.workspaceId, created.workspaceId)),
    ).toEqual([]);
    const account = await request(early, "POST", "/v1/auth/update-user", {
      cookie: created.cookie,
      body: { name: "Nora B" },
    });
    expect(account.status).toBe(200);

    expect((await as("DELETE", "", { name: "Acme" })).status).toBe(200);
    expect((await workspaceRow(created.workspaceId)).deletedAt).toBeInstanceOf(Date);
  });

  test("serves no widget, as for an unknown key", async () => {
    const created = await signup(early);
    const publicKey = await allowWidget(created.workspaceId);
    expect(await widgetWorkspace(db, publicKey)).toBeNull();
    const unknown = await visitorsFrom(early, "wk_00000000000000000000000000000000");
    const waiting = await visitorsFrom(early, publicKey);
    expect(unknown.status).toBe(403);
    expect(waiting.status).toBe(unknown.status);
    expect(await waiting.json()).toEqual(await unknown.json());
  });

  test("the lifecycle worker never touches it", async () => {
    const created = await signup(early);
    const before = await workspaceRow(created.workspaceId);
    mails.length = 0;
    // Far past every grace, read-only and deletion time.
    const far = new Date(Date.now() + 400 * DAY_MS);
    const billing = createBilling(
      {
        ...stripe.billing,
        now: () => far,
      },
      workerDb,
      logger,
    );
    await runLifecycle({
      db: workerDb,
      billing,
      logger,
      mailer,
      publicUrl: PUBLIC_URL,
      secret: AUTH_SECRET,
    });
    expect(await workspaceRow(created.workspaceId)).toEqual(before);
    expect(mails).toEqual([]);
  });

  test("chat signups lists its owner as CSV", async () => {
    const created = await signup(early, '=Danger, "Quoted"');
    // An account that has not created its workspace yet is not listed.
    const unfinished = `early-${randomUUID()}@example.com`;
    await linkSignup(early, unfinished);
    const admin = new pg.Client({ connectionString: database.adminUrl() });
    await admin.connect();
    let csv: string;
    try {
      csv = await signupsCsv(admin);
    } finally {
      await admin.end();
    }
    expect(csv).not.toContain(unfinished);
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe("email,name,workspace,signed_up_at");
    const line = lines.find((one) => one.startsWith(created.email));
    // A cell that a spreadsheet would run as a formula gets a quote in front.
    expect(line).toMatch(
      new RegExp(`^${created.email},Nora,"'=Danger, ""Quoted""",\\d{4}-\\d\\d-\\d\\dT`),
    );

    // The command itself, as an operator runs it.
    const output = await runCli(["signups"]);
    expect(output.code).toBe(0);
    expect(output.stdout).toBe(csv);
  });
});

describe("the admins' Telegram notices", () => {
  const titled = (title: string) => telegram.filter((sent) => sent.text.startsWith(`<b>${title}`));

  test("a new workspace, its widget's first site and a new operator each post once to signups", async () => {
    const created = await signup(noticed, "Notice <Co>");
    await expect.poll(() => titled("⏳ New signup")).toHaveLength(1);
    expect(titled("⏳ New signup")[0]).toEqual({
      thread: SIGNUPS_TOPIC,
      text:
        "<b>⏳ New signup, waiting for the cloud to open</b>\n\n" +
        `<b>Workspace:</b> Notice &lt;Co&gt; (<code>${created.workspaceId}</code>)\n` +
        `<b>Owner:</b> ${created.email}`,
    });

    await owner
      .update(workspace)
      .set({ active: true, waitingSince: null, allowedOrigins: [SITE] })
      .where(eq(workspace.id, created.workspaceId));
    const { publicKey } = await workspaceRow(created.workspaceId);
    for (const tab of ["noticetab1", "noticetab2"]) {
      const beat = await noticed.request(`/v1/widget/${publicKey}/beat`, {
        method: "POST",
        headers: { origin: SITE, "x-forwarded-for": IP, "content-type": "application/json" },
        body: JSON.stringify({ tab, page: `${SITE}/` }),
      });
      expect(beat.status).toBe(200);
    }
    await expect.poll(() => titled("🧩 Widget installed")).toHaveLength(1);
    expect(titled("🧩 Widget installed")[0]?.text).toContain(`<b>Site:</b> ${SITE}\n`);
    expect(titled("🧩 Widget installed")[0]?.text).toMatch(/<b>Installed:<\/b> \d+m after signup$/);

    const [founder] = await owner.select().from(operator).where(eq(operator.email, created.email));
    const token = `${created.workspaceId}.${randomUUID()}`;
    const email = `joiner-${randomUUID()}@example.com`;
    await owner.insert(invite).values({
      workspaceId: created.workspaceId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      role: "member",
      email,
      mailed: false,
      createdBy: founder?.id ?? "",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const joined = await request(noticed, "POST", "/v1/invites/join", {
      body: { token, name: "Joiner" },
    });
    expect(joined.status).toBe(200);
    await expect.poll(() => titled("👋 Operator joined")).toHaveLength(1);
    expect(titled("👋 Operator joined")[0]?.text).toContain(
      `<b>Operator:</b> ${email}\n<b>Role:</b> member\n<b>Operators:</b> 2 of 5`,
    );
    expect(telegram).toHaveLength(3);
  });
});

describe("a self-hosted install with neither setting", () => {
  test("reports no signup mode", async () => {
    const meta = await (await selfHosted.request("/v1/meta")).json();
    expect(meta).toMatchObject({ billing: false, signup: null });
  });
});

describe("once Stripe keys are set", () => {
  test("signup asks for payment first, whatever CLOUD_SIGNUP says", async () => {
    const meta = await (await paying.request("/v1/meta")).json();
    expect(meta).toMatchObject({ billing: true, signup: "payment" });
    const created = await signup(paying);
    const row = await workspaceRow(created.workspaceId);
    expect(row).toMatchObject({ active: false, waitingSince: null });
    expect(welcomes()).toEqual([]);
    const inbox = await request(
      paying,
      "GET",
      `/v1/operator/workspaces/${created.workspaceId}/conversations?status=open`,
      { cookie: created.cookie },
    );
    expect(inbox.status).toBe(402);
  });

  test("the admins' notice speaks of payment only when the account has no free trial left", async () => {
    const titleFor = (workspaceId: string) =>
      telegram.find((sent) => sent.text.includes(workspaceId))?.text.split("\n")[0];
    const first = await signup(paying);
    await expect
      .poll(() => titleFor(first.workspaceId))
      .toBe("<b>🆕 New signup, free trial not started yet</b>");

    await owner
      .update(operator)
      .set({ trialClosedAt: new Date() })
      .where(eq(operator.email, first.email));
    const second = await signup(paying, "Second", first.email, true);
    await expect
      .poll(() => titleFor(second.workspaceId))
      .toBe("<b>💳 New workspace, waiting for payment</b>");
  });

  test("an owner who never paid deletes the account, and the workspace goes with it", async () => {
    const created = await signup(paying);
    const deleteAccount = () =>
      request(paying, "POST", "/v1/operator/account/delete", { cookie: created.cookie, body: {} });
    expect((await deleteAccount()).status).toBe(200);
    const link = await linkFor(
      created.email,
      "Confirm that you want to delete your Dinghy account",
    );
    expect((await pressLinkButton(paying, link)).status).toBe(200);
    const [row] = await owner.select().from(operator).where(eq(operator.email, created.email));
    expect(row).toBeUndefined();
    expect((await workspaceRow(created.workspaceId)).deletedAt).not.toBeNull();
  });

  test("a waiting workspace keeps its dashboard, pays through Checkout, and its widget goes live", async () => {
    const created = await signup(early);
    const base = `/v1/operator/workspaces/${created.workspaceId}`;
    const as = (method: string, path: string) =>
      request(paying, method, `${base}${path}`, { cookie: created.cookie });
    const publicKey = await allowWidget(created.workspaceId);

    // The dashboard, not the payment wall, and the owner pays from the banner.
    const me = await request(paying, "GET", "/v1/operator/me", { cookie: created.cookie });
    expect(await me.json()).toMatchObject({
      billing: true,
      workspaces: [{ workspaceId: created.workspaceId, active: false, waiting: true }],
    });
    expect((await as("GET", "/conversations?status=open")).status).toBe(200);
    expect(await (await as("GET", "/billing")).json()).toEqual({
      state: "pending",
      date: null,
      payWith: "checkout",
    });
    const checkout = await as("POST", "/checkout");
    expect(checkout.status).toBe(200);
    const sessionId = sessionIdOf(await checkout.json());
    expect(stripe.sessions.get(sessionId)?.params.get("client_reference_id")).toBe(
      created.workspaceId,
    );
    const unknown = await visitorsFrom(paying, "wk_00000000000000000000000000000000");
    const waiting = await visitorsFrom(paying, publicKey);
    expect(unknown.status).toBe(403);
    expect(waiting.status).toBe(unknown.status);
    expect(await waiting.json()).toEqual(await unknown.json());

    const paid = stripe.pay(sessionId);
    const delivered = await deliver(paying, stripe.completed(created.workspaceId, paid.id));
    expect(delivered.status).toBe(200);

    // A normal paid workspace now.
    expect(await workspaceRow(created.workspaceId)).toMatchObject({
      active: true,
      waitingSince: null,
    });
    const after = await request(paying, "GET", "/v1/operator/me", { cookie: created.cookie });
    expect(await after.json()).toMatchObject({
      workspaces: [{ workspaceId: created.workspaceId, active: true, waiting: false }],
    });
    expect((await as("GET", "/billing")).status).toBe(200);
    expect(await widgetWorkspace(db, publicKey)).not.toBeNull();
    expect((await visitorsFrom(paying, publicKey)).status).toBe(201);
    const [billingRow] = await owner
      .select({ activatedAt: subscription.activatedAt })
      .from(subscription)
      .where(eq(subscription.workspaceId, created.workspaceId));
    expect(billingRow?.activatedAt).toBeInstanceOf(Date);

    // It no longer counts as waiting.
    const admin = new pg.Client({ connectionString: database.adminUrl() });
    await admin.connect();
    try {
      expect(await signupsCsv(admin)).not.toContain(created.email);
    } finally {
      await admin.end();
    }
  });
  test(
    "chat free turns a waiting workspace on with no subscription, for good",
    async () => {
      const created = await signup(early);
      const base = `/v1/operator/workspaces/${created.workspaceId}`;
      const publicKey = await allowWidget(created.workspaceId);

      const freed = await runCli(["free", created.workspaceId]);
      expect(freed.code).toBe(0);
      expect(await workspaceRow(created.workspaceId)).toMatchObject({
        active: true,
        waitingSince: null,
      });
      expect(await widgetWorkspace(db, publicKey)).not.toBeNull();
      expect((await visitorsFrom(paying, publicKey)).status).toBe(201);
      const billing = await request(paying, "GET", `${base}/billing`, { cookie: created.cookie });
      expect(await billing.json()).toMatchObject({ state: "free", date: null });
      // Open inboxes hear about it from the feed.
      const [last] = await owner
        .select({ kind: event.kind })
        .from(event)
        .where(eq(event.workspaceId, created.workspaceId))
        .orderBy(desc(event.seq))
        .limit(1);
      expect(last?.kind).toBe("billing.changed");

      // Far past every deadline, the lifecycle worker leaves it on.
      const before = await workspaceRow(created.workspaceId);
      const far = new Date(Date.now() + 400 * DAY_MS);
      await runLifecycle({
        db: workerDb,
        billing: createBilling(
          {
            ...stripe.billing,
            now: () => far,
          },
          workerDb,
          logger,
        ),
        logger,
        mailer,
        publicUrl: PUBLIC_URL,
        secret: AUTH_SECRET,
      });
      expect(await workspaceRow(created.workspaceId)).toEqual(before);
    },
    CLI_TEST_MS,
  );

  test(
    "chat free refuses a workspace with a subscription, and an unknown one",
    async () => {
      const created = await signup(early);
      await owner
        .insert(subscription)
        .values({ workspaceId: created.workspaceId, stripeCustomerId: "cus_free_test" });
      const refused = await runCli(["free", created.workspaceId]);
      expect(refused.code).toBe(1);
      expect((await workspaceRow(created.workspaceId)).active).toBe(false);
      expect((await runCli(["free", randomUUID()])).code).toBe(1);
      expect((await runCli(["free", "not-an-id"])).code).toBe(2);
    },
    CLI_TEST_MS,
  );
});
