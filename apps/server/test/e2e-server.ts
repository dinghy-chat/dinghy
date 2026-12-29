import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import pg from "pg";
import { pino } from "pino";
import { generateVAPIDKeys } from "web-push";
import type { CloudSettings } from "../../../ee/server/index.ts";
import type { BusinessHours, WidgetSettings } from "../../../packages/widget/src/shared.ts";
import { createApp } from "../src/app.ts";
import { forgetAppearances } from "../src/appearance-cache.ts";
import { createAuth, signInLink } from "../src/auth.ts";
import { saveBusinessHours } from "../src/business-hours.ts";
import { chatLinkUrl, createChatLink } from "../src/chat-link.ts";
import { ensureRoles } from "../src/db/roles.ts";
import {
  apiKey,
  article,
  businessHours,
  conversation,
  operator,
  outboundMessage,
  session,
  siteHour,
  visitor,
  widgetSettings,
  workspaceMember,
  workspace as workspaceTable,
} from "../src/db/schema.ts";
import { type Database, withWorkspace } from "../src/db/tenant.ts";
import { sha256Hex } from "../src/identity.ts";
import { createLive, OPERATORS } from "../src/live.ts";
import { createLiveVisitors, type LiveVisitors } from "../src/live-visitors.ts";
import { appendMessage, setConversationStatus } from "../src/messages.ts";
import type { FetchClientDocument } from "../src/oauth-client.ts";
import { newToken, STATIC_KEY_PREFIX } from "../src/oauth-grants.ts";
import { runDueOutbound } from "../src/outbound.ts";
import { createPush } from "../src/push.ts";
import { rollUpHours } from "../src/site-hours.ts";
import { localStore } from "../src/storage.ts";
import { setSuspended, signalSuspension } from "../src/suspension.ts";
import { createTelegramBot } from "../src/telegram-bot.ts";
import { HOUR_MS, MINUTE_MS } from "../src/time.ts";
import { createUploads } from "../src/uploads.ts";
import { createWorkspace } from "../src/workspaces.ts";
import { buildBundles } from "./browser-setup.ts";
import { createTestDatabase, TEMPLATE_VARIABLE } from "./database.ts";
import { AUTH_SECRET, DATABASE_URL, VALKEY_URL } from "./env.ts";
import { hostToken } from "./host-tokens.ts";
import { clearLimits } from "./limits.ts";
import { sendOperatorMessage } from "./messages.ts";
import { addOperator, captureMail } from "./operators.ts";

const OPERATOR = "00000000-0000-4000-8000-0000000000f3";

const toHost = ((_hostname, options, callback) =>
  options.all === true
    ? callback(null, [{ address: "127.0.0.1", family: 4 }])
    : callback(null, "127.0.0.1", 4)) as LookupFunction;

async function closeServer(server: http.Server) {
  if (!server.listening) return;
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  await closed;
}

/** The real server and a host site on another origin, for browser tests. */
export async function startE2EServer(
  hostPages: Record<string, { html: string; csp?: string }>,
  {
    emailAvailable = false,
    mail = true,
    cloud,
    fetchClientDocument,
    inboundEmailDomain,
    latestVersion,
  }: {
    emailAvailable?: boolean;
    /** False for a server with no mail server, whose admin hands out sign-in links. */
    mail?: boolean;
    /** The cloud's settings, or a function that makes them once the database exists. */
    cloud?:
      | CloudSettings
      | ((server: { db: Database; owner: Database; apiOrigin: string }) => Promise<CloudSettings>);
    /** Answers OAuth client metadata URLs, so a test needs no network. */
    fetchClientDocument?: FetchClientDocument;
    /** Receives email at addresses of this domain. */
    inboundEmailDomain?: string;
    /** The newest release, as GitHub would answer. */
    latestVersion?: string;
  } = {},
) {
  // The standalone browser benchmark starts a server outside the test runners.
  const standalone = process.env[TEMPLATE_VARIABLE] === undefined;
  if (standalone) {
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    try {
      await ensureRoles(admin);
    } finally {
      await admin.end();
    }
  }

  // Setup owns each resource until the finished server takes responsibility for stopping it.
  await using setup = new AsyncDisposableStack();
  const database = await createTestDatabase();
  setup.defer(() => database.drop());
  if (standalone) await database.migrate();
  const { db } = database.connect("app", 20);
  const { db: owner } = database.connect("migrator");
  const { db: workerDb } = database.connect("worker", 1);

  const directory = await mkdtemp(join(tmpdir(), "dinghy-widget-"));
  setup.defer(() => rm(directory, { recursive: true, force: true }));
  const bundles = process.env.DINGHY_TEST_BUNDLES ?? directory;
  if (bundles === directory) await buildBundles(directory);

  const publisher = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  setup.defer(() => publisher.disconnect());
  const logger = pino({ level: "silent" });
  const live = createLive(publisher, VALKEY_URL, logger);
  setup.defer(() => live.stop());
  const ok = async () => {};
  // The app needs its own URL for sign-in, so the port comes first.
  let app: ReturnType<typeof createApp> | undefined;
  const api = serve({
    fetch: (request) => {
      if (app === undefined) throw new Error("The app is not ready");
      return app.fetch(request);
    },
    port: 0,
    hostname: "127.0.0.1",
  }) as http.Server;
  setup.defer(() => closeServer(api));
  await once(api, "listening");
  const apiAddress = api.address();
  const apiPort = typeof apiAddress === "object" && apiAddress !== null ? apiAddress.port : 0;
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: apiOrigin });
  // Keeps what it sends, so a test opens a link the way a person would.
  const mailer = captureMail();
  const valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  setup.defer(() => valkey.disconnect());
  await once(valkey, "ready");
  if (standalone) await clearLimits(valkey);
  const pushed: string[] = [];
  const push = createPush({ ...generateVAPIDKeys(), subject: "mailto:hello@dinghy.chat" }, (async (
    url: string,
  ) => {
    pushed.push(url);
    return new Response(null, { status: 201 });
  }) as typeof fetch);
  // Telegram's Bot API, in its place: every call works, and the test reads what was sent.
  const telegramCalls: { method: string; body: Record<string, unknown> }[] = [];
  const telegram = createTelegramBot({
    token: "123:e2e",
    publicUrl: apiOrigin,
    fetch: (async (url: string, init?: RequestInit) => {
      const method = url.split("/").at(-1) ?? "";
      telegramCalls.push({ method, body: JSON.parse(String(init?.body ?? "{}")) });
      return Response.json({ ok: true, result: { username: "dinghy_e2e_bot" } });
    }) as typeof fetch,
  });
  let workspace = { id: "", publicKey: "", signingSecret: "" };
  const host = http.createServer((req, res) => {
    const page = hostPages[new URL(req.url ?? "/", "http://x").pathname];
    if (page === undefined) {
      res.writeHead(404).end();
      return;
    }
    const fill = (text: string) =>
      text.replaceAll("{{API}}", apiOrigin).replaceAll("{{PUBLIC_KEY}}", workspace.publicKey);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(page.csp === undefined ? {} : { "content-security-policy": fill(page.csp) }),
    });
    res.end(fill(page.html));
  });
  setup.defer(() => closeServer(host));
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  const hostAddress = host.address();
  const hostPort = typeof hostAddress === "object" && hostAddress !== null ? hostAddress.port : 0;
  // Moves forward, so every image URL handed out so far has expired.
  let imageClockMs = 0;
  app = createApp({
    cloud: typeof cloud === "function" ? await cloud({ db, owner, apiOrigin }) : cloud,
    // Every browser here shares one address, and sends more than any person does.
    limitScale: 1000,
    alerts: { push, telegram, emailAvailable, secret: AUTH_SECRET },
    auth,
    mailer: mail ? mailer : undefined,
    db,
    live,
    logger,
    valkey,
    checks: { postgres: ok, valkey: ok },
    widgetDirectory: bundles,
    uploads: createUploads({
      store: localStore(join(directory, "uploads")),
      secret: AUTH_SECRET,
      publicUrl: apiOrigin,
      now: () => Date.now() + imageClockMs,
    }),
    operatorDirectory: join(bundles, "operator"),
    publicUrl: apiOrigin,
    ...(fetchClientDocument === undefined ? {} : { fetchClientDocument }),
    ...(inboundEmailDomain && { inboundEmail: { domain: inboundEmailDomain } }),
    ...(latestVersion && {
      latestRelease: async () => ({
        tag_name: `v${latestVersion}`,
        html_url: `https://github.com/dinghy-chat/dinghy/releases/tag/v${latestVersion}`,
      }),
    }),
    // A link preview reaches the host site's pages by any name, as if they were public.
    linkPreviewNetwork: { lookup: toHost, port: hostPort },
  });

  const hostOrigin = `http://127.0.0.1:${hostPort}`;
  workspace = await createWorkspace(db, "E2E", [hostOrigin]);
  await owner.insert(operator).values({ id: OPERATOR, name: "Seed", email: "seed@example.com" });
  await owner
    .insert(workspaceMember)
    .values({ workspaceId: workspace.id, operatorId: OPERATOR, role: "owner" });
  const latestConversation = async () => {
    const rows = await withWorkspace(db, workspace.id, (tx) => tx.select().from(conversation));
    const latest = rows.sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime()).at(-1);
    if (latest === undefined) throw new Error("No conversation yet");
    return latest;
  };

  const resources = setup.move();
  return {
    pushed,
    /** The alerts the bot sent to Telegram chats. */
    telegramMessages: () => telegramCalls.filter((call) => call.method === "sendMessage"),
    /** Sends `/start <code>` from a private chat to the webhook, as Telegram does. */
    async telegramStart(code: string) {
      const secret = telegramCalls.find((call) => call.method === "setWebhook")?.body.secret_token;
      const response = await fetch(`${apiOrigin}/v1/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": String(secret),
        },
        body: JSON.stringify({
          update_id: 1,
          message: {
            text: `/start ${code}`,
            chat: { id: 4242, type: "private", first_name: "Anna" },
          },
        }),
      });
      if (!response.ok) throw new Error(`The webhook answered ${response.status}`);
    },
    /** A restore changes the generation. The next wake must start a fresh replay. */
    async changeGeneration() {
      await withWorkspace(owner, workspace.id, (tx) =>
        tx
          .update(workspaceTable)
          .set({ feedGeneration: sql`${workspaceTable.feedGeneration} + 1` })
          .where(eq(workspaceTable.id, workspace.id)),
      );
    },
    /** Simulate a backup that predates the last reply and the visitor's read receipts. */
    async restoreBeforeReply(seq: bigint) {
      const latest = await latestConversation();
      await withWorkspace(owner, workspace.id, async (tx) => {
        await tx.execute(sql`delete from message where workspace_id = ${workspace.id}
          and conversation_id = ${latest.id} and seq = ${seq}`);
        await tx.execute(sql`update message set read_at = null where workspace_id = ${workspace.id}
          and conversation_id = ${latest.id}`);
        await tx.execute(sql`update visitor set last_read_seq = 0 where workspace_id = ${workspace.id}
          and id = ${latest.visitorId}`);
      });
      await this.changeGeneration();
      live.wake(workspace.id, latest.visitorId);
    },
    /** Expires every image URL handed out so far, as a tab left open for an hour finds. */
    expireUploadUrls() {
      imageClockMs += 60 * 60_000;
    },
    /** For the cloud's helpers in ee/, which run the worker's passes on the same databases. */
    owner,
    workerDb,
    signals: live,
    async isDeleted(workspaceId: string) {
      const [row] = await owner
        .select({ deletedAt: workspaceTable.deletedAt })
        .from(workspaceTable)
        .where(eq(workspaceTable.id, workspaceId));
      return row === undefined || row.deletedAt !== null;
    },
    apiOrigin,
    hostOrigin,
    workspace,
    /** The emails the server sent, newest last. */
    mail: mailer.sent,
    /** The link in email number `index` to `email`, once it arrives. */
    linkTo: mailer.linkTo,
    /** A sign-in link, as `chat sign-in-link` prints it. */
    signInLink: (email: string) => signInLink(auth, email),
    /** An operator in this workspace, an owner unless `role` says otherwise, or in none. */
    async createOperator(
      email: string,
      { member = true, role = "owner" }: { member?: boolean; role?: "owner" | "member" } = {},
    ) {
      await addOperator({ owner, email, role, ...(member && { workspaceId: workspace.id }) });
    },
    /** Commits each message separately and signals once, as the next wake after lost signals does. */
    async visitorBurst(bodies: string[]) {
      const { visitorId } = await latestConversation();
      for (const body of bodies) {
        await withWorkspace(db, workspace.id, (tx) =>
          appendMessage(
            tx,
            workspace.id,
            { kind: "visitor", visitorId },
            { clientId: crypto.randomUUID(), body },
          ),
        );
      }
      live.wake(workspace.id, OPERATORS);
    },
    /** Adds conversations with one message each, from visitors in `country` when it is given. */
    async seedConversations(count: number, prefix: string, country: string | null = null) {
      for (let i = 0; i < count; i++) {
        await withWorkspace(db, workspace.id, async (tx) => {
          const [row] = await tx
            .insert(visitor)
            .values({ workspaceId: workspace.id, userId: `${prefix}-${i}`, country })
            .returning({ id: visitor.id });
          await appendMessage(
            tx,
            workspace.id,
            { kind: "visitor", visitorId: row?.id ?? "" },
            { clientId: `${prefix}-${i}`, body: `${prefix} message ${i}` },
          );
        });
      }
    },
    /** Opens tabs of the site as their beats would, each with a new contact when it has a name. */
    async openTabs(
      tabs: (Omit<
        Parameters<LiveVisitors["beat"]>[1],
        "tab" | "visitorId" | "conversationId" | "arrival"
      > & {
        name?: string;
      })[],
    ) {
      const liveVisitors = createLiveVisitors(valkey, logger);
      for (const { name, ...details } of tabs) {
        const [contact] =
          name === undefined
            ? []
            : await owner
                .insert(visitor)
                .values({ workspaceId: workspace.id, name, tokenHash: randomUUID() })
                .returning({ id: visitor.id });
        await liveVisitors.beat(workspace.id, {
          ...details,
          tab: randomUUID(),
          arrival: "entrance",
          visitorId: contact?.id ?? null,
          conversationId: null,
        });
      }
      // As the worker would within a minute, so the period's numbers count them.
      await rollUpHours(workerDb, valkey);
    },
    /** Stores past hours of the site's traffic, each `hoursAgo` from the current hour. */
    async seedSiteHours(
      hours: { hoursAgo: number; visits: number; pages?: Record<string, number> }[],
    ) {
      const current = Math.floor(Date.now() / HOUR_MS);
      await owner.insert(siteHour).values(
        hours.map(({ hoursAgo, visits, pages = {} }) => ({
          workspaceId: workspace.id,
          hour: new Date((current - hoursAgo) * HOUR_MS),
          visits,
          pageViews: visits * 2,
          peak: Math.ceil(visits / 3),
          peakAt: new Date((current - hoursAgo) * HOUR_MS + 17 * MINUTE_MS),
          pages,
          referrers: { "https://news.example.org": Math.ceil(visits / 2), "": visits },
          titles: {},
        })),
      );
    },
    async blockVisitors(count: number) {
      await owner.insert(visitor).values(
        Array.from({ length: count }, () => ({
          workspaceId: workspace.id,
          tokenHash: randomUUID(),
          blockedAt: new Date(),
        })),
      );
    },
    async unblockVisitors() {
      await owner
        .update(visitor)
        .set({ blockedAt: null })
        .where(eq(visitor.workspaceId, workspace.id));
    },
    wakeOperators: () => live.wake(workspace.id, OPERATORS),
    /**
     * A second workspace, owned by the operator with this email, who is new unless
     * `createOperator` made them. For tests of one login across workspaces.
     */
    async createSecondWorkspace(name: string, email: string) {
      const created = await createWorkspace(db, name, []);
      await owner.insert(operator).values({ name: email, email }).onConflictDoNothing();
      const [row] = await owner
        .select({ id: operator.id })
        .from(operator)
        .where(eq(operator.email, email));
      const id = row?.id ?? "";
      await owner
        .insert(workspaceMember)
        .values({ workspaceId: created.id, operatorId: id, role: "owner" });
      return { id: created.id };
    },
    async revokeSessions() {
      await owner.delete(session);
    },
    /** Suspends the workspace, or lifts it, as `chat suspend` does. */
    async suspend(suspend = true) {
      const client = new pg.Client({ connectionString: database.adminUrl() });
      await client.connect();
      try {
        await setSuspended(client, workspace.id, suspend, suspend ? "E2E" : null);
      } finally {
        await client.end();
      }
      signalSuspension(live, workspace.id, suspend);
    },
    /**
     * A key that sends directly and may send as a member, as recipe 1's setup line makes. A Full
     * access one also saves campaigns.
     */
    async sendingKey(name: string, level: "conversations" | "setup" = "conversations") {
      const token = newToken(STATIC_KEY_PREFIX, workspace.id);
      await owner.insert(apiKey).values({
        workspaceId: workspace.id,
        name,
        level,
        tokenHash: sha256Hex(token),
        replyMode: "send",
        permissions: ["send_as_member"],
        createdBy: OPERATOR,
      });
      return token;
    },
    /** Time passes for every outbound message that waits, and one worker pass moves them on. */
    async outboundTimePasses() {
      await owner
        .update(outboundMessage)
        .set({ dueAt: sql`now()` })
        .where(sql`${outboundMessage.dueAt} is not null`);
      await runDueOutbound(workerDb, db, live, 50);
    },
    /** A token the host backend would sign. */
    hostToken: (subject: string, expiresInSeconds?: number) =>
      hostToken(workspace, subject, {}, undefined, expiresInSeconds),
    async visitorCount() {
      const rows = await withWorkspace(db, workspace.id, (tx) => tx.select().from(visitor));
      return rows.length;
    },
    async visitorEmails() {
      const rows = await withWorkspace(db, workspace.id, (tx) => tx.select().from(visitor));
      return rows.map((row) => row.email);
    },
    /** Sends an operator reply to the latest conversation and wakes the visitor's stream. */
    async reply(body: string) {
      const latest = await latestConversation();
      const sent = await sendOperatorMessage(db, workspace.id, OPERATOR, latest.id, body);
      live.wake(workspace.id, latest.visitorId);
      return sent.seq;
    },
    /** Closes or reopens the latest conversation as an operator, with the line the visitor sees. */
    async setLatestStatus(status: "open" | "closed") {
      const latest = await latestConversation();
      await withWorkspace(db, workspace.id, (tx) =>
        setConversationStatus(tx, workspace.id, latest.id, status, {
          kind: "operator",
          operatorId: OPERATOR,
        }),
      );
      live.wake(workspace.id, latest.visitorId);
    },
    /** Moves the latest conversation `hours` back, with its replies `replyAfterSeconds` later. */
    async backdateLatest(hours: number, replyAfterSeconds: number) {
      await owner.execute(sql`
        WITH latest AS (
          SELECT id, now() - make_interval(hours => ${hours}::int) AS at FROM conversation
          WHERE workspace_id = ${workspace.id} ORDER BY created_at DESC LIMIT 1
        ), moved AS (
          UPDATE conversation AS c SET created_at = latest.at FROM latest WHERE c.id = latest.id
        )
        UPDATE message AS m
        SET created_at = latest.at + CASE WHEN m.author_visitor_id IS NULL
                                          THEN make_interval(secs => ${replyAfterSeconds}::int)
                                          ELSE interval '0' END
        FROM latest WHERE m.conversation_id = latest.id`);
    },
    /** A reply email's link to the latest conversation, as the worker makes one. */
    async chatLink() {
      const latest = await latestConversation();
      const token = await withWorkspace(owner, workspace.id, (tx) =>
        createChatLink(tx, workspace.id, latest.visitorId, latest.id),
      );
      return chatLinkUrl(apiOrigin, token);
    },
    async publishArticle(title: string, body: string) {
      await owner
        .insert(article)
        .values({ workspaceId: workspace.id, title, body, publishedAt: new Date() });
      forgetAppearances();
    },
    /** Changes the widget's saved settings, as an owner does in the Widget tab. */
    async setWidgetSettings(change: Partial<WidgetSettings>) {
      await owner
        .update(widgetSettings)
        .set(change)
        .where(eq(widgetSettings.workspaceId, workspace.id));
      forgetAppearances();
    },
    /** Sets how long an unread reply waits before its email, in minutes. 0 is never. */
    async setReplyEmailDelay(replyEmailDelayMinutes: 0 | 5) {
      await owner
        .update(workspaceTable)
        .set({ replyEmailDelayMinutes })
        .where(eq(workspaceTable.id, workspace.id));
    },
    /** Turns business hours on with these hours, as an owner does in Settings, or off with null. */
    async setBusinessHours(hours: BusinessHours | null) {
      await withWorkspace(owner, workspace.id, async (tx) => {
        if (hours !== null) return saveBusinessHours(tx, workspace.id, { enabled: true, ...hours });
        await tx.delete(businessHours).where(eq(businessHours.workspaceId, workspace.id));
      });
      forgetAppearances();
    },
    async closeConversations() {
      await withWorkspace(db, workspace.id, (tx) =>
        tx
          .update(conversation)
          .set({ status: "closed", snoozedAt: null, snoozedUntil: null })
          .where(eq(conversation.workspaceId, workspace.id)),
      );
    },
    stop: () => resources.disposeAsync(),
  };
}
