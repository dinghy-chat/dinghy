import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, desc, eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { SignJWT } from "jose";
import { pino } from "pino";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { pressLinkButton, signedInOperator } from "../test/operators.ts";
import { withKey as asKey, asOperator, callTool } from "../test/requests.ts";
import { readStream } from "../test/sse.ts";
import { claimDeliveries } from "./alert-queue.ts";
import { fanOutAlerts, planDelivery } from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  alertDelivery,
  apiKey,
  article,
  attachment,
  automation,
  businessHours,
  campaign,
  campaignDay,
  contactEvent,
  conversation,
  conversationLabel,
  conversationRead,
  draftChangeRequest,
  draftReply,
  emailStop,
  event,
  helpCenter,
  helpCollection,
  helpDeleted,
  helpImage,
  helpMiss,
  helpOldPage,
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importJob,
  invite,
  label,
  message,
  nativePushDevice,
  operator,
  operatorPicture,
  operatorTwoFactor,
  outboundMessage,
  pageView,
  pushSubscription,
  savedReply,
  senderAddress,
  telegramChat,
  telegramPairing,
  twoFactorRemoval,
  verification,
  visitor,
  webhook,
  webhookDelivery,
  widgetSettings,
  workspace,
  workspaceLogo,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { visitorAuthorId } from "./identity.ts";
import { createReplyAddress } from "./inbound-email.ts";
import { appendMessage } from "./messages.ts";
import { createPush } from "./push.ts";
import { localStore } from "./storage.ts";
import { createTelegramBot } from "./telegram-bot.ts";
import { createUploads } from "./uploads.ts";
import { emailStopUrl } from "./visitor-email.ts";
import { signature } from "./webhooks.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const ORIGIN = new URL(PUBLIC_URL).origin;
const SITE_A = "https://a.example.com";
const SITE_B = "https://b.example.com";
const GOOD_P256DH =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const GOOD_AUTH = "tBHItJI5svbpez7KI4CCXg";
const SENDING = {
  // Nothing listens on port 1, so any call to Shipmail would answer with a 502.
  apiBase: "http://127.0.0.1:1",
  apiKey: "sm_live_isolation",
  webhookSecret: "a-shipmail-sender-webhook-secret",
  replyTo: "support@example.com",
};
const SENDER_BODY = { address: "hello@chat.beta.example.com", name: "Not Beta" };
/** A sender address of another workspace, on the domain that SENDER_BODY asks for. */
const theirSender = (workspaceId: string, createdBy: string) => ({
  workspaceId,
  createdBy,
  address: "support@chat.beta.example.com",
  name: "Beta",
  domain: "chat.beta.example.com",
  status: "ready" as const,
  shipmailDomainId: "dom_beta",
});
const INBOUND = {
  domain: "reply.example.com",
  secret: "an-inbound-secret-of-at-least-32-characters",
  // Nothing listens on port 1, so a download from Shipmail would fail with a 500.
  shipmail: {
    apiBase: "http://127.0.0.1:1",
    apiKey: "sm_live_isolation",
    webhookSecret: "a-shipmail-webhook-secret",
    mailboxId: "mbx_replies",
  },
};
const logger = pino({ level: "silent" });
const pushKeys = { ...generateVAPIDKeys(), subject: "mailto:hello@dinghy.chat" };

let database: TestDatabase;
let owner: Database;
const uploadDirs: string[] = [];

// The live view lives in Valkey, so the beat's attacks need a real one.
const valkey = new Redis(VALKEY_URL, { lazyConnect: true });

beforeAll(async () => {
  database = await createTestDatabase();
  owner = database.connect("migrator").db;
});

afterAll(async () => {
  valkey.disconnect();
  await Promise.all([
    database.drop(),
    ...uploadDirs.map((path) => rm(path, { recursive: true, force: true })),
  ]);
});

/**
 * Every route an outside caller can reach, and the attack on it. The test below compares this list
 * with the router, so a new route fails the suite until someone writes its attack here.
 */
type Attack = (world: World) => Promise<void>;

interface VisitorWorld {
  id: string;
  token: string;
  conversationId: string;
  attachment: { url: string };
}

/** A body that invites a new email as a member. */
const invitation = () => ({ email: `invited-${randomUUID()}@example.com`, role: "member" });

interface World {
  server: App;
  a: NewWorkspace;
  b: NewWorkspace;
  anna: { id: string; email: string; cookie: string };
  bea: { id: string; email: string; cookie: string };
  /** In both workspaces, so a query that filters only by operator reaches the wrong row. */
  sam: { id: string; cookie: string };
  /** Made first, so a query with no filter that takes the first row gets this one. */
  decoy: NewWorkspace;
  one: VisitorWorld;
  two: VisitorWorld;
  other: VisitorWorld;
  inviteB: { id: string; email: string; token: string };
  /** An API key in each workspace, and a webhook in the other one. */
  keyA: { id: string; token: string };
  keyB: { id: string; token: string };
  /** A Setup key in the first workspace, which reaches the install, sites and test routes. */
  setupA: { id: string; token: string };
  /** An OAuth client, connected to each workspace by its owner. */
  oauthClientId: string;
  grantA: Grant;
  grantB: Grant;
  hookB: { id: string; secret: string; url: string };
  /** A saved reply in the other workspace. */
  replyB: { id: string; body: string };
  /** A published help article in the other workspace. */
  articleB: { id: string; title: string };
  /** A label in each workspace. */
  labelA: { id: string; name: string };
  labelB: { id: string; name: string };
  /** An outbound message for visitor two, in the first workspace, and one in the other. */
  outboundTwo: { id: string };
  outboundB: { id: string };
  /** A live campaign in the other workspace. */
  campaignB: { id: string; key: string };
  /** A running import and its history in the other workspace, and the file's signed address. */
  importB: ImportedB;
  /** Strings that belong to someone else, for each kind of caller. */
  secrets: { two: string; b: string };
  widget(
    key: string,
    method: string,
    path: string,
    token: string | null,
    origin: string,
    body?: unknown,
  ): Promise<Response>;
  operator(as: { cookie: string }, method: string, path: string, body?: unknown): Promise<Response>;
  /** A request with an API key, as a script sends it: a bearer header and no Origin. */
  withKey(token: string, method: string, path: string, body?: unknown): Promise<Response>;
}

const inWorkspace = (id: string, path = "") => `/v1/operator/workspaces/${id}${path}`;

interface ImportedB {
  jobId: string;
  contactId: string;
  conversationId: string;
  fileUrl: string;
  secret: string;
}

/** History in the other workspace, written straight to the database, that matches visitor one. */
async function importIn(
  b: NewWorkspace,
  createdBy: string,
  one: VisitorWorld,
  fileUrl: (workspaceId: string, fileId: string) => string,
): Promise<ImportedB> {
  const scope = { workspaceId: b.id, source: "crisp", sourceAccount: randomUUID() };
  const email = `shared-${randomUUID()}@example.com`;
  const userId = `shared-${randomUUID()}`;
  const secret = "their imported secret";
  await owner.update(visitor).set({ email }).where(eq(visitor.id, one.id));
  const [job] = await owner
    .insert(importJob)
    .values({
      ...scope,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: true },
      secret: Buffer.from("sealed"),
      createdBy,
    })
    .returning();
  const [contact] = await owner
    .insert(importedContact)
    .values({ ...scope, sourceId: "c", email, name: secret, appUserId: userId })
    .returning();
  const [conversation] = await owner
    .insert(importedConversation)
    .values({
      ...scope,
      sourceId: "s",
      contactId: contact?.id ?? "",
      subject: secret,
      labels: [],
      startedAt: new Date(),
    })
    .returning();
  const [said] = await owner
    .insert(importedMessage)
    .values({
      ...scope,
      sourceId: "m",
      conversationId: conversation?.id ?? "",
      position: 1,
      side: "visitor",
      body: secret,
      note: false,
      createdAt: new Date(),
    })
    .returning();
  const [file] = await owner
    .insert(importedFile)
    .values({
      ...scope,
      sourceId: "f",
      messageId: said?.id ?? "",
      name: "secret.pdf",
      contentType: "application/octet-stream",
      byteSize: 6,
      storageKey: `${b.id}/import-${randomUUID()}`,
    })
    .returning();
  return {
    jobId: job?.id ?? "",
    contactId: contact?.id ?? "",
    conversationId: conversation?.id ?? "",
    fileUrl: fileUrl(b.id, file?.id ?? ""),
    secret,
  };
}

const importJobRow = (id: string) => owner.select().from(importJob).where(eq(importJob.id, id));
const importedContactRow = (id: string) =>
  owner.select().from(importedContact).where(eq(importedContact.id, id));

/**
 * Sends a request on the other workspace's row under each workspace's path, and checks that both
 * answer 404 and that `read` finds the row as it was.
 */
async function refusedInBoth(
  { operator, anna, a, b }: World,
  method: string,
  path: string,
  read: () => Promise<unknown>,
  body?: unknown,
) {
  const before = await read();
  for (const space of [a.id, b.id]) {
    expect((await operator(anna, method, inWorkspace(space, path), body)).status).toBe(404);
  }
  expect(await read()).toEqual(before);
}

const savedReplyRow = (id: string) => owner.select().from(savedReply).where(eq(savedReply.id, id));
const outboundRow = (id: string) =>
  owner.select().from(outboundMessage).where(eq(outboundMessage.id, id));
/** A widget request about another visitor's outbound message. */
const outboundPath = (id: string, action: string) => `outbound-messages/${id}/${action}`;
const labelRow = (id: string) => owner.select().from(label).where(eq(label.id, id));
const webhookRow = (id: string) => owner.select().from(webhook).where(eq(webhook.id, id));
const conversationById = async (id: string) =>
  (await owner.select().from(conversation).where(eq(conversation.id, id)))[0];
const pairingOf = (operatorId: string) =>
  owner.select().from(telegramPairing).where(eq(telegramPairing.operatorId, operatorId));
const memberOf = async (workspaceId: string, operatorId: string) =>
  (
    await owner
      .select()
      .from(workspaceMember)
      .where(
        and(
          eq(workspaceMember.workspaceId, workspaceId),
          eq(workspaceMember.operatorId, operatorId),
        ),
      )
  )[0];

async function okText(response: Response) {
  expect(response.status).toBe(200);
  return response.text();
}

/** A draft by the key, waiting in the conversation, written straight to the database. */
async function draftIn(workspaceId: string, conversationId: string, apiKeyId: string) {
  const [row] = await owner
    .insert(draftReply)
    .values({ workspaceId, conversationId, apiKeyId, clientId: randomUUID(), body: "a draft" })
    .returning({ id: draftReply.id });
  return row?.id ?? "";
}

interface Grant {
  clientId: string;
  access: string;
  refresh: string;
}

/** Registers an OAuth client. A world registers one, so the hourly limit per address holds. */
const registerClient = async (server: App) => {
  const registered = await server.request("/v1/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Agent", redirect_uris: ["http://127.0.0.1/cb"] }),
  });
  return ((await registered.json()) as { client_id: string }).client_id;
};

/** The consent page's query for the client, with a new PKCE pair. */
const authorizeQuery = (clientId: string) => {
  const verifier = randomUUID() + randomUUID();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1/cb",
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return { verifier, query };
};

/** A request to an OAuth endpoint, which takes a form. */
const oauthForm = (server: App, path: string, form: Record<string, string>) =>
  server.request(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

const png = () =>
  sharp({ create: { width: 2, height: 2, channels: 3, background: "#123456" } })
    .png()
    .toBuffer();

/** Sets a workspace's logo straight in the table, with bytes that name the workspace. */
const plantLogo = (workspaceId: string) =>
  owner
    .insert(workspaceLogo)
    .values({ workspaceId, data: Buffer.from(`logo of ${workspaceId}`) })
    .onConflictDoNothing();

const logoOf = async (workspaceId: string) =>
  (await owner.select().from(workspaceLogo).where(eq(workspaceLogo.workspaceId, workspaceId)))[0];

const widgetSettingsOf = async (workspaceId: string) =>
  (await owner.select().from(widgetSettings).where(eq(widgetSettings.workspaceId, workspaceId)))[0];

const pictureOf = async (operatorId: string) =>
  (await owner.select().from(operatorPicture).where(eq(operatorPicture.operatorId, operatorId)))[0];

/** The account's waiting removal request, made first if it has none. */
async function waitingRemovalOf(operatorId: string) {
  await owner
    .insert(twoFactorRemoval)
    .values({
      operatorId,
      completesAt: new Date(Date.now() + 60_000),
      cancelTokenHash: `hash of ${operatorId}`,
    })
    .onConflictDoNothing();
  return owner.select().from(twoFactorRemoval).where(eq(twoFactorRemoval.operatorId, operatorId));
}

/**
 * Bea's two-step setup, started but never confirmed, so her session keeps working for the other
 * attacks. Made on first use.
 */
async function pendingSetupOf(operatorId: string) {
  await owner
    .insert(operatorTwoFactor)
    .values({ operatorId, secret: Buffer.from(`setup of ${operatorId}`) })
    .onConflictDoNothing();
  const [row] = await owner
    .select()
    .from(operatorTwoFactor)
    .where(eq(operatorTwoFactor.operatorId, operatorId));
  return row;
}

/** A conversation's first message, read past row-level security. */
const firstMessageOf = async (conversationId: string) => {
  const [row] = await owner
    .select()
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(message.seq)
    .limit(1);
  if (row === undefined) throw new Error("The conversation has no message");
  return row;
};

/** Another workspace's message, through this workspace's path and through the other's. */
const crossedMessagePaths = (mine: string, theirs: string, conversationId: string, id: string) => [
  inWorkspace(mine, `/conversations/${conversationId}/messages/${id}`),
  inWorkspace(theirs, `/conversations/${conversationId}/messages/${id}`),
];

/** A campaign's definition for the attacks, with this key. */
const campaignDefinition = (key: string, body = "A campaign's secret") => ({
  key,
  name: `Campaign ${key}`,
  trigger: { type: "api" },
  message: { body },
  presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
});

const campaignRow = (id: string) => owner.select().from(campaign).where(eq(campaign.id, id));
const campaignMessagesOf = (id: string) =>
  owner.select().from(outboundMessage).where(eq(outboundMessage.campaignId, id));

/** The other workspace's campaign, by ID and by key, refused through both workspaces' paths. */
async function campaignRefusedInBoth(
  world: World,
  method: string,
  tail: string,
  read: () => Promise<unknown>,
  body?: unknown,
) {
  const { campaignB } = world;
  for (const ref of [campaignB.id, `by-key/${campaignB.key}`]) {
    await refusedInBoth(world, method, `/campaigns/${ref}${tail}`, read, body);
  }
}

/** Each spelling of a route on one campaign, by ID and by key. */
const byIdAndKey = (method: string, tail: string, attack: Attack) => ({
  [`${method} /v1/operator/workspaces/:workspaceId/campaigns/:ref${tail}`]: attack,
  [`${method} /v1/operator/workspaces/:workspaceId/campaigns/by-key/:ref${tail}`]: attack,
});

const CAMPAIGN_ATTACKS: Record<string, Attack> = {
  "GET /v1/operator/workspaces/:workspaceId/campaigns": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, campaignB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/campaigns"))).status).toBe(404);
    const own = await withKey(keyA.token, "GET", inWorkspace(a.id, "/campaigns"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(campaignB.id);
  },
  "POST /v1/operator/workspaces/:workspaceId/campaigns": async (world) => {
    const { operator: as, withKey, anna, b, setupA } = world;
    const body = campaignDefinition("crossing");
    expect((await as(anna, "POST", inWorkspace(b.id, "/campaigns"), body)).status).toBe(404);
    expect(
      (await withKey(setupA.token, "POST", inWorkspace(b.id, "/campaigns"), body)).status,
    ).toBe(404);
    const crossed = await owner.select().from(campaign).where(eq(campaign.key, "crossing"));
    expect(crossed).toEqual([]);
  },
  "PUT /v1/operator/workspaces/:workspaceId/campaigns/by-key/:ref": async (world) => {
    const { operator: as, anna, a, b, campaignB } = world;
    const before = await campaignRow(campaignB.id);
    const body = campaignDefinition(campaignB.key, "Overwritten");
    const path = `/campaigns/by-key/${campaignB.key}`;
    expect((await as(anna, "PUT", inWorkspace(b.id, path), body)).status).toBe(404);
    const ownKey = `${campaignB.key}-here`;
    const own = inWorkspace(a.id, `/campaigns/by-key/${ownKey}`);
    expect((await as(anna, "PUT", own, { ...body, key: ownKey })).status).toBe(201);
    expect(await campaignRow(campaignB.id)).toEqual(before);
  },
  "POST /v1/operator/workspaces/:workspaceId/campaigns/estimate": async (world) => {
    const { operator: as, anna, a, b, other } = world;
    const audience = { field: "userId", op: "eq", value: other.id };
    expect(
      (await as(anna, "POST", inWorkspace(b.id, "/campaigns/estimate"), { audience })).status,
    ).toBe(404);
    // Every contact here, and none of the other workspace's.
    const everyone = await as(anna, "POST", inWorkspace(a.id, "/campaigns/estimate"), {});
    const { matching } = (await everyone.json()) as { matching: { count: number } };
    const [{ count } = { count: 0 }] = await owner
      .select({ count: sql<number>`count(*)::int` })
      .from(visitor)
      .where(and(eq(visitor.workspaceId, a.id), eq(visitor.isTest, false)));
    expect(matching.count).toBe(count);
  },
  "GET /v1/operator/workspaces/:workspaceId/campaign-settings": async (world) => {
    const { operator: as, anna, b } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/campaign-settings"))).status).toBe(404);
  },
  "PUT /v1/operator/workspaces/:workspaceId/campaign-settings": async (world) => {
    const { operator: as, anna, a, b } = world;
    const theirs = async () =>
      (await owner.select().from(workspace).where(eq(workspace.id, b.id)))[0]?.campaignGapHours;
    const before = await theirs();
    const body = { paused: false, gapHours: 3 };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/campaign-settings"), body)).status).toBe(404);
    expect((await as(anna, "PUT", inWorkspace(a.id, "/campaign-settings"), body)).status).toBe(200);
    expect(await theirs()).toBe(before);
  },
  ...byIdAndKey("GET", "", (world) =>
    campaignRefusedInBoth(world, "GET", "", () => campaignRow(world.campaignB.id)),
  ),
  ...byIdAndKey("DELETE", "", (world) =>
    campaignRefusedInBoth(world, "DELETE", "", () => campaignRow(world.campaignB.id)),
  ),
  "PUT /v1/operator/workspaces/:workspaceId/pinned-details": async (world) => {
    const { operator: as, anna, a, b } = world;
    const theirs = async () =>
      (await owner.select().from(workspace).where(eq(workspace.id, b.id)))[0]?.pinnedDetails;
    const body = { name: "plan", pinned: true };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/pinned-details"), body)).status).toBe(404);
    expect((await as(anna, "PUT", inWorkspace(a.id, "/pinned-details"), body)).status).toBe(200);
    expect(await theirs()).toEqual([]);
  },
  "GET /v1/operator/workspaces/:workspaceId/contact-fields": async (world) => {
    const { operator: as, anna, a, b, other } = world;
    const name = `theirs.${randomUUID()}`;
    const now = new Date();
    await owner
      .insert(contactEvent)
      .values({ workspaceId: b.id, visitorId: other.id, name, firstAt: now, lastAt: now });
    expect((await as(anna, "GET", inWorkspace(b.id, "/contact-fields"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/contact-fields"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(name);
  },
  ...byIdAndKey("PATCH", "", (world) =>
    campaignRefusedInBoth(world, "PATCH", "", () => campaignRow(world.campaignB.id), {
      name: "Renamed across",
    }),
  ),
  ...Object.assign(
    {},
    ...["pause", "resume", "end"].map((action) =>
      byIdAndKey("POST", `/${action}`, (world) =>
        campaignRefusedInBoth(world, "POST", `/${action}`, () => campaignRow(world.campaignB.id)),
      ),
    ),
  ),
  ...byIdAndKey("GET", "/results", (world) =>
    campaignRefusedInBoth(world, "GET", "/results", () => campaignRow(world.campaignB.id)),
  ),
  ...byIdAndKey("POST", "/send", async (world) => {
    const { withKey, a, keyA, campaignB, one } = world;
    const body = { clientId: randomUUID(), visitor: { id: one.id } };
    await campaignRefusedInBoth(
      world,
      "POST",
      "/send",
      () => campaignMessagesOf(campaignB.id),
      body,
    );
    const path = inWorkspace(a.id, `/campaigns/${campaignB.id}/send`);
    expect((await withKey(keyA.token, "POST", path, body)).status).toBe(404);
  }),
  ...byIdAndKey("POST", "/test", (world) =>
    campaignRefusedInBoth(world, "POST", "/test", () => campaignMessagesOf(world.campaignB.id)),
  ),
  "POST /v1/operator/workspaces/:workspaceId/track": async (world) => {
    const { withKey, a, b, keyA, other } = world;
    const theirs = () =>
      owner.select().from(contactEvent).where(eq(contactEvent.workspaceId, b.id));
    const before = await theirs();
    const body = { visitor: { id: other.id }, name: "crossing" };
    expect((await withKey(keyA.token, "POST", inWorkspace(b.id, "/track"), body)).status).toBe(404);
    // Another workspace's visitor is nobody here.
    expect((await withKey(keyA.token, "POST", inWorkspace(a.id, "/track"), body)).status).toBe(404);
    expect(await theirs()).toEqual(before);
  },
  ...Object.fromEntries(
    (
      [
        ["show", {}],
        ["read", {}],
        ["press", { button: 0 }],
      ] as const
    ).map(([action, body]) => [
      `POST /v1/widget/:key/campaigns/:id/${action}`,
      async ({ widget, a, b, one, campaignB }: World) => {
        const theirs = () =>
          owner.select().from(campaignDay).where(eq(campaignDay.campaignId, campaignB.id));
        const before = await theirs();
        const path = `campaigns/${campaignB.id}/${action}`;
        // Another workspace's campaign is nothing here, with a token or without one.
        expect((await widget(a.publicKey, "POST", path, one.token, SITE_A, body)).status).toBe(404);
        expect((await widget(a.publicKey, "POST", path, null, SITE_A, body)).status).toBe(404);
        // Its own workspace's widget, from a site it does not allow.
        expect((await widget(b.publicKey, "POST", path, null, SITE_A, body)).status).toBe(403);
        expect(await theirs()).toEqual(before);
      },
    ]),
  ),
};

/** Runs against a route as the one caller that must be refused or see only its own data. */
const IMPORT_ATTACKS: Record<string, Attack> = {
  "GET /v1/operator/workspaces/:workspaceId/imports": async ({
    operator: as,
    anna,
    a,
    b,
    importB,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/imports"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/imports"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(importB.jobId);
  },
  "POST /v1/operator/workspaces/:workspaceId/imports/check": async ({ operator: as, anna, b }) => {
    const body = { source: "csv", credential: { contacts: "email\na@b.co" } };
    expect((await as(anna, "POST", inWorkspace(b.id, "/imports/check"), body)).status).toBe(404);
  },
  "POST /v1/operator/workspaces/:workspaceId/imports": async ({ operator: as, anna, b }) => {
    const jobs = () => owner.select().from(importJob).where(eq(importJob.workspaceId, b.id));
    const before = await jobs();
    const body = {
      source: "csv",
      credential: { contacts: "email\na@b.co" },
      bring: ["contacts"],
      appUserIdsConfirmed: false,
    };
    expect((await as(anna, "POST", inWorkspace(b.id, "/imports"), body)).status).toBe(404);
    expect(await jobs()).toEqual(before);
  },
  "GET /v1/operator/workspaces/:workspaceId/imports/:importId": async (world) => {
    const id = world.importB.jobId;
    await refusedInBoth(world, "GET", `/imports/${id}`, () => importJobRow(id));
  },
  "POST /v1/operator/workspaces/:workspaceId/imports/:importId/cancel": async (world) => {
    const id = world.importB.jobId;
    await refusedInBoth(world, "POST", `/imports/${id}/cancel`, () => importJobRow(id));
  },
  "GET /v1/operator/workspaces/:workspaceId/contacts/:visitorId/imported": async (world) => {
    const { operator: as, anna, a, b, one, other, importB } = world;
    const own = await as(anna, "GET", inWorkspace(a.id, `/contacts/${one.id}/imported`));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(importB.secret);
    for (const space of [a.id, b.id]) {
      const path = inWorkspace(space, `/contacts/${other.id}/imported`);
      expect((await as(anna, "GET", path)).status).toBe(404);
    }
  },
  "GET /v1/operator/workspaces/:workspaceId/imported-contacts": async (world) => {
    const { operator: as, anna, a, b, importB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/imported-contacts"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/imported-contacts"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(importB.secret);
  },
  "GET /v1/operator/workspaces/:workspaceId/imported-contacts/:importedContactId": async (
    world,
  ) => {
    const id = world.importB.contactId;
    await refusedInBoth(world, "GET", `/imported-contacts/${id}`, () => importedContactRow(id));
  },
  "DELETE /v1/operator/workspaces/:workspaceId/imported-contacts/:importedContactId": async (
    world,
  ) => {
    const id = world.importB.contactId;
    await refusedInBoth(world, "DELETE", `/imported-contacts/${id}`, () => importedContactRow(id));
  },
  "GET /v1/operator/workspaces/:workspaceId/imported-conversations/:importedConversationId": async (
    world,
  ) => {
    const id = world.importB.conversationId;
    await refusedInBoth(world, "GET", `/imported-conversations/${id}`, () =>
      owner.select().from(importedConversation).where(eq(importedConversation.id, id)),
    );
  },
  "GET /v1/imported-files/:workspaceId/:fileId": async ({ server, a, b, importB }) => {
    const signed = new URL(importB.fileUrl);
    const moved = `${signed.pathname.replace(b.id, a.id)}${signed.search}`;
    expect((await server.request(moved)).status).toBe(404);
    const asAttachment = `${signed.pathname.replace("/v1/imported-files/", "/v1/files/")}${signed.search}`;
    expect((await server.request(asAttachment)).status).toBe(404);
  },
};

const articleRow = (id: string) => owner.select().from(article).where(eq(article.id, id));

/** A help center in the other workspace, with a secret in each of its tables. */
async function helpCenterIn(b: NewWorkspace) {
  const mine = { workspaceId: b.id };
  const id = randomUUID();
  await owner
    .insert(helpCenter)
    .values({ ...mine, slug: `b-${id.slice(0, 8)}`, name: "their help secret", isPublic: true })
    .onConflictDoNothing();
  await owner.insert(helpCollection).values({ ...mine, id, name: "their help secret" });
  await owner.insert(helpImage).values({
    ...mine,
    id,
    storageKey: `${b.id}/help-${id}`,
    contentType: "image/webp",
    byteSize: 6,
    width: 1,
    height: 1,
  });
  await owner.insert(helpMiss).values({ ...mine, locale: "en", query: `their help secret ${id}` });
  await owner.insert(helpOldPage).values({
    ...mine,
    path: `/${id}`,
    title: "their help secret",
    problems: ["text"],
    checkedAt: new Date(),
  });
  await owner
    .insert(helpDeleted)
    .values({ ...mine, sourceId: `crisp:their:${id}`, path: "/their-help-secret/" });
  const read = async () => ({
    center: await owner.select().from(helpCenter).where(eq(helpCenter.workspaceId, b.id)),
    categories: await owner
      .select()
      .from(helpCollection)
      .where(eq(helpCollection.workspaceId, b.id))
      .orderBy(helpCollection.id),
    images: await owner.select().from(helpImage).where(eq(helpImage.workspaceId, b.id)),
    pages: await owner
      .select()
      .from(helpOldPage)
      .where(eq(helpOldPage.workspaceId, b.id))
      .orderBy(helpOldPage.path),
    deleted: await owner
      .select()
      .from(helpDeleted)
      .where(eq(helpDeleted.workspaceId, b.id))
      .orderBy(helpDeleted.sourceId),
  });
  return { id, read };
}

/** Reads a list of the help center: refused in the other workspace, and without its rows in this one. */
const helpListAttack =
  (path: string): Attack =>
  async ({ operator: as, withKey, anna, a, b, keyA }) => {
    await helpCenterIn(b);
    expect((await as(anna, "GET", inWorkspace(b.id, path))).status).toBe(404);
    expect((await withKey(keyA.token, "GET", inWorkspace(b.id, path))).ok).toBe(false);
    const own = await as(anna, "GET", inWorkspace(a.id, path));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain("their help secret");
  };
/** Writes to the other workspace's help center, which must stay as it was. */
const helpWriteAttack =
  (method: string, path: string, body?: unknown): Attack =>
  async ({ operator: as, anna, b }) => {
    const { read } = await helpCenterIn(b);
    const before = await read();
    expect((await as(anna, method, inWorkspace(b.id, path), body)).status).toBe(404);
    expect(await read()).toEqual(before);
  };

const HELP_CENTER = "/v1/operator/workspaces/:workspaceId/help-center";
const HELP_ATTACKS: Record<string, Attack> = {
  [`GET ${HELP_CENTER}`]: helpListAttack("/help-center"),
  [`GET ${HELP_CENTER}/searches`]: helpListAttack("/help-center/searches"),
  [`GET ${HELP_CENTER}/old-pages`]: helpListAttack("/help-center/old-pages"),
  [`GET ${HELP_CENTER}/preview`]: helpListAttack("/help-center/preview"),
  [`GET ${HELP_CENTER}/articles/:articleId/images`]: async (world) => {
    const { articleB } = world;
    await refusedInBoth(world, "GET", `/help-center/articles/${articleB.id}/images`, () =>
      articleRow(articleB.id),
    );
  },
  [`PATCH ${HELP_CENTER}`]: helpWriteAttack("PATCH", "/help-center", { name: "Crossed" }),
  [`POST ${HELP_CENTER}/categories`]: helpWriteAttack("POST", "/help-center/categories", {
    name: "Crossed",
    locale: "en",
  }),
  [`POST ${HELP_CENTER}/domain/check`]: helpWriteAttack("POST", "/help-center/domain/check"),
  [`POST ${HELP_CENTER}/old-pages/check`]: helpWriteAttack("POST", "/help-center/old-pages/check"),
  [`POST ${HELP_CENTER}/images`]: helpWriteAttack("POST", "/help-center/images"),
  [`PATCH ${HELP_CENTER}/categories/:categoryId`]: async (world) => {
    const { id, read } = await helpCenterIn(world.b);
    await refusedInBoth(world, "PATCH", `/help-center/categories/${id}`, read, { name: "Crossed" });
  },
  [`DELETE ${HELP_CENTER}/categories/:categoryId`]: async (world) => {
    const { id, read } = await helpCenterIn(world.b);
    await refusedInBoth(world, "DELETE", `/help-center/categories/${id}`, read);
  },
  [`PUT ${HELP_CENTER}/order`]: async ({ operator: as, anna, a, b }) => {
    const { id, read } = await helpCenterIn(b);
    const before = await read();
    const body = { kind: "categories", ids: [randomUUID(), id] };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/help-center/order"), body)).status).toBe(404);
    await as(anna, "PUT", inWorkspace(a.id, "/help-center/order"), body);
    expect(await read()).toEqual(before);
  },
  "GET /v1/widget/:key/article-images/:imageId": async ({ widget, a, b }) => {
    // Anyone may read an image, with the key of the workspace that has it.
    const { id } = await helpCenterIn(b);
    const path = `article-images/${id}`;
    expect((await widget(a.publicKey, "GET", path, null, SITE_A)).status).toBe(404);
  },
};

/** The routes of help articles, automations, the email address, the history and the update check. */
const SUPPORT_ATTACKS: Record<string, Attack> = {
  "GET /v1/operator/workspaces/:workspaceId/articles": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, articleB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/articles"))).status).toBe(404);
    expect((await withKey(keyA.token, "GET", inWorkspace(b.id, "/articles"))).status).toBe(404);
    for (const query of ["", "?q=secret"]) {
      const own = await as(anna, "GET", inWorkspace(a.id, `/articles${query}`));
      expect(own.status).toBe(200);
      expect(await own.text()).not.toContain(articleB.title);
    }
  },
  "POST /v1/operator/workspaces/:workspaceId/articles": async ({ operator: as, anna, b }) => {
    const body = { title: "Crossing", body: "planted across", isPublished: true };
    expect((await as(anna, "POST", inWorkspace(b.id, "/articles"), body)).status).toBe(404);
    const rows = await owner.select().from(article).where(eq(article.workspaceId, b.id));
    expect(rows.map((row) => row.title)).not.toContain("Crossing");
  },
  "GET /v1/operator/workspaces/:workspaceId/articles/:articleId": async (world) => {
    const { articleB } = world;
    await refusedInBoth(world, "GET", `/articles/${articleB.id}`, () => articleRow(articleB.id));
  },
  "PATCH /v1/operator/workspaces/:workspaceId/articles/:articleId": async (world) => {
    const { articleB } = world;
    await refusedInBoth(world, "PATCH", `/articles/${articleB.id}`, () => articleRow(articleB.id), {
      title: "changed across",
    });
  },
  "DELETE /v1/operator/workspaces/:workspaceId/articles/:articleId": async (world) => {
    const { articleB } = world;
    await refusedInBoth(world, "DELETE", `/articles/${articleB.id}`, () => articleRow(articleB.id));
  },
  "GET /v1/widget/:key/articles": async ({ widget, a, b, articleB }) => {
    // The articles are public on the sites of their own workspace, and nowhere else.
    expect((await widget(b.publicKey, "GET", "articles", null, SITE_A)).status).toBe(403);
    for (const query of ["", "?q=secret"]) {
      const own = await widget(a.publicKey, "GET", `articles${query}`, null, SITE_A);
      expect(own.status).toBe(200);
      expect(await own.text()).not.toContain(articleB.title);
    }
  },
  "GET /v1/widget/:key/articles/:id": async ({ widget, a, articleB }) => {
    const path = `articles/${articleB.id}`;
    expect((await widget(a.publicKey, "GET", path, null, SITE_A)).status).toBe(404);
  },
  "POST /v1/widget/:key/ratings": async ({ widget, a, b, one, two }) => {
    const [line] = await owner
      .select({ id: message.id, metadata: message.metadata })
      .from(message)
      .where(eq(message.conversationId, two.conversationId))
      .limit(1);
    const body = { messageId: line?.id, rating: "bad" };
    expect((await widget(a.publicKey, "POST", "ratings", one.token, SITE_A, body)).status).toBe(
      404,
    );
    expect((await widget(b.publicKey, "POST", "ratings", one.token, SITE_B, body)).status).toBe(
      401,
    );
    const [after] = await owner
      .select({ metadata: message.metadata })
      .from(message)
      .where(eq(message.id, line?.id ?? ""));
    expect(after?.metadata).toEqual(line?.metadata);
  },
  "GET /v1/operator/workspaces/:workspaceId/automations": async (world) => {
    const { operator: as, anna, a, b } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/automations"))).status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(a.id, "/automations"))).status).toBe(200);
  },
  "PUT /v1/operator/workspaces/:workspaceId/automations": async (world) => {
    const { operator: as, anna, a, b, labelB } = world;
    const body = {
      assignInTurn: false,
      waitAlertMinutes: null,
      pageLabels: [{ page: "*", labelId: labelB.id }],
    };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/automations"), body)).status).toBe(404);
    expect(await owner.select().from(automation).where(eq(automation.workspaceId, b.id))).toEqual(
      [],
    );
    // Another workspace's label is no label here, so its page is left out.
    const own = await as(anna, "PUT", inWorkspace(a.id, "/automations"), body);
    expect(await own.json()).toMatchObject({ pageLabels: [] });
  },
  "GET /v1/operator/workspaces/:workspaceId/email-inbox": async (world) => {
    const { operator: as, anna, a, b } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/email-inbox"))).status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(a.id, "/email-inbox"))).status).toBe(200);
  },
  ...Object.fromEntries(
    ["POST", "DELETE"].map((method): [string, Attack] => [
      `${method} /v1/operator/workspaces/:workspaceId/email-inbox`,
      async ({ operator: as, anna, b }) => {
        const token = async () =>
          (
            await owner
              .select({ token: workspace.emailInboxToken })
              .from(workspace)
              .where(eq(workspace.id, b.id))
          )[0]?.token;
        await owner
          .update(workspace)
          .set({ emailInboxToken: "their-address" })
          .where(eq(workspace.id, b.id));
        expect((await as(anna, method, inWorkspace(b.id, "/email-inbox"))).status).toBe(404);
        expect(await token()).toBe("their-address");
      },
    ]),
  ),
  "GET /v1/operator/workspaces/:workspaceId/sender-address": async (world) => {
    const { operator: as, anna, a, b } = world;
    await owner.insert(senderAddress).values(theirSender(b.id, world.bea.id));
    expect((await as(anna, "GET", inWorkspace(b.id, "/sender-address"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/sender-address"));
    expect(await own.json()).toMatchObject({ sender: null });
    await owner.delete(senderAddress);
  },
  ...Object.fromEntries(
    (
      [
        ["POST", ""],
        ["DELETE", ""],
        ["POST", "/check"],
        ["POST", "/test"],
      ] as const
    ).map(([method, path]): [string, Attack] => [
      `${method} /v1/operator/workspaces/:workspaceId/sender-address${path}`,
      async ({ operator: as, anna, a, b, bea }) => {
        const theirs = theirSender(b.id, bea.id);
        await owner.insert(senderAddress).values(theirs);
        const body = path === "" && method === "POST" ? SENDER_BODY : undefined;
        const url = `/sender-address${path}`;
        expect((await as(anna, method, inWorkspace(b.id, url), body)).status).toBe(404);
        // In the attacker's own workspace, nothing reaches the other's address or its domain.
        await as(anna, method, inWorkspace(a.id, url), body);
        expect(await owner.select().from(senderAddress)).toMatchObject([theirs]);
        await owner.delete(senderAddress);
      },
    ]),
  ),
  "GET /v1/operator/workspaces/:workspaceId/audit": async (world) => {
    const { operator: as, anna, a, b, inviteB, hookB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/audit"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/audit"));
    expect(own.status).toBe(200);
    const text = await own.text();
    expect(text).not.toContain(inviteB.email);
    expect(text).not.toContain(new URL(hookB.url).host);
  },
  "GET /v1/operator/workspaces/:workspaceId/telemetry": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/telemetry?preview=true"))).status).toBe(404);
  },
  "POST /v1/operator/workspaces/:workspaceId/telemetry": async ({ operator: as, anna, b }) => {
    expect(
      (await as(anna, "POST", inWorkspace(b.id, "/telemetry"), { enabled: true })).status,
    ).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/update": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/update"))).status).toBe(404);
  },
};

const ATTACKS: Record<string, Attack> = {
  ...HELP_ATTACKS,
  ...SUPPORT_ATTACKS,
  ...CAMPAIGN_ATTACKS,
  ...IMPORT_ATTACKS,
  "GET /v1/meta": async ({ server, secrets }) => {
    const text = await okText(await server.request("/v1/meta"));
    expect(text).not.toContain(secrets.b);
    expect(text).not.toContain(secrets.two);
  },

  "GET /v1/openapi.json": async ({ server, a, secrets }) => {
    const text = await okText(await server.request("/v1/openapi.json"));
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(secrets.b);
  },

  // ---- A visitor against another visitor, and against another workspace.
  "POST /v1/widget/:key/visitors": async ({ widget, a, b }) => {
    // A site allowed for one workspace cannot start a visitor in the other.
    expect((await widget(b.publicKey, "POST", "visitors", null, SITE_A)).status).toBe(403);
    expect((await widget(a.publicKey, "POST", "visitors", null, SITE_B)).status).toBe(403);
  },
  "GET /v1/widget/:key/messages": async ({ widget, a, b, one, other, secrets }) => {
    const own = await widget(a.publicKey, "GET", "messages", one.token, SITE_A);
    expect(own.status).toBe(200);
    const text = await own.text();
    expect(text).toContain("written by one");
    expect(text).not.toContain(secrets.two);
    expect(text).not.toContain(secrets.b);
    expect((await widget(b.publicKey, "GET", "messages", one.token, SITE_B)).status).toBe(401);
    expect((await widget(a.publicKey, "GET", "messages", other.token, SITE_A)).status).toBe(401);
  },
  "GET /v1/widget/:key/messages/older": async ({ widget, a, b, one, other, secrets }) => {
    const path = "messages/older?before=999999999999999999";
    const own = await widget(a.publicKey, "GET", path, one.token, SITE_A);
    expect(own.status).toBe(200);
    const text = await own.text();
    expect(text).toContain("written by one");
    expect(text).not.toContain(secrets.two);
    expect(text).not.toContain(secrets.b);
    expect((await widget(b.publicKey, "GET", path, one.token, SITE_B)).status).toBe(401);
    expect((await widget(a.publicKey, "GET", path, other.token, SITE_A)).status).toBe(401);
  },
  "POST /v1/widget/:key/messages": async ({ widget, b, one }) => {
    const body = { clientId: randomUUID(), body: "crossing over" };
    expect((await widget(b.publicKey, "POST", "messages", one.token, SITE_B, body)).status).toBe(
      401,
    );
    const rows = await owner.select().from(message).where(eq(message.body, "crossing over"));
    expect(rows).toEqual([]);
  },
  "GET /v1/widget/:key/stream": async ({ widget, a, b, one, secrets }) => {
    for (const path of ["stream", "stream?newest=true"]) {
      const own = await widget(a.publicKey, "GET", path, one.token, SITE_A);
      expect(own.status).toBe(200);
      const text = await readStream(own);
      expect(text).toContain("written by one");
      expect(text).not.toContain(secrets.two);
      expect(text).not.toContain(secrets.b);
    }
    expect((await widget(b.publicKey, "GET", "stream", one.token, SITE_B)).status).toBe(401);
  },
  "POST /v1/widget/:key/uploads": async ({ server, b, one }) => {
    const before = await owner.select().from(attachment).where(eq(attachment.workspaceId, b.id));
    const response = await server.request(`/v1/widget/${b.publicKey}/uploads?clientId=x1`, {
      method: "POST",
      headers: {
        origin: SITE_B,
        authorization: `Bearer ${one.token}`,
        "content-type": "image/png",
      },
      body: await png(),
    });
    expect(response.status).toBe(401);
    const after = await owner.select().from(attachment).where(eq(attachment.workspaceId, b.id));
    expect(after).toHaveLength(before.length);
  },
  "POST /v1/widget/:key/read": async ({ widget, a, b, one, two }) => {
    const position = async (id: string) =>
      (await owner.select().from(visitor).where(eq(visitor.id, id)))[0]?.lastReadSeq;
    const before = await position(two.id);
    expect(
      (await widget(a.publicKey, "POST", "read", one.token, SITE_A, { seq: "999999" })).status,
    ).toBe(200);
    expect(await position(two.id)).toBe(before);
    expect(
      (await widget(b.publicKey, "POST", "read", one.token, SITE_B, { seq: "1" })).status,
    ).toBe(401);
  },
  "GET /v1/widget/:key/me": async ({ widget, a, b, one, two }) => {
    const own = await widget(a.publicKey, "GET", "me", one.token, SITE_A);
    expect(((await own.json()) as { visitorId: string }).visitorId).toBe(one.id);
    expect((await widget(a.publicKey, "GET", "me", two.token, SITE_B)).status).toBe(403);
    expect((await widget(b.publicKey, "GET", "me", one.token, SITE_B)).status).toBe(401);
  },
  "PATCH /v1/widget/:key/me": async ({ widget, a, b, one, other }) => {
    const email = `${randomUUID()}@example.com`;
    const own = await widget(a.publicKey, "PATCH", "me", one.token, SITE_A, { email });
    expect(own.status).toBe(200);
    const holders = await owner.select().from(visitor).where(eq(visitor.email, email));
    expect(holders.map((row) => row.id)).toEqual([one.id]);
    expect((await widget(b.publicKey, "PATCH", "me", other.token, SITE_A, { email })).status).toBe(
      403,
    );
    expect((await widget(b.publicKey, "PATCH", "me", one.token, SITE_B, { email })).status).toBe(
      401,
    );
  },
  "POST /v1/widget/:key/me/merge": async ({ widget, a, b, one, two, other }) => {
    const now = Math.floor(Date.now() / 1000);
    const signedIn = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(a.publicKey)
      .setSubject(`merge-${randomUUID()}`)
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(new TextEncoder().encode(a.signingSecret));
    const exists = async (id: string) =>
      (await owner.select().from(visitor).where(eq(visitor.id, id))).length === 1;
    // Another workspace's browser token names nobody here.
    const merge = (key: string, token: string, browserToken: string, origin: string) =>
      widget(key, "POST", "me/merge", token, origin, { browserToken });
    expect((await merge(a.publicKey, signedIn, other.token, SITE_A)).status).toBe(200);
    expect(await exists(other.id)).toBe(true);
    // A signed-out visitor cannot take another one's chats.
    expect((await merge(a.publicKey, one.token, two.token, SITE_A)).status).toBe(200);
    expect(await exists(two.id)).toBe(true);
    // A host token is for its own workspace only.
    expect((await merge(b.publicKey, signedIn, other.token, SITE_B)).status).toBe(401);
    expect(await exists(other.id)).toBe(true);
  },
  "GET /v1/widget/:key/presence": async ({ widget, operator: as, a, b, anna }) => {
    expect((await widget(a.publicKey, "GET", "presence", null, SITE_B)).status).toBe(403);
    // Online in one workspace is not online in another.
    const beat = { viewing: null, left: null, hidden: false };
    expect((await as(anna, "PUT", inWorkspace(a.id, "/presence"), beat)).status).toBe(200);
    const own = await widget(b.publicKey, "GET", "presence", null, SITE_B);
    const body = (await own.json()) as { members: string[] };
    expect(Object.keys(body)).toEqual([
      "online",
      "members",
      "canEmail",
      "emailReplies",
      "replySeconds",
    ]);
    expect(body.members).not.toContain(visitorAuthorId(anna.id));
  },
  "GET /v1/widget/:key/appearance": async ({ server, a, b, secrets }) => {
    await owner
      .update(widgetSettings)
      .set({ title: `title of ${b.id}` })
      .where(eq(widgetSettings.workspaceId, b.id));
    const text = await okText(await server.request(`/v1/widget/${a.publicKey}/appearance`));
    expect(text).not.toContain(b.id);
    expect(text).not.toContain(secrets.b);
    // Members' first names and pictures only, never an email.
    expect(text).not.toContain("@");
    // The public key is the only way in: an ID in its place finds nothing.
    expect((await server.request(`/v1/widget/${b.id}/appearance`)).status).toBe(404);
  },
  "POST /v1/widget/:key/page": async ({ widget, a, b, one, two, other }) => {
    const pageOf = async (id: string) =>
      (await owner.select().from(visitor).where(eq(visitor.id, id)))[0]?.lastPage;
    const journeyOf = async (id: string) =>
      (await owner.select().from(pageView).where(eq(pageView.visitorId, id))).map(
        (row) => `${row.workspaceId} ${row.path}`,
      );
    const before = await pageOf(two.id);
    const twoBefore = await journeyOf(two.id);
    const otherBefore = await journeyOf(other.id);
    const page = `${SITE_A}/isolation-${randomUUID()}`;
    expect((await widget(a.publicKey, "POST", "page", one.token, SITE_A, { page })).status).toBe(
      200,
    );
    expect(await pageOf(one.id)).toBe(page);
    expect(await journeyOf(one.id)).toContain(`${a.id} ${page}`);
    expect(await pageOf(two.id)).toBe(before);
    expect(await journeyOf(two.id)).toEqual(twoBefore);
    expect(await journeyOf(other.id)).toEqual(otherBefore);
    expect(
      (await widget(b.publicKey, "POST", "page", one.token, SITE_B, { page: `${SITE_B}/x` }))
        .status,
    ).toBe(401);
  },

  // ---- An image and a stop link, whose signatures name one workspace.
  "GET /v1/files/:workspaceId/:attachmentId": async ({ server, a, b, one, other }) => {
    const local = (url: string) => {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}`;
    };
    expect((await server.request(local(one.attachment.url))).status).toBe(200);
    // The other workspace's ID with this signature, and this ID with the other's file.
    const moved = local(one.attachment.url).replace(a.id, b.id);
    expect((await server.request(moved)).status).toBe(404);
    const attachmentB = new URL(other.attachment.url).pathname.split("/").at(-1) ?? "";
    const swapped = local(one.attachment.url).replace(
      new URL(one.attachment.url).pathname.split("/").at(-1) ?? "",
      attachmentB,
    );
    expect((await server.request(swapped)).status).toBe(404);
    // A valid signature that pairs this workspace with the other's file reaches the query itself.
    const signed = new URL(signer.url(a.id, attachmentB));
    expect((await server.request(`${signed.pathname}${signed.search}`)).status).toBe(404);
  },
  "GET /v1/email-stop/:workspaceId/:addressHash": async ({ server, a, b }) => {
    const url = new URL(emailStopUrl(PUBLIC_URL, AUTH_SECRET, a.id, "x@example.com"));
    expect((await server.request(`${url.pathname}${url.search}`)).status).toBe(200);
    const moved = url.pathname.replace(a.id, b.id);
    expect((await server.request(`${moved}${url.search}`)).status).toBe(404);
  },
  "POST /v1/email-stop/:workspaceId/:addressHash": async ({ server, a, b }) => {
    const url = new URL(emailStopUrl(PUBLIC_URL, AUTH_SECRET, a.id, "y@example.com"));
    const moved = url.pathname.replace(a.id, b.id);
    const forged = await server.request(`${moved}${url.search}`, { method: "POST" });
    expect(forged.status).toBe(404);
    expect(
      (await owner.select().from(emailStop).where(eq(emailStop.workspaceId, b.id))).length,
    ).toBe(0);
    await server.request(`${url.pathname}${url.search}`, { method: "POST" });
    const rows = await owner.select().from(emailStop).where(eq(emailStop.workspaceId, a.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(
      (await owner.select().from(emailStop).where(eq(emailStop.workspaceId, b.id))).length,
    ).toBe(0);
  },

  "POST /v1/inbound-email": async ({ server, a, b, other }) => {
    // The other workspace's reply address under this workspace's ID finds nothing.
    const address = await owner.transaction((tx) =>
      createReplyAddress(tx, b.id, other.id, other.conversationId, INBOUND.domain),
    );
    const moved = address.replace(b.id.replaceAll("-", ""), a.id.replaceAll("-", ""));
    const raw = `From: x@example.com\r\nTo: ${moved}\r\nSubject: Re\r\n\r\nCrossed over`;
    const answer = await server.request("/v1/inbound-email", {
      method: "POST",
      headers: {
        "content-length": String(Buffer.byteLength(raw)),
        "dinghy-inbound-signature": signature(INBOUND.secret, Math.floor(Date.now() / 1000), raw),
      },
      body: raw,
    });
    expect(answer.status).toBe(404);
    expect(await owner.select().from(message).where(eq(message.body, "Crossed over"))).toEqual([]);
  },

  "POST /v1/inbound-email/shipmail": async ({ server }) => {
    // Shipmail's events for another mailbox, such as another team's on the same account, reach
    // nothing. The emails of this one go through the same intake as POST /v1/inbound-email.
    const body = JSON.stringify({
      event_type: "message.received",
      data: { mailbox_id: "mbx_other", email_id: "eml_other" },
    });
    const time = Math.floor(Date.now() / 1000);
    const answer = await server.request("/v1/inbound-email/shipmail", {
      method: "POST",
      headers: {
        "x-shipmail-timestamp": String(time),
        "x-shipmail-signature": createHmac("sha256", INBOUND.shipmail.webhookSecret)
          .update(`v1=${time}\n${body}`)
          .digest("hex"),
      },
      body,
    });
    expect(answer.status).toBe(200);
  },

  "POST /v1/sender-events/shipmail": async ({ server, a, b, other }) => {
    // An event about an email of this workspace cannot mark an email of another one.
    const [theirs] = await owner
      .select({ id: message.id, seq: message.seq })
      .from(message)
      .where(eq(message.conversationId, other.conversationId))
      .limit(1);
    const [email] = await owner
      .insert(alertDelivery)
      .values({
        workspaceId: b.id,
        conversationId: other.conversationId,
        visitorId: other.id,
        messageId: theirs?.id ?? "",
        eventSeq: theirs?.seq ?? 0n,
        channel: "email",
        outcome: "sent",
        finishedAt: new Date(),
        fromOwnAddress: true,
      })
      .returning({ id: alertDelivery.id });
    const body = JSON.stringify({
      event_type: "message.bounced",
      data: { client_reference: `${a.id}/${email?.id}/1`, bounce_type: "permanent" },
    });
    const time = Math.floor(Date.now() / 1000);
    const answer = await server.request("/v1/sender-events/shipmail", {
      method: "POST",
      headers: {
        "x-shipmail-timestamp": String(time),
        "x-shipmail-signature": createHmac("sha256", SENDING.webhookSecret)
          .update(`v1=${time}\n${body}`)
          .digest("hex"),
      },
      body,
    });
    expect(answer.status).toBe(200);
    const marked = eq(alertDelivery.id, email?.id ?? "");
    expect(await owner.select().from(alertDelivery).where(marked)).toMatchObject([
      { bouncedAt: null },
    ]);
    await owner.delete(alertDelivery).where(marked);
  },

  // ---- An operator of workspace A against workspace B.
  "GET /v1/operator/me": async ({ operator: as, anna, a, b, secrets }) => {
    const text = await (await as(anna, "GET", "/v1/operator/me")).text();
    expect(text).toContain(a.id);
    expect(text).toContain('"name":"Acme"');
    expect(text).not.toContain("Decoy");
    expect(text).not.toContain(b.id);
    expect(text).not.toContain(secrets.b);
  },
  "GET /v1/operator/waiting": async ({ operator: as, anna, a, b }) => {
    const { workspaces } = (await (await as(anna, "GET", "/v1/operator/waiting")).json()) as {
      workspaces: { workspaceId: string }[];
    };
    expect(workspaces.map((one) => one.workspaceId)).toContain(a.id);
    expect(workspaces.map((one) => one.workspaceId)).not.toContain(b.id);
  },
  "GET /v1/operator/workspaces/:workspaceId": async ({ operator: as, anna, a, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id))).status).toBe(404);
    const own = (await (await as(anna, "GET", inWorkspace(a.id))).json()) as { id: string };
    expect(own.id).toBe(a.id);
  },
  "GET /v1/operator/workspaces/:workspaceId/analytics/conversations": async ({
    operator: as,
    anna,
    a,
    b,
  }) => {
    const report = (workspaceId: string) =>
      as(
        anna,
        "GET",
        inWorkspace(
          workspaceId,
          `/analytics/conversations?group=started&days=7&tz=UTC&asOf=${new Date().toISOString()}`,
        ),
      );
    expect((await report(a.id)).status).toBe(200);
    expect((await report(b.id)).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/analytics": async ({
    operator: as,
    anna,
    sam,
    a,
    b,
    secrets,
  }) => {
    const numbers = async (who: { cookie: string }, id: string) => {
      const response = await as(who, "GET", inWorkspace(id, "/analytics?days=7&tz=UTC"));
      return { status: response.status, text: await response.text() };
    };
    expect((await numbers(anna, b.id)).status).toBe(404);
    const count = async (id: string) =>
      (await owner.select().from(conversation).where(eq(conversation.workspaceId, id))).length;
    // Sam is in both, and each workspace gives its own numbers.
    for (const id of [a.id, b.id]) {
      const { status, text } = await numbers(sam, id);
      expect(status).toBe(200);
      expect((JSON.parse(text) as { started: number }).started).toBe(await count(id));
    }
    const own = await numbers(anna, a.id);
    expect(own.text).not.toContain(secrets.b);
    expect(own.text).not.toContain(b.id);
  },
  "GET /v1/operator/workspaces/:workspaceId/conversations/search": async ({
    operator: as,
    anna,
    a,
    b,
    one,
    other,
    secrets,
  }) => {
    const search = (id: string, q: string) =>
      as(anna, "GET", inWorkspace(id, `/conversations/search?q=${encodeURIComponent(q)}`));
    expect((await search(b.id, "written")).status).toBe(404);
    const text = await (await search(a.id, "written")).text();
    expect(text).toContain(one.conversationId);
    expect(text).not.toContain(other.conversationId);
    expect(text).not.toContain(secrets.b);
  },
  "GET /v1/operator/workspaces/:workspaceId/conversations": async ({
    operator: as,
    anna,
    a,
    b,
    one,
    other,
    secrets,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/conversations"))).status).toBe(404);
    const text = await (await as(anna, "GET", inWorkspace(a.id, "/conversations"))).text();
    expect(text).toContain(one.conversationId);
    expect(text).not.toContain(other.conversationId);
    expect(text).not.toContain(secrets.b);
  },
  "GET /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages": async ({
    operator: as,
    anna,
    a,
    b,
    one,
    other,
    secrets,
  }) => {
    const here = inWorkspace(a.id, `/conversations/${other.conversationId}/messages?after=0`);
    const crossed = await as(anna, "GET", here);
    expect(crossed.status).toBe(404);
    expect(await crossed.text()).not.toContain(secrets.b);
    const there = inWorkspace(b.id, `/conversations/${other.conversationId}/messages?after=0`);
    expect((await as(anna, "GET", there)).status).toBe(404);
    // A conversation's page journey is its own visitor's, never another one's.
    const own = await as(
      anna,
      "GET",
      inWorkspace(a.id, `/conversations/${one.conversationId}/messages`),
    );
    const { visitorPages } = (await own.json()) as { visitorPages: { title: string | null }[] };
    const titles = visitorPages.map((page) => page.title);
    expect(titles).toContain("written by one, the page");
    expect(titles.join(" ")).not.toContain(secrets.two);
    expect(titles.join(" ")).not.toContain(secrets.b);
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages": async ({
    operator: as,
    anna,
    bea,
    a,
    b,
    one,
    other,
  }) => {
    const body = { clientId: randomUUID(), body: "an operator crossing over" };
    const here = inWorkspace(a.id, `/conversations/${other.conversationId}/messages`);
    expect((await as(anna, "POST", here, body)).status).toBe(404);
    const there = inWorkspace(b.id, `/conversations/${other.conversationId}/messages`);
    expect((await as(anna, "POST", there, body)).status).toBe(404);
    const rows = await owner
      .select()
      .from(message)
      .where(eq(message.body, "an operator crossing over"));
    expect(rows).toEqual([]);
    // A note mentions only members of its own workspace.
    const noted = await as(
      anna,
      "POST",
      inWorkspace(a.id, `/conversations/${one.conversationId}/messages`),
      { clientId: randomUUID(), body: "@Bea across", note: true, mentions: [bea.id] },
    );
    expect(noted.status).toBe(201);
    expect(await noted.json()).toMatchObject({ mentions: [] });
  },
  "PATCH /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages/:messageId":
    async ({ operator: as, anna, a, b, one, other }) => {
      const target = await firstMessageOf(other.conversationId);
      for (const path of crossedMessagePaths(a.id, b.id, other.conversationId, target.id)) {
        expect((await as(anna, "PATCH", path, { body: "changed across" })).status).toBe(404);
      }
      // A quote cannot reach into the other workspace either.
      const quoted = await as(
        anna,
        "POST",
        inWorkspace(a.id, `/conversations/${one.conversationId}/messages`),
        {
          clientId: randomUUID(),
          body: "quoting across",
          replyToMessageId: target.id,
        },
      );
      expect(quoted.status).toBe(400);
      expect((await firstMessageOf(other.conversationId)).body).toBe(target.body);
    },
  "DELETE /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages/:messageId":
    async ({ operator: as, anna, a, b, other }) => {
      const target = await firstMessageOf(other.conversationId);
      for (const path of crossedMessagePaths(a.id, b.id, other.conversationId, target.id)) {
        expect((await as(anna, "DELETE", path)).status).toBe(404);
      }
      expect((await firstMessageOf(other.conversationId)).deletedAt).toBeNull();
    },
  "GET /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages/:messageId/receipt":
    async ({ operator: as, anna, a, b, other }) => {
      const target = await firstMessageOf(other.conversationId);
      for (const path of crossedMessagePaths(a.id, b.id, other.conversationId, target.id)) {
        expect((await as(anna, "GET", `${path}/receipt`)).status).toBe(404);
      }
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/messages/:messageId/email-retry":
    async ({ operator: as, anna, a, b, other }) => {
      const target = await firstMessageOf(other.conversationId);
      for (const path of crossedMessagePaths(a.id, b.id, other.conversationId, target.id)) {
        expect((await as(anna, "POST", `${path}/email-retry`, {})).status).toBe(404);
      }
      const requested = await owner
        .select()
        .from(event)
        .where(and(eq(event.workspaceId, b.id), eq(event.kind, "reply_email.requested")));
      expect(requested).toEqual([]);
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/transcript": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const here = inWorkspace(a.id, `/conversations/${other.conversationId}/transcript`);
    const there = inWorkspace(b.id, `/conversations/${other.conversationId}/transcript`);
    for (const path of [here, there]) {
      expect((await as(anna, "POST", path, {})).status).toBe(404);
    }
    const requested = await owner
      .select()
      .from(event)
      .where(and(eq(event.workspaceId, b.id), eq(event.kind, "transcript.requested")));
    expect(requested).toEqual([]);
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/uploads": async ({
    server,
    anna,
    a,
    other,
  }) => {
    const before = await owner.select().from(attachment);
    const response = await server.request(
      inWorkspace(a.id, `/conversations/${other.conversationId}/uploads?clientId=x2`),
      {
        method: "POST",
        headers: { cookie: anna.cookie, origin: ORIGIN, "content-type": "image/png" },
        body: await png(),
      },
    );
    expect(response.status).toBe(404);
    expect(await owner.select().from(attachment)).toHaveLength(before.length);
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/link-preview": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    for (const space of [a.id, b.id]) {
      const path = inWorkspace(space, `/conversations/${other.conversationId}/link-preview`);
      expect((await as(anna, "POST", path, { url: "https://example.com/" })).status).toBe(404);
    }
  },
  "PATCH /v1/operator/workspaces/:workspaceId/conversations/:conversationId": async ({
    operator: as,
    anna,
    a,
    other,
  }) => {
    const path = inWorkspace(a.id, `/conversations/${other.conversationId}`);
    expect((await as(anna, "PATCH", path, { status: "closed" })).status).toBe(404);
    const row = await conversationById(other.conversationId);
    expect(row?.status).toBe("open");
  },
  "PUT /v1/operator/workspaces/:workspaceId/conversations/:conversationId/assignee": async ({
    operator: as,
    anna,
    bea,
    a,
    one,
    other,
  }) => {
    const crossed = inWorkspace(a.id, `/conversations/${other.conversationId}/assignee`);
    expect((await as(anna, "PUT", crossed, { operatorId: anna.id })).status).toBe(404);
    // Bea is real, and only in the other workspace.
    const own = inWorkspace(a.id, `/conversations/${one.conversationId}/assignee`);
    expect((await as(anna, "PUT", own, { operatorId: bea.id })).status).toBe(400);
    const row = await conversationById(other.conversationId);
    expect(row?.assigneeOperatorId).toBeNull();
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/read": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    for (const workspaceId of [a.id, b.id]) {
      const path = inWorkspace(workspaceId, `/conversations/${other.conversationId}/read`);
      expect((await as(anna, "POST", path, { seq: "1" })).status).toBe(404);
    }
    const rows = await owner
      .select()
      .from(conversationRead)
      .where(eq(conversationRead.conversationId, other.conversationId));
    expect(rows).toEqual([]);
  },
  "GET /v1/operator/workspaces/:workspaceId/stream": async ({
    operator: as,
    anna,
    a,
    b,
    one,
    other,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/stream"))).status).toBe(404);
    // From the start of the feed, so anything from the other workspace would show.
    const own = await as(anna, "GET", inWorkspace(a.id, "/stream?after=1.0"));
    expect(own.status).toBe(200);
    const text = await readStream(own);
    expect(text).toContain(one.conversationId);
    expect(text).not.toContain(other.conversationId);
  },
  "PUT /v1/operator/workspaces/:workspaceId/presence": async ({ operator: as, anna, b }) => {
    const body = { viewing: null, left: null, hidden: false };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/presence"), body)).status).toBe(404);
  },
  "POST /v1/operator/workspaces/:workspaceId/presence/leave": async ({ operator: as, anna, b }) => {
    const body = { conversationId: null, signingOut: true };
    expect((await as(anna, "POST", inWorkspace(b.id, "/presence/leave"), body)).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/members": async ({ operator: as, anna, bea, a, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/members"))).status).toBe(404);
    const text = await (await as(anna, "GET", inWorkspace(a.id, "/members"))).text();
    expect(text).toContain(anna.id);
    expect(text).not.toContain(bea.id);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/members/:operatorId": async ({
    operator: as,
    anna,
    bea,
    a,
    b,
  }) => {
    const role = { role: "member" };
    expect((await as(anna, "PATCH", inWorkspace(a.id, `/members/${bea.id}`), role)).status).toBe(
      404,
    );
    expect((await as(anna, "PATCH", inWorkspace(b.id, `/members/${bea.id}`), role)).status).toBe(
      404,
    );
    const row = await memberOf(b.id, bea.id);
    expect(row?.role).toBe("owner");
  },
  "DELETE /v1/operator/workspaces/:workspaceId/members/:operatorId": async ({
    operator: as,
    anna,
    bea,
    a,
    b,
  }) => {
    expect((await as(anna, "DELETE", inWorkspace(a.id, `/members/${bea.id}`))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(b.id, `/members/${bea.id}`))).status).toBe(404);
    const row = await memberOf(b.id, bea.id);
    expect(row?.removedAt).toBeNull();
  },
  "GET /v1/operator/workspaces/:workspaceId/invites": async ({
    operator: as,
    anna,
    a,
    b,
    inviteB,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/invites"))).status).toBe(404);
    const text = await okText(await as(anna, "GET", inWorkspace(a.id, "/invites")));
    expect(text).not.toContain(inviteB.id);
  },
  "POST /v1/operator/workspaces/:workspaceId/invites": async ({ operator: as, anna, a, b }) => {
    const body = invitation();
    expect((await as(anna, "POST", inWorkspace(b.id, "/invites"), body)).status).toBe(404);
    const made = await as(anna, "POST", inWorkspace(a.id, "/invites"), body);
    const { token } = (await made.json()) as { token: string };
    expect(token.startsWith(a.id)).toBe(true);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/invites/:inviteId": async ({
    operator: as,
    anna,
    a,
    b,
    inviteB,
  }) => {
    expect((await as(anna, "DELETE", inWorkspace(a.id, `/invites/${inviteB.id}`))).status).toBe(
      200,
    );
    expect((await as(anna, "DELETE", inWorkspace(b.id, `/invites/${inviteB.id}`))).status).toBe(
      404,
    );
    const [row] = await owner.select().from(invite).where(eq(invite.id, inviteB.id));
    expect(row?.revokedAt).toBeNull();
  },
  "DELETE /v1/operator/workspaces/:workspaceId": async ({ operator: as, anna, sam, b }) => {
    const [target] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    const body = { name: target?.name ?? "" };
    // Not a member, then a member who is not an owner.
    expect((await as(anna, "DELETE", inWorkspace(b.id), body)).status).toBe(404);
    expect((await as(sam, "DELETE", inWorkspace(b.id), body)).status).toBe(403);
    const [after] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(after?.deletedAt).toBeNull();
  },
  "GET /v1/operator/workspaces/:workspaceId/settings": async ({ operator: as, anna, a, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/settings"))).status).toBe(404);
    const text = await (await as(anna, "GET", inWorkspace(a.id, "/settings"))).text();
    expect(text).toContain(a.publicKey);
    expect(text).toContain(a.signingSecret);
    expect(text).not.toContain(b.publicKey);
    expect(text).not.toContain(b.signingSecret);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/settings": async ({ operator: as, anna, a, b }) => {
    const body = { allowedOrigins: ["https://evil.example"] };
    expect((await as(anna, "PATCH", inWorkspace(b.id, "/settings"), body)).status).toBe(404);
    // A real change here must not reach the other workspace.
    const setSites = async (allowedOrigins: string[]) => {
      const changed = await as(anna, "PATCH", inWorkspace(a.id, "/settings"), { allowedOrigins });
      expect(changed.status).toBe(200);
      expect(await changed.json()).toMatchObject({ allowedOrigins });
    };
    try {
      await setSites([SITE_A, "https://shop.example.com"]);
      const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
      expect(row?.allowedOrigins).toEqual([SITE_B]);
    } finally {
      await setSites([SITE_A]);
    }
  },
  "PATCH /v1/operator/workspaces/:workspaceId": async ({ operator: as, anna, a, b }) => {
    expect((await as(anna, "PATCH", inWorkspace(b.id, ""), { name: "Taken" })).status).toBe(404);
    // A real rename here must not reach the other workspace.
    expect((await as(anna, "PATCH", inWorkspace(a.id, ""), { name: "Acme Two" })).status).toBe(200);
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.name).toBe("Beta");
  },
  "POST /v1/operator/workspaces/:workspaceId/settings/rotate-secret": async (world) => {
    const { operator: as, anna, a, b } = world;
    expect((await as(anna, "POST", inWorkspace(b.id, "/settings/rotate-secret"), {})).status).toBe(
      404,
    );
    const made = await as(anna, "POST", inWorkspace(a.id, "/settings/rotate-secret"), {});
    a.signingSecret = ((await made.json()) as { signingSecret: string }).signingSecret;
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.signingSecret).toBe(b.signingSecret);
    const [own] = await owner.select().from(workspace).where(eq(workspace.id, a.id));
    expect(own?.signingSecret).toBe(a.signingSecret);
  },
  "GET /v1/operator/workspaces/:workspaceId/widget": async ({ operator: as, anna, a, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/widget"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/widget"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(b.id);
  },
  "PUT /v1/operator/workspaces/:workspaceId/widget": async ({ operator: as, anna, a, b }) => {
    const before = await widgetSettingsOf(b.id);
    const read = await as(anna, "GET", inWorkspace(a.id, "/widget"));
    const {
      logoUrl: _logo,
      team: _team,
      ...settings
    } = (await read.json()) as Record<string, unknown>;
    const body = { ...settings, title: "Crossing over" };
    expect((await as(anna, "PUT", inWorkspace(b.id, "/widget"), body)).status).toBe(404);
    // A real change here must not reach the other workspace.
    expect((await as(anna, "PUT", inWorkspace(a.id, "/widget"), body)).status).toBe(200);
    expect(await widgetSettingsOf(b.id)).toEqual(before);
  },
  "GET /v1/operator/workspaces/:workspaceId/business-hours": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/business-hours"))).status).toBe(404);
    const keyed = await withKey(setupA.token, "GET", inWorkspace(b.id, "/business-hours"));
    expect(keyed.status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(a.id, "/business-hours"))).status).toBe(200);
  },
  "PUT /v1/operator/workspaces/:workspaceId/business-hours": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    const hours = {
      enabled: true,
      timeZone: "UTC",
      week: { mon: [["09:00", "17:00"]], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    };
    const path = inWorkspace(b.id, "/business-hours");
    expect((await as(anna, "PUT", path, hours)).status).toBe(404);
    expect((await withKey(setupA.token, "PUT", path, hours)).status).toBe(404);
    // A real save here must not reach the other workspace.
    expect((await as(anna, "PUT", inWorkspace(a.id, "/business-hours"), hours)).status).toBe(200);
    const rows = await owner
      .select()
      .from(businessHours)
      .where(eq(businessHours.workspaceId, b.id));
    expect(rows).toEqual([]);
  },
  "PUT /v1/operator/workspaces/:workspaceId/widget/logo": async ({ server, anna, a, b }) => {
    const upload = async (workspaceId: string) =>
      server.request(inWorkspace(workspaceId, "/widget/logo"), {
        method: "PUT",
        headers: { cookie: anna.cookie, origin: ORIGIN, "content-type": "image/png" },
        body: await png(),
      });
    const before = await logoOf(b.id);
    expect((await upload(b.id)).status).toBe(404);
    // A real upload here must not reach the other workspace.
    const own = await upload(a.id);
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(b.publicKey);
    expect(await logoOf(b.id)).toEqual(before);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/widget/logo": async ({
    operator: as,
    anna,
    a,
    b,
  }) => {
    await plantLogo(b.id);
    expect((await as(anna, "DELETE", inWorkspace(b.id, "/widget/logo"))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(a.id, "/widget/logo"))).status).toBe(200);
    expect(await logoOf(b.id)).toBeDefined();
  },
  "PUT /v1/operator/me/picture": async ({ server, anna, bea }) => {
    const response = await server.request("/v1/operator/me/picture", {
      method: "PUT",
      headers: { cookie: anna.cookie, origin: ORIGIN, "content-type": "image/png" },
      body: await png(),
    });
    expect(response.status).toBe(200);
    expect(await pictureOf(anna.id)).toBeDefined();
    expect(await pictureOf(bea.id)).toBeUndefined();
  },
  "PUT /v1/operator/me/status": async ({ operator: as, anna, bea }) => {
    expect((await as(anna, "PUT", "/v1/operator/me/status", { away: true })).status).toBe(200);
    const [other] = await owner
      .select({ away: operator.away })
      .from(operator)
      .where(eq(operator.id, bea.id));
    expect(other?.away).toBe(false);
    await as(anna, "PUT", "/v1/operator/me/status", { away: false });
  },
  "POST /v1/operator/two-factor/setup": async ({ operator: as, anna, bea }) => {
    const before = await pendingSetupOf(bea.id);
    expect((await as(anna, "POST", "/v1/operator/two-factor/setup")).status).toBe(200);
    expect(await pendingSetupOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/enable": async ({ operator: as, anna, bea }) => {
    const before = await pendingSetupOf(bea.id);
    const answer = await as(anna, "POST", "/v1/operator/two-factor/enable", { code: "000000" });
    expect([400, 409]).toContain(answer.status);
    expect(await pendingSetupOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/check": async ({ operator: as, anna }) => {
    // A check reads only the caller's own account, where it is off.
    const answer = await as(anna, "POST", "/v1/operator/two-factor/check", { code: "000000" });
    expect(answer.status).toBe(409);
  },
  "POST /v1/operator/two-factor/recovery-codes": async ({ operator: as, anna, bea }) => {
    const before = await pendingSetupOf(bea.id);
    // It acts only on the caller's own account, where it is off.
    const answer = await as(anna, "POST", "/v1/operator/two-factor/recovery-codes", {
      code: "000000",
    });
    expect(answer.status).toBe(409);
    expect(await pendingSetupOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/disable": async ({ operator: as, anna, bea }) => {
    const before = await pendingSetupOf(bea.id);
    const answer = await as(anna, "POST", "/v1/operator/two-factor/disable", { code: "000000" });
    expect(answer.status).toBe(409);
    expect(await pendingSetupOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/removal": async ({ operator: as, anna, bea }) => {
    const before = await waitingRemovalOf(bea.id);
    // It acts only on the caller's own account, where it is off.
    const answer = await as(anna, "POST", "/v1/operator/two-factor/removal");
    expect(answer.status).toBe(409);
    expect(await waitingRemovalOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/removal/cancel": async ({ operator: as, anna, bea }) => {
    const before = await waitingRemovalOf(bea.id);
    const answer = await as(anna, "POST", "/v1/operator/two-factor/removal/cancel");
    expect(answer.status).toBe(409);
    expect(await waitingRemovalOf(bea.id)).toEqual(before);
  },
  "POST /v1/account/two-factor-removal/cancel": async ({ server, bea }) => {
    const before = await waitingRemovalOf(bea.id);
    // The stored hash is not a token: only the emailed token cancels.
    const response = await server.request("/v1/account/two-factor-removal/cancel", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token: before[0]?.cancelTokenHash }),
    });
    expect(response.status).toBe(400);
    expect(await waitingRemovalOf(bea.id)).toEqual(before);
  },
  "POST /v1/operator/two-factor/skip-prompt": async ({ operator: as, anna, bea }) => {
    await owner.update(operator).set({ asksTwoFactorAgain: true }).where(eq(operator.id, bea.id));
    expect((await as(anna, "POST", "/v1/operator/two-factor/skip-prompt")).status).toBe(200);
    const [row] = await owner.select().from(operator).where(eq(operator.id, bea.id));
    expect(row?.asksTwoFactorAgain).toBe(true);
  },
  "POST /v1/operator/workspaces/:workspaceId/members/:operatorId/two-factor-reset": async ({
    operator: as,
    anna,
    bea,
    a,
    b,
  }) => {
    const before = await pendingSetupOf(bea.id);
    for (const workspaceId of [a.id, b.id]) {
      const path = inWorkspace(workspaceId, `/members/${bea.id}/two-factor-reset`);
      expect((await as(anna, "POST", path)).status).toBe(404);
    }
    expect(await pendingSetupOf(bea.id)).toEqual(before);
  },
  "DELETE /v1/operator/me/picture": async ({ operator: as, anna, bea }) => {
    await owner
      .insert(operatorPicture)
      .values({ operatorId: bea.id, data: Buffer.from("bea") })
      .onConflictDoNothing();
    expect((await as(anna, "DELETE", "/v1/operator/me/picture")).status).toBe(200);
    expect(await pictureOf(bea.id)).toBeDefined();
  },
  "GET /v1/pictures/:operatorId": async ({ server, anna, bea }) => {
    await owner
      .insert(operatorPicture)
      .values({ operatorId: bea.id, data: Buffer.from(`picture of ${bea.id}`) })
      .onConflictDoNothing();
    const served = await server.request(`/v1/pictures/${bea.id}`);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(
      Buffer.from((await pictureOf(bea.id))?.data ?? []),
    );
    expect(await (await server.request(`/v1/pictures/${anna.id}x`)).text()).not.toContain(bea.id);
  },
  "GET /v1/widget/:key/logo": async ({ server, a, b }) => {
    await plantLogo(a.id);
    await plantLogo(b.id);
    const own = await server.request(`/v1/widget/${a.publicKey}/logo`);
    expect(Buffer.from(await own.arrayBuffer())).toEqual(
      Buffer.from((await logoOf(a.id))?.data ?? []),
    );
    // The public key is the only way in: an ID in its place finds nothing.
    expect((await server.request(`/v1/widget/${b.id}/logo`)).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/alerts": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/alerts"))).status).toBe(404);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/alerts": async ({
    operator: as,
    anna,
    bea,
    a,
    b,
  }) => {
    expect((await as(anna, "PATCH", inWorkspace(b.id, "/alerts"), { email: true })).status).toBe(
      404,
    );
    const delay = { replyEmailDelayMinutes: 1 };
    expect((await as(anna, "PATCH", inWorkspace(b.id, "/alerts"), delay)).status).toBe(404);
    expect((await as(anna, "PATCH", inWorkspace(a.id, "/alerts"), delay)).status).toBe(200);
    const other = await as(bea, "GET", inWorkspace(b.id, "/alerts"));
    expect(await other.json()).toMatchObject({ replyEmailDelayMinutes: 5 });
    expect((await as(anna, "PATCH", inWorkspace(a.id, "/alerts"), { email: true })).status).toBe(
      200,
    );
    const [row] = await owner
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.operatorId, bea.id));
    expect(row?.alertEmail).toBe(false);
  },

  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/block": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const path = `/conversations/${other.conversationId}/block`;
    expect((await as(anna, "POST", inWorkspace(a.id, path), {})).status).toBe(404);
    expect((await as(anna, "POST", inWorkspace(b.id, path), {})).status).toBe(404);
    const [row] = await owner.select().from(visitor).where(eq(visitor.id, other.id));
    expect(row?.blockedAt).toBeNull();
  },
  "DELETE /v1/operator/workspaces/:workspaceId/conversations/:conversationId/block": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const path = `/conversations/${other.conversationId}/block`;
    await owner.update(visitor).set({ blockedAt: new Date() }).where(eq(visitor.id, other.id));
    expect((await as(anna, "DELETE", inWorkspace(a.id, path))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(b.id, path))).status).toBe(404);
    const [row] = await owner.select().from(visitor).where(eq(visitor.id, other.id));
    expect(row?.blockedAt).toBeInstanceOf(Date);
    await owner.update(visitor).set({ blockedAt: null }).where(eq(visitor.id, other.id));
  },
  "DELETE /v1/operator/workspaces/:workspaceId/conversations/:conversationId": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const path = `/conversations/${other.conversationId}`;
    expect((await as(anna, "DELETE", inWorkspace(a.id, path))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(b.id, path))).status).toBe(404);
    const rows = await owner
      .select()
      .from(conversation)
      .where(eq(conversation.id, other.conversationId));
    expect(rows).toHaveLength(1);
    expect(
      await owner.select().from(message).where(eq(message.conversationId, other.conversationId)),
    ).not.toEqual([]);
  },

  "POST /v1/widget/:key/beat": async ({ widget, operator: as, anna, a, b, one }) => {
    const tab = `iso${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const body = { tab, page: `${SITE_B}/secret-page` };
    // B's site beating into B: A's operators must not see it.
    expect((await widget(b.publicKey, "POST", "beat", null, SITE_B, body)).status).toBe(200);
    const live = await as(anna, "GET", inWorkspace(a.id, "/visitors/live"));
    expect(await okText(live)).not.toContain(tab);
    // A's token sent to B's key counts the tab in B with no visitor of A's.
    expect((await widget(b.publicKey, "POST", "beat", one.token, SITE_B, body)).status).toBe(200);
    const [row] = await owner.select().from(visitor).where(eq(visitor.id, one.id));
    expect(row?.country).toBeNull();
  },
  "POST /v1/widget/:key/leave": async ({ widget, operator: as, anna, a, b }) => {
    const tab = `iso${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    expect(
      (await widget(a.publicKey, "POST", "beat", null, SITE_A, { tab, page: `${SITE_A}/x` }))
        .status,
    ).toBe(200);
    // A leave sent to B's key leaves A's tab alone.
    expect((await widget(b.publicKey, "POST", `leave?tab=${tab}`, null, SITE_B)).status).toBe(200);
    expect(await (await as(anna, "GET", inWorkspace(a.id, "/visitors/live"))).text()).toContain(
      tab,
    );
  },
  "GET /v1/operator/workspaces/:workspaceId/get-started": async ({ operator: as, anna, a, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/get-started"))).status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(a.id, "/get-started"))).status).toBe(200);
  },
  "POST /v1/operator/workspaces/:workspaceId/get-started/dismiss": async ({
    operator: as,
    anna,
    bea,
    b,
  }) => {
    expect((await as(anna, "POST", inWorkspace(b.id, "/get-started/dismiss"))).status).toBe(404);
    const row = await memberOf(b.id, bea.id);
    expect(row?.getStartedDismissedAt).toBeNull();
  },
  "GET /v1/operator/workspaces/:workspaceId/visitors/live": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/visitors/live"))).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/visitors/live/count": async ({
    operator: as,
    anna,
    b,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/visitors/live/count"))).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/visitors/stats": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/visitors/stats"))).status).toBe(404);
  },
  "POST /v1/widget/:key/typing": async ({ widget, a, b, one, other }) => {
    const draft = { draft: "half a message" };
    expect((await widget(b.publicKey, "POST", "typing", one.token, SITE_B, draft)).status).toBe(
      401,
    );
    expect((await widget(a.publicKey, "POST", "typing", other.token, SITE_A, draft)).status).toBe(
      401,
    );
    expect((await widget(a.publicKey, "POST", "typing", one.token, SITE_A, draft)).status).toBe(
      200,
    );
  },
  "PUT /v1/operator/workspaces/:workspaceId/widget/typing-preview": async ({
    operator: as,
    anna,
    a,
    b,
  }) => {
    const before = await widgetSettingsOf(b.id);
    const path = "/widget/typing-preview";
    expect((await as(anna, "PUT", inWorkspace(b.id, path), { enabled: false })).status).toBe(404);
    expect((await as(anna, "PUT", inWorkspace(a.id, path), { enabled: false })).status).toBe(200);
    expect(await widgetSettingsOf(b.id)).toEqual(before);
    await as(anna, "PUT", inWorkspace(a.id, path), { enabled: true });
  },
  "PUT /v1/operator/workspaces/:workspaceId/contacts/by-user/:userId": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA } = world;
    const theirs = () => owner.select().from(visitor).where(eq(visitor.workspaceId, b.id));
    const before = await theirs();
    const path = "/contacts/by-user/crossing";
    const body = { name: "Crossing over" };
    expect((await as(anna, "PUT", inWorkspace(b.id, path), body)).status).toBe(404);
    expect((await withKey(keyA.token, "PUT", inWorkspace(b.id, path), body)).status).toBe(404);
    expect((await withKey(keyA.token, "PUT", inWorkspace(a.id, path), body)).status).toBe(201);
    expect(await theirs()).toEqual(before);
  },
  "POST /v1/operator/workspaces/:workspaceId/outbound-messages": async (world) => {
    const { operator: as, withKey, anna, a, b, other, keyA } = world;
    const body = { clientId: randomUUID(), visitor: { id: other.id }, body: "Crossing over" };
    expect((await as(anna, "POST", inWorkspace(b.id, "/outbound-messages"), body)).status).toBe(
      404,
    );
    // Another workspace's visitor is nobody here.
    expect((await as(anna, "POST", inWorkspace(a.id, "/outbound-messages"), body)).status).toBe(
      404,
    );
    const key = await withKey(keyA.token, "POST", inWorkspace(b.id, "/outbound-messages"), body);
    expect(key.status).toBe(404);
    const rows = await owner
      .select()
      .from(outboundMessage)
      .where(eq(outboundMessage.body, "Crossing over"));
    expect(rows).toEqual([]);
  },
  "GET /v1/operator/workspaces/:workspaceId/outbound-messages": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, outboundB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/outbound-messages"))).status).toBe(404);
    const own = await withKey(keyA.token, "GET", inWorkspace(a.id, "/outbound-messages"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(outboundB.id);
  },
  "GET /v1/operator/workspaces/:workspaceId/outbound-messages/:id": (world) =>
    refusedInBoth(world, "GET", `/outbound-messages/${world.outboundB.id}`, () =>
      outboundRow(world.outboundB.id),
    ),
  "POST /v1/operator/workspaces/:workspaceId/outbound-messages/:id/cancel": (world) =>
    refusedInBoth(world, "POST", `/outbound-messages/${world.outboundB.id}/cancel`, () =>
      outboundRow(world.outboundB.id),
    ),
  "POST /v1/operator/workspaces/:workspaceId/outbound-messages/cancel": async (world) => {
    const { operator: as, anna, a, b, other, outboundB } = world;
    const before = await outboundRow(outboundB.id);
    const body = { visitor: { id: other.id }, dedupeKey: "secret" };
    expect(
      (await as(anna, "POST", inWorkspace(b.id, "/outbound-messages/cancel"), body)).status,
    ).toBe(404);
    const own = await as(anna, "POST", inWorkspace(a.id, "/outbound-messages/cancel"), body);
    expect(await own.json()).toEqual({ outboundMessage: null });
    expect(await outboundRow(outboundB.id)).toEqual(before);
  },
  "GET /v1/widget/:key/outbound-messages": async ({
    widget,
    a,
    b,
    one,
    outboundTwo,
    outboundB,
  }) => {
    const own = await widget(a.publicKey, "GET", "outbound-messages", one.token, SITE_A);
    expect(own.status).toBe(200);
    const text = await own.text();
    expect(text).not.toContain(outboundTwo.id);
    expect(text).not.toContain(outboundB.id);
    expect((await widget(b.publicKey, "GET", "outbound-messages", one.token, SITE_B)).status).toBe(
      401,
    );
  },
  "POST /v1/widget/:key/outbound-messages/:id/read": async ({ widget, a, one, outboundTwo }) => {
    const before = await outboundRow(outboundTwo.id);
    const read = await widget(
      a.publicKey,
      "POST",
      outboundPath(outboundTwo.id, "read"),
      one.token,
      SITE_A,
    );
    expect(read.status).toBe(404);
    expect(await outboundRow(outboundTwo.id)).toEqual(before);
  },
  "POST /v1/widget/:key/outbound-messages/:id/dismiss": async ({
    widget,
    a,
    b,
    one,
    outboundTwo,
    outboundB,
  }) => {
    const before = await outboundRow(outboundTwo.id);
    const path = outboundPath(outboundTwo.id, "dismiss");
    expect((await widget(a.publicKey, "POST", path, one.token, SITE_A, { button: 0 })).status).toBe(
      404,
    );
    expect(await outboundRow(outboundTwo.id)).toEqual(before);
    const theirs = outboundPath(outboundB.id, "dismiss");
    expect(
      (await widget(b.publicKey, "POST", theirs, one.token, SITE_B, { button: 0 })).status,
    ).toBe(401);
  },
  "POST /v1/widget/:key/outbound-messages/:id/click": async ({ widget, a, one, outboundTwo }) => {
    const before = await outboundRow(outboundTwo.id);
    const path = outboundPath(outboundTwo.id, "click");
    expect((await widget(a.publicKey, "POST", path, one.token, SITE_A, { button: 1 })).status).toBe(
      404,
    );
    expect(await outboundRow(outboundTwo.id)).toEqual(before);
  },
  "GET /v1/operator/workspaces/:workspaceId/contacts": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/contacts"))).status).toBe(404);
    const text = await okText(await as(anna, "GET", inWorkspace(a.id, "/contacts?limit=100")));
    expect(text).not.toContain(other.id);
  },
  "GET /v1/operator/workspaces/:workspaceId/contacts/export": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const email = `other-${other.id}@example.com`;
    await owner.update(visitor).set({ email }).where(eq(visitor.id, other.id));
    expect((await as(anna, "GET", inWorkspace(b.id, "/contacts/export"))).status).toBe(404);
    const text = await (await as(anna, "GET", inWorkspace(a.id, "/contacts/export"))).text();
    expect(text.startsWith("name,email")).toBe(true);
    expect(text).not.toContain(email);
  },
  "GET /v1/operator/workspaces/:workspaceId/contacts/:visitorId": async ({
    operator: as,
    anna,
    a,
    b,
    one,
    other,
  }) => {
    expect((await as(anna, "GET", inWorkspace(a.id, `/contacts/${other.id}`))).status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(b.id, `/contacts/${other.id}`))).status).toBe(404);
    expect((await as(anna, "GET", inWorkspace(a.id, `/contacts/${one.id}`))).status).toBe(200);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/contacts/:visitorId": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const noteOf = async () =>
      (await owner.select().from(visitor).where(eq(visitor.id, other.id)))[0]?.note;
    const before = await noteOf();
    const change = { note: "Crossing over", name: "Moved" };
    expect(
      (await as(anna, "PATCH", inWorkspace(a.id, `/contacts/${other.id}`), change)).status,
    ).toBe(404);
    expect(
      (await as(anna, "PATCH", inWorkspace(b.id, `/contacts/${other.id}`), change)).status,
    ).toBe(404);
    expect(await noteOf()).toBe(before);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/contacts/:visitorId": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    expect((await as(anna, "DELETE", inWorkspace(a.id, `/contacts/${other.id}`))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(b.id, `/contacts/${other.id}`))).status).toBe(404);
    expect(await owner.select().from(visitor).where(eq(visitor.id, other.id))).toHaveLength(1);
    expect(
      await owner.select().from(conversation).where(eq(conversation.id, other.conversationId)),
    ).toHaveLength(1);
  },
  "GET /v1/operator/workspaces/:workspaceId/blocked-visitors": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    await owner.update(visitor).set({ blockedAt: new Date() }).where(eq(visitor.id, other.id));
    expect((await as(anna, "GET", inWorkspace(b.id, "/blocked-visitors"))).status).toBe(404);
    const text = await okText(await as(anna, "GET", inWorkspace(a.id, "/blocked-visitors")));
    expect(text).not.toContain(other.id);
    await owner.update(visitor).set({ blockedAt: null }).where(eq(visitor.id, other.id));
  },
  "DELETE /v1/operator/workspaces/:workspaceId/blocked-visitors/:visitorId": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    await owner.update(visitor).set({ blockedAt: new Date() }).where(eq(visitor.id, other.id));
    const path = `/blocked-visitors/${other.id}`;
    expect((await as(anna, "DELETE", inWorkspace(a.id, path))).status).toBe(404);
    expect((await as(anna, "DELETE", inWorkspace(b.id, path))).status).toBe(404);
    const [row] = await owner.select().from(visitor).where(eq(visitor.id, other.id));
    expect(row?.blockedAt).toBeInstanceOf(Date);
    await owner.update(visitor).set({ blockedAt: null }).where(eq(visitor.id, other.id));
  },

  "GET /v1/operator/workspaces/:workspaceId/export": async ({
    operator: as,
    anna,
    bea,
    decoy,
    a,
    b,
    one,
    other,
    secrets,
  }) => {
    expect((await as(anna, "GET", inWorkspace(b.id, "/export"))).status).toBe(404);
    // A row in the other workspace, so a missing filter on this table has something to show.
    await owner
      .insert(emailStop)
      .values({ workspaceId: b.id, addressHash: `stop-of-${b.id}` })
      .onConflictDoNothing();
    const own = await as(anna, "GET", inWorkspace(a.id, "/export"));
    expect(own.status).toBe(200);
    const text = Buffer.from(await own.arrayBuffer()).toString("latin1");
    expect(text).toContain(one.id);
    expect(text).toContain(secrets.two);
    expect(text).not.toContain(other.id);
    expect(text).not.toContain(other.conversationId);
    expect(text).not.toContain(new URL(other.attachment.url).pathname.split("/").at(-1));
    expect(text).not.toContain(bea.id);
    expect(text).not.toContain(`stop-of-${b.id}`);
    // The first row in the table, which a query with no filter would take.
    expect(text).not.toContain(decoy.id);
    expect(text).toContain(a.publicKey);
    expect(text).not.toContain(secrets.b);
    expect(text).not.toContain(a.signingSecret);
  },

  // ---- Global routes, where the operator and the token decide everything.
  "PUT /v1/operator/push-subscription": async ({ operator: as, anna }) => {
    const body = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      keys: { p256dh: GOOD_P256DH, auth: GOOD_AUTH },
    };
    expect((await as(anna, "PUT", "/v1/operator/push-subscription", body)).status).toBe(200);
    const [row] = await owner
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.endpoint, body.endpoint));
    expect(row?.operatorId).toBe(anna.id);
  },
  "DELETE /v1/operator/push-subscription": async ({ operator: as, anna, bea }) => {
    const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
    await owner
      .insert(pushSubscription)
      .values({ operatorId: bea.id, endpoint, p256dh: GOOD_P256DH, auth: GOOD_AUTH });
    expect((await as(anna, "DELETE", "/v1/operator/push-subscription", { endpoint })).status).toBe(
      200,
    );
    const rows = await owner
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.endpoint, endpoint));
    expect(rows).toHaveLength(1);
  },
  "PUT /v1/operator/push-device": async ({ operator: as, anna }) => {
    const body = { provider: "fcm" as const, token: `native-${randomUUID()}` };
    expect((await as(anna, "PUT", "/v1/operator/push-device", body)).status).toBe(200);
    const [row] = await owner
      .select()
      .from(nativePushDevice)
      .where(eq(nativePushDevice.token, body.token));
    expect(row?.operatorId).toBe(anna.id);
  },
  "DELETE /v1/operator/push-device": async ({ operator: as, anna, bea }) => {
    const body = { provider: "fcm" as const, token: `native-${randomUUID()}` };
    expect((await as(bea, "PUT", "/v1/operator/push-device", body)).status).toBe(200);
    expect((await as(anna, "DELETE", "/v1/operator/push-device", body)).status).toBe(200);
    const rows = await owner
      .select()
      .from(nativePushDevice)
      .where(eq(nativePushDevice.token, body.token));
    expect(rows).toHaveLength(1);
  },
  "POST /v1/operator/push-test": async ({ operator: as, anna }) => {
    const before = pushed.length;
    const mine = await owner
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.operatorId, anna.id));
    const response = await as(anna, "POST", "/v1/operator/push-test", {});
    expect(response.status).toBe(200);
    // Only Anna's devices, and Bea has one.
    expect(pushed.slice(before).sort()).toEqual(mine.map((row) => row.endpoint).sort());
  },
  "GET /v1/operator/telegram": async ({ operator: as, anna, bea }) => {
    await owner
      .insert(telegramChat)
      .values({ operatorId: bea.id, chatId: "1", chatName: "Bea's chat" })
      .onConflictDoNothing();
    const response = await as(anna, "GET", "/v1/operator/telegram");
    expect(await response.json()).toEqual({ chat: null });
  },
  "POST /v1/operator/telegram": async ({ operator: as, anna, bea }) => {
    await owner
      .insert(telegramPairing)
      .values({
        operatorId: bea.id,
        codeHash: `bea-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .onConflictDoNothing();
    const before = await pairingOf(bea.id);
    expect((await as(anna, "POST", "/v1/operator/telegram", {})).status).toBe(200);
    expect(await pairingOf(bea.id)).toEqual(before);
  },
  "DELETE /v1/operator/telegram": async ({ operator: as, anna, bea }) => {
    await owner
      .insert(telegramChat)
      .values({ operatorId: bea.id, chatId: "1", chatName: "Bea's chat" })
      .onConflictDoNothing();
    expect((await as(anna, "DELETE", "/v1/operator/telegram")).status).toBe(200);
    expect(
      await owner.select().from(telegramChat).where(eq(telegramChat.operatorId, bea.id)),
    ).toHaveLength(1);
  },
  "DELETE /v1/operator/telegram/pairing": async ({ operator: as, anna, bea }) => {
    const pending = { codeHash: `bea-${randomUUID()}`, expiresAt: new Date(Date.now() + 60_000) };
    await owner
      .insert(telegramPairing)
      .values({ operatorId: bea.id, ...pending })
      .onConflictDoUpdate({ target: telegramPairing.operatorId, set: pending });
    expect((await as(anna, "DELETE", "/v1/operator/telegram/pairing")).status).toBe(200);
    const [row] = await pairingOf(bea.id);
    expect(row?.codeHash).toBe(pending.codeHash);
  },
  "POST /v1/operator/telegram/test": async ({ operator: as, anna, bea }) => {
    const chats = [
      { operatorId: anna.id, chatId: ANNA_CHAT_ID, chatName: "Anna's chat" },
      { operatorId: bea.id, chatId: BEA_CHAT_ID, chatName: "Bea's chat" },
    ];
    for (const chat of chats) {
      await owner
        .insert(telegramChat)
        .values(chat)
        .onConflictDoUpdate({ target: telegramChat.operatorId, set: chat });
    }
    const before = telegramSent.length;
    const response = await as(anna, "POST", "/v1/operator/telegram/test", {});
    expect(await response.json()).toEqual({ sent: 1, failed: 0 });
    expect(telegramSent.slice(before)).toEqual([ANNA_CHAT_ID]);
  },
  "POST /v1/telegram/webhook": async ({ server, bea }) => {
    const before = await owner
      .select()
      .from(telegramChat)
      .where(eq(telegramChat.operatorId, bea.id));
    const response = await server.request("/v1/telegram/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "guess" },
      body: JSON.stringify({
        update_id: 1,
        message: { text: "/start guessed-code", chat: { id: 666, type: "private" } },
      }),
    });
    expect(response.status).toBe(401);
    expect(
      await owner.select().from(telegramChat).where(eq(telegramChat.operatorId, bea.id)),
    ).toEqual(before);
  },
  "POST /v1/invites/preview": async ({ server, inviteB, a, b, bea }) => {
    // A row in the other workspace whose token names this one, so the hash alone would match it.
    const token = `${a.id}.${randomUUID()}`;
    await owner.insert(invite).values({
      workspaceId: b.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      role: "member",
      email: `crossed-${randomUUID()}@example.com`,
      mailed: false,
      createdBy: bea.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const crossed = await server.request("/v1/invites/preview", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(crossed.status).toBe(404);
    const moved = inviteB.token.replace(inviteB.token.split(".")[0] ?? "", a.id);
    const response = await server.request("/v1/invites/preview", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token: moved }),
    });
    expect(response.status).toBe(404);
  },
  "POST /v1/invites/join": async ({ server, inviteB, a }) => {
    const moved = inviteB.token.replace(inviteB.token.split(".")[0] ?? "", a.id);
    const response = await server.request("/v1/invites/join", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token: moved, name: "Mover" }),
    });
    expect(response.status).toBe(404);
    const invited = await owner.select().from(operator).where(eq(operator.email, inviteB.email));
    expect(invited).toEqual([]);
  },
  "POST /v1/invites/open": async ({ server, inviteB, a, bea }) => {
    // A join link that names workspace A with workspace B's invite, as a tampered row would.
    const token = randomUUID();
    await owner.insert(verification).values({
      identifier: `invite-join:${createHash("sha256").update(token).digest("hex")}`,
      value: JSON.stringify({
        workspaceId: a.id,
        inviteHash: createHash("sha256").update(inviteB.token).digest("hex"),
        name: "Mover",
        email: bea.email,
      }),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const opened = await pressLinkButton(server, `${PUBLIC_URL}/link?for=join&token=${token}`);
    expect(opened.status).toBe(404);
    expect(await opened.json()).toMatchObject({ error: { code: "invite_invalid" } });
    expect(opened.headers.getSetCookie()).toEqual([]);
    const joined = await owner
      .select()
      .from(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, a.id), eq(workspaceMember.operatorId, bea.id)));
    expect(joined).toEqual([]);
    const [row] = await owner.select().from(invite).where(eq(invite.id, inviteB.id));
    expect(row?.usedAt).toBeNull();
    const forged = await pressLinkButton(server, `${PUBLIC_URL}/link?for=join&token=forged`);
    expect(await forged.json()).toMatchObject({ error: { code: "link_invalid" } });
  },
  "POST /v1/operator/account/delete": async ({ operator: as, anna, bea }) => {
    // With no mail server the typed email confirms, and only the caller's own email does.
    const response = await as(anna, "POST", "/v1/operator/account/delete", { email: bea.email });
    expect(response.status).toBe(400);
    const rows = await owner
      .select({ deletedAt: operator.deletedAt })
      .from(operator)
      .where(sql`${operator.id} in (${anna.id}, ${bea.id})`);
    expect(rows).toEqual([{ deletedAt: null }, { deletedAt: null }]);
  },
  "POST /v1/account/delete": async ({ server, bea }) => {
    // A join link's row that names Bea: a delete link reads only its own kind of row.
    const token = randomUUID();
    await owner.insert(verification).values({
      identifier: `invite-join:${createHash("sha256").update(token).digest("hex")}`,
      value: JSON.stringify({ operatorId: bea.id, email: bea.email }),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const response = await server.request("/v1/account/delete", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(400);
    const [row] = await owner.select().from(operator).where(eq(operator.id, bea.id));
    expect(row?.deletedAt).toBeNull();
  },
  "POST /v1/operator/invites/accept": async ({ operator: as, anna, a, inviteB }) => {
    const moved = inviteB.token.replace(inviteB.token.split(".")[0] ?? "", a.id);
    expect((await as(anna, "POST", "/v1/operator/invites/accept", { token: moved })).status).toBe(
      404,
    );
    const [row] = await owner.select().from(invite).where(eq(invite.id, inviteB.id));
    expect(row?.usedAt).toBeNull();
  },

  // ---- API keys, webhooks and MCP.
  "POST /v1/widget/:key/context": async ({ widget, a, b, one, two }) => {
    const contextOf = async (id: string) =>
      (await owner.select().from(visitor).where(eq(visitor.id, id)))[0]?.pageContext;
    const before = await contextOf(two.id);
    const context = { plan: `isolation-${randomUUID()}` };
    expect(
      (await widget(a.publicKey, "POST", "context", one.token, SITE_A, { context })).status,
    ).toBe(200);
    expect(await contextOf(one.id)).toEqual(context);
    expect(await contextOf(two.id)).toEqual(before);
    expect(
      (await widget(b.publicKey, "POST", "context", one.token, SITE_B, { context })).status,
    ).toBe(401);
  },
  "GET /v1/operator/workspaces/:workspaceId/api-keys": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/api-keys"))).status).toBe(404);
    const text = await (await as(anna, "GET", inWorkspace(a.id, "/api-keys"))).text();
    expect(text).toContain("Helper A");
    expect(text).not.toContain("Helper B");
    // A key never manages keys, and never reaches the other workspace.
    expect((await withKey(keyA.token, "GET", inWorkspace(a.id, "/api-keys"))).status).toBe(403);
    expect((await withKey(keyA.token, "GET", inWorkspace(b.id, "/conversations"))).status).toBe(
      404,
    );
    expect((await withKey(keyA.token, "GET", "/v1/operator/me")).status).toBe(403);
  },
  "POST /v1/operator/workspaces/:workspaceId/api-keys": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA } = world;
    const body = { name: "Crossing" };
    expect((await as(anna, "POST", inWorkspace(b.id, "/api-keys"), body)).status).toBe(404);
    expect((await withKey(keyA.token, "POST", inWorkspace(a.id, "/api-keys"), body)).status).toBe(
      403,
    );
    const rows = await owner.select().from(apiKey).where(eq(apiKey.workspaceId, b.id));
    expect(rows.map((row) => row.name)).not.toContain("Crossing");
  },
  "DELETE /v1/operator/workspaces/:workspaceId/api-keys/:keyId": async (world) => {
    const { operator: as, withKey, anna, a, b, keyB } = world;
    expect((await as(anna, "DELETE", inWorkspace(a.id, `/api-keys/${keyB.id}`))).status).toBe(200);
    expect((await as(anna, "DELETE", inWorkspace(b.id, `/api-keys/${keyB.id}`))).status).toBe(404);
    const [row] = await owner.select().from(apiKey).where(eq(apiKey.id, keyB.id));
    expect(row?.revokedAt).toBeNull();
    expect((await withKey(keyB.token, "GET", inWorkspace(b.id, "/conversations"))).status).toBe(
      200,
    );
  },
  "GET /v1/operator/workspaces/:workspaceId/saved-replies": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, replyB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/saved-replies"))).status).toBe(404);
    expect((await withKey(keyA.token, "GET", inWorkspace(b.id, "/saved-replies"))).status).toBe(
      404,
    );
    const own = await as(anna, "GET", inWorkspace(a.id, "/saved-replies"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(replyB.body);
    const keyed = await withKey(keyA.token, "GET", inWorkspace(a.id, "/saved-replies"));
    expect(await okText(keyed)).not.toContain(replyB.body);
  },
  "POST /v1/operator/workspaces/:workspaceId/saved-replies": async ({ operator: as, anna, b }) => {
    const body = { shortcut: "crossing", body: "planted across" };
    expect((await as(anna, "POST", inWorkspace(b.id, "/saved-replies"), body)).status).toBe(404);
    const rows = await owner.select().from(savedReply).where(eq(savedReply.workspaceId, b.id));
    expect(rows.map((row) => row.shortcut)).not.toContain("crossing");
  },
  "PATCH /v1/operator/workspaces/:workspaceId/saved-replies/:savedReplyId": async (world) => {
    const path = `/saved-replies/${world.replyB.id}`;
    await refusedInBoth(world, "PATCH", path, () => savedReplyRow(world.replyB.id), {
      body: "changed across",
    });
  },
  "DELETE /v1/operator/workspaces/:workspaceId/saved-replies/:savedReplyId": async (world) => {
    const path = `/saved-replies/${world.replyB.id}`;
    await refusedInBoth(world, "DELETE", path, () => savedReplyRow(world.replyB.id));
  },
  "GET /v1/operator/workspaces/:workspaceId/labels/usage": async ({
    operator: as,
    anna,
    a,
    b,
    labelB,
  }) => {
    const own = await as(anna, "GET", inWorkspace(a.id, "/labels/usage"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(labelB.name);
    expect((await as(anna, "GET", inWorkspace(b.id, "/labels/usage"))).status).toBe(404);
  },
  "GET /v1/operator/workspaces/:workspaceId/labels": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, labelB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/labels"))).status).toBe(404);
    expect((await withKey(keyA.token, "GET", inWorkspace(b.id, "/labels"))).status).toBe(404);
    const own = await as(anna, "GET", inWorkspace(a.id, "/labels"));
    expect(own.status).toBe(200);
    expect(await own.text()).not.toContain(labelB.name);
    const keyed = await withKey(keyA.token, "GET", inWorkspace(a.id, "/labels"));
    expect(await okText(keyed)).not.toContain(labelB.name);
  },
  "POST /v1/operator/workspaces/:workspaceId/labels": async ({ operator: as, anna, b }) => {
    expect((await as(anna, "POST", inWorkspace(b.id, "/labels"), { name: "Planted" })).status).toBe(
      404,
    );
    const rows = await owner.select().from(label).where(eq(label.workspaceId, b.id));
    expect(rows.map((row) => row.name)).not.toContain("Planted");
  },
  "PATCH /v1/operator/workspaces/:workspaceId/labels/:labelId": async (world) => {
    const path = `/labels/${world.labelB.id}`;
    await refusedInBoth(world, "PATCH", path, () => labelRow(world.labelB.id), {
      name: "Renamed across",
    });
  },
  "DELETE /v1/operator/workspaces/:workspaceId/labels/:labelId": async (world) => {
    await refusedInBoth(world, "DELETE", `/labels/${world.labelB.id}`, () =>
      labelRow(world.labelB.id),
    );
  },
  "PUT /v1/operator/workspaces/:workspaceId/conversations/:conversationId/labels/:labelId": async ({
    operator: as,
    withKey,
    anna,
    a,
    keyA,
    one,
    other,
    labelA,
    labelB,
  }) => {
    // Their conversation with our label, and our conversation with their label.
    for (const [conversationId, labelId] of [
      [other.conversationId, labelA.id],
      [one.conversationId, labelB.id],
    ]) {
      const path = inWorkspace(a.id, `/conversations/${conversationId}/labels/${labelId}`);
      expect((await as(anna, "PUT", path)).status).toBe(404);
      expect((await withKey(keyA.token, "PUT", path)).status).toBe(404);
    }
    const rows = await owner
      .select()
      .from(conversationLabel)
      .where(eq(conversationLabel.labelId, labelB.id));
    expect(rows.map((row) => row.conversationId)).not.toContain(one.conversationId);
    const theirs = await owner
      .select()
      .from(conversationLabel)
      .where(eq(conversationLabel.conversationId, other.conversationId));
    expect(theirs.map((row) => row.labelId)).not.toContain(labelA.id);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/conversations/:conversationId/labels/:labelId":
    async ({ operator: as, withKey, anna, a, b, keyA, other, labelB }) => {
      const onTheirs = `/conversations/${other.conversationId}/labels/${labelB.id}`;
      for (const space of [a.id, b.id]) {
        expect((await as(anna, "DELETE", inWorkspace(space, onTheirs))).status).toBe(404);
        expect((await withKey(keyA.token, "DELETE", inWorkspace(space, onTheirs))).status).toBe(
          404,
        );
      }
      const rows = await owner
        .select()
        .from(conversationLabel)
        .where(eq(conversationLabel.conversationId, other.conversationId));
      expect(rows.map((row) => row.labelId)).toContain(labelB.id);
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/bulk": async (world) => {
    const { operator: as, anna, a, b, other, labelB } = world;
    const ids = [other.conversationId];
    const bulk = (space: string, body: Record<string, unknown>) =>
      as(anna, "POST", inWorkspace(space, "/conversations/bulk"), {
        ...body,
        conversationIds: ids,
      });
    for (const action of ["close", "mark_read", "delete"]) {
      expect((await bulk(b.id, { action })).status).toBe(404);
      const answer = await bulk(a.id, { action });
      expect(await answer.json()).toEqual({
        results: [{ conversationId: other.conversationId, result: "not_found" }],
      });
    }
    expect((await bulk(a.id, { action: "assign", operatorId: anna.id })).status).toBe(200);
    expect((await bulk(a.id, { action: "label", labelId: labelB.id })).status).toBe(404);
    const row = await conversationById(other.conversationId);
    expect(row).toMatchObject({ status: "open", assigneeOperatorId: null });
  },
  "GET /v1/operator/workspaces/:workspaceId/webhooks": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, hookB } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/webhooks"))).status).toBe(404);
    const text = await okText(await as(anna, "GET", inWorkspace(a.id, "/webhooks")));
    expect(text).not.toContain(hookB.url);
    expect(text).not.toContain(hookB.secret);
    expect((await withKey(keyA.token, "GET", inWorkspace(a.id, "/webhooks"))).status).toBe(403);
  },
  "POST /v1/operator/workspaces/:workspaceId/webhooks": async ({ operator: as, anna, b }) => {
    const body = { url: "https://93.184.215.14/crossing", events: ["message.created"] };
    expect((await as(anna, "POST", inWorkspace(b.id, "/webhooks"), body)).status).toBe(404);
    const rows = await owner.select().from(webhook).where(eq(webhook.workspaceId, b.id));
    expect(rows.map((row) => row.url)).not.toContain(body.url);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/webhooks/:webhookId": async (world) => {
    const path = `/webhooks/${world.hookB.id}`;
    const body = { url: "https://93.184.215.14/stolen" };
    await refusedInBoth(world, "PATCH", path, () => webhookRow(world.hookB.id), body);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/webhooks/:webhookId": async (world) => {
    const { operator: as, anna, a, b, hookB } = world;
    expect((await as(anna, "DELETE", inWorkspace(a.id, `/webhooks/${hookB.id}`))).status).toBe(200);
    expect((await as(anna, "DELETE", inWorkspace(b.id, `/webhooks/${hookB.id}`))).status).toBe(404);
    expect(await owner.select().from(webhook).where(eq(webhook.id, hookB.id))).toHaveLength(1);
  },
  "POST /v1/operator/workspaces/:workspaceId/webhooks/:webhookId/rotate-secret": async (world) => {
    const path = `/webhooks/${world.hookB.id}/rotate-secret`;
    await refusedInBoth(world, "POST", path, () => webhookRow(world.hookB.id), {});
  },
  "POST /v1/operator/workspaces/:workspaceId/webhooks/:webhookId/test": async (world) => {
    const { operator: as, anna, a, b, hookB } = world;
    for (const space of [a.id, b.id]) {
      const path = inWorkspace(space, `/webhooks/${hookB.id}/test`);
      expect((await as(anna, "POST", path, {})).status).toBe(404);
    }
  },
  "GET /v1/operator/workspaces/:workspaceId/webhooks/:webhookId/deliveries": async (world) => {
    const { operator: as, anna, a, b, hookB } = world;
    const own = await as(anna, "GET", inWorkspace(a.id, `/webhooks/${hookB.id}/deliveries`));
    expect(await own.json()).toEqual({ deliveries: [] });
    expect(
      (await as(anna, "GET", inWorkspace(b.id, `/webhooks/${hookB.id}/deliveries`))).status,
    ).toBe(404);
  },
  "POST /v1/operator/workspaces/:workspaceId/webhooks/:webhookId/deliveries/:deliveryId/replay":
    async (world) => {
      const { operator: as, withKey, anna, a, b, hookB, other, setupA } = world;
      const [delivery] = await owner
        .insert(webhookDelivery)
        .values({
          workspaceId: b.id,
          webhookId: hookB.id,
          eventId: randomUUID(),
          type: "message.created",
          conversationId: other.conversationId,
          finishedAt: new Date(),
          outcome: "sent",
        })
        .returning({ id: webhookDelivery.id });
      const path = (space: string) =>
        inWorkspace(space, `/webhooks/${hookB.id}/deliveries/${delivery?.id}/replay`);
      expect((await as(anna, "POST", path(a.id), {})).status).toBe(404);
      expect((await as(anna, "POST", path(b.id), {})).status).toBe(404);
      expect((await withKey(setupA.token, "POST", path(a.id), {})).status).toBe(404);
      expect((await withKey(setupA.token, "POST", path(b.id), {})).status).toBe(404);
      const rows = await owner
        .select()
        .from(webhookDelivery)
        .where(eq(webhookDelivery.webhookId, hookB.id));
      expect(rows).toHaveLength(1);
    },
  "GET /v1/operator/workspaces/:workspaceId/install/snippet": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    const path = (space: string) => inWorkspace(space, "/install/snippet?framework=html");
    expect((await as(anna, "GET", path(b.id))).status).toBe(404);
    expect((await withKey(setupA.token, "GET", path(b.id))).status).toBe(404);
    const own = await (await withKey(setupA.token, "GET", path(a.id))).text();
    expect(own).toContain(a.publicKey);
    expect(own).not.toContain(b.publicKey);
  },
  "GET /v1/operator/workspaces/:workspaceId/install/check": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/install/check"))).status).toBe(404);
    expect((await withKey(setupA.token, "GET", inWorkspace(b.id, "/install/check"))).status).toBe(
      404,
    );
    // B's site loads B's widget, and A's check must not show it, nor B's refusals. A's own
    // refusals may name B's site: other attacks call A's widget from there.
    await world.widget(b.publicKey, "POST", "beat", null, SITE_B, {
      tab: "isolationbeat",
      page: `${SITE_B}/`,
    });
    await world.widget(b.publicKey, "POST", "beat", null, "https://refused-in-b.example.com", {
      tab: "isolationbeat",
      page: "https://refused-in-b.example.com/",
    });
    const own = await (
      await withKey(setupA.token, "GET", inWorkspace(a.id, "/install/check"))
    ).text();
    const { sites } = JSON.parse(own) as { sites: { origin: string }[] };
    expect(sites.map((site) => site.origin)).not.toContain(SITE_B);
    expect(own).not.toContain("refused-in-b");
  },
  "GET /v1/operator/workspaces/:workspaceId/install/identity": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    const path = (space: string) => inWorkspace(space, "/install/identity?language=typescript");
    expect((await as(anna, "GET", path(b.id))).status).toBe(404);
    expect((await withKey(setupA.token, "GET", path(b.id))).status).toBe(404);
    const own = await (await withKey(setupA.token, "GET", path(a.id))).text();
    expect(own).toContain(a.publicKey);
    expect(own).not.toContain(b.publicKey);
    expect(own).not.toContain(a.signingSecret);
  },
  "GET /v1/operator/workspaces/:workspaceId/sites": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA, keyA } = world;
    expect((await as(anna, "GET", inWorkspace(b.id, "/sites"))).status).toBe(404);
    expect((await withKey(setupA.token, "GET", inWorkspace(b.id, "/sites"))).status).toBe(404);
    expect((await withKey(keyA.token, "GET", inWorkspace(a.id, "/sites"))).status).toBe(403);
    const own = await okText(await withKey(setupA.token, "GET", inWorkspace(a.id, "/sites")));
    expect(own).not.toContain(SITE_B);
  },
  "POST /v1/operator/workspaces/:workspaceId/sites": async (world) => {
    const { operator: as, withKey, anna, b, setupA } = world;
    const body = { origin: "https://crossing.example.com" };
    expect((await as(anna, "POST", inWorkspace(b.id, "/sites"), body)).status).toBe(404);
    expect((await withKey(setupA.token, "POST", inWorkspace(b.id, "/sites"), body)).status).toBe(
      404,
    );
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.allowedOrigins).toEqual([SITE_B]);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/sites": async (world) => {
    const { operator: as, withKey, anna, b, setupA } = world;
    const path = inWorkspace(b.id, `/sites?origin=${encodeURIComponent(SITE_B)}`);
    expect((await as(anna, "DELETE", path)).status).toBe(404);
    expect((await withKey(setupA.token, "DELETE", path)).status).toBe(404);
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.allowedOrigins).toEqual([SITE_B]);
  },
  "POST /v1/operator/workspaces/:workspaceId/test-visitors/messages": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA, other } = world;
    const body = { body: "crossing as a test" };
    expect(
      (await as(anna, "POST", inWorkspace(b.id, "/test-visitors/messages"), body)).status,
    ).toBe(404);
    const path = (space: string) => inWorkspace(space, "/test-visitors/messages");
    expect((await withKey(setupA.token, "POST", path(b.id), body)).status).toBe(404);
    // B's conversation is not a test conversation of A's.
    const into = await withKey(setupA.token, "POST", path(a.id), {
      ...body,
      conversationId: other.conversationId,
    });
    expect(into.status).toBe(404);
  },
  "DELETE /v1/operator/workspaces/:workspaceId/test-visitors": async (world) => {
    const { operator: as, withKey, anna, a, b, setupA } = world;
    const [testInB] = await owner
      .insert(visitor)
      .values({ workspaceId: b.id, tokenHash: randomUUID(), isTest: true })
      .returning({ id: visitor.id });
    expect((await as(anna, "DELETE", inWorkspace(b.id, "/test-visitors"))).status).toBe(404);
    expect(
      (await withKey(setupA.token, "DELETE", inWorkspace(b.id, "/test-visitors"))).status,
    ).toBe(404);
    expect(
      (await withKey(setupA.token, "DELETE", inWorkspace(a.id, "/test-visitors"))).status,
    ).toBe(200);
    expect(
      await owner
        .select()
        .from(visitor)
        .where(eq(visitor.id, testInB?.id ?? "")),
    ).toHaveLength(1);
  },
  "GET /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    for (const id of [a.id, b.id]) {
      const path = inWorkspace(id, `/conversations/${other.conversationId}/drafts`);
      expect((await as(anna, "GET", path)).status).toBe(404);
    }
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts/:draftId/send":
    async ({ operator: as, anna, a, b, other, keyB }) => {
      const draft = await draftIn(b.id, other.conversationId, keyB.id);
      for (const id of [a.id, b.id]) {
        const path = inWorkspace(id, `/conversations/${other.conversationId}/drafts/${draft}/send`);
        expect((await as(anna, "POST", path, {})).status).toBe(404);
      }
      const [row] = await owner.select().from(draftReply).where(eq(draftReply.id, draft));
      expect(row?.resolved).toBeNull();
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts/:draftId/discard":
    async ({ operator: as, anna, a, b, one, other, keyB }) => {
      const draft = await draftIn(b.id, other.conversationId, keyB.id);
      for (const path of [
        inWorkspace(a.id, `/conversations/${other.conversationId}/drafts/${draft}/discard`),
        inWorkspace(b.id, `/conversations/${other.conversationId}/drafts/${draft}/discard`),
        // Its own conversation, with the other workspace's draft.
        inWorkspace(a.id, `/conversations/${one.conversationId}/drafts/${draft}/discard`),
      ]) {
        expect((await as(anna, "POST", path)).status).toBe(404);
      }
      const [row] = await owner.select().from(draftReply).where(eq(draftReply.id, draft));
      expect(row?.resolved).toBeNull();
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts/:draftId/change-requests":
    async ({ operator: as, anna, a, b, one, other, keyB }) => {
      const draft = await draftIn(b.id, other.conversationId, keyB.id);
      const ask = { clientId: randomUUID(), instruction: "shorter" };
      for (const path of [
        inWorkspace(a.id, `/conversations/${other.conversationId}/drafts/${draft}/change-requests`),
        inWorkspace(b.id, `/conversations/${other.conversationId}/drafts/${draft}/change-requests`),
        inWorkspace(a.id, `/conversations/${one.conversationId}/drafts/${draft}/change-requests`),
      ]) {
        expect((await as(anna, "POST", path, ask)).status).toBe(404);
      }
      const asked = await owner
        .select()
        .from(draftChangeRequest)
        .where(eq(draftChangeRequest.draftId, draft));
      expect(asked).toEqual([]);
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts/:draftId/change-requests/:changeRequestId/cancel":
    async ({ operator: as, anna, bea, a, b, one, other, keyB }) => {
      const draft = await draftIn(b.id, other.conversationId, keyB.id);
      const [asked] = await owner
        .insert(draftChangeRequest)
        .values({
          workspaceId: b.id,
          draftId: draft,
          operatorId: bea.id,
          clientId: randomUUID(),
          instruction: "shorter",
        })
        .returning({ id: draftChangeRequest.id });
      const request = asked?.id ?? "";
      const cancel = (conversationId: string) =>
        `/conversations/${conversationId}/drafts/${draft}/change-requests/${request}/cancel`;
      for (const path of [
        inWorkspace(a.id, cancel(other.conversationId)),
        inWorkspace(b.id, cancel(other.conversationId)),
        inWorkspace(a.id, cancel(one.conversationId)),
      ]) {
        expect((await as(anna, "POST", path)).status).toBe(404);
      }
      const [row] = await owner
        .select()
        .from(draftChangeRequest)
        .where(eq(draftChangeRequest.id, request));
      expect(row?.status).toBe("pending");
    },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/drafts": async ({
    withKey,
    a,
    b,
    one,
    other,
    keyA,
    keyB,
  }) => {
    const newestIn = async (conversationId: string) => {
      const [newest] = await owner
        .select({ id: message.id })
        .from(message)
        .where(eq(message.conversationId, conversationId))
        .orderBy(desc(message.seq))
        .limit(1);
      return newest?.id;
    };
    const afterMessageId = await newestIn(other.conversationId);
    const body = { clientId: randomUUID(), body: "crossed draft", afterMessageId };
    for (const [id, chat] of [
      [a.id, other],
      [b.id, other],
      [a.id, one],
    ] as const) {
      const path = inWorkspace(id, `/conversations/${chat.conversationId}/drafts`);
      expect((await withKey(keyA.token, "POST", path, body)).status).toBe(404);
    }
    // Another workspace's draft cannot be replaced.
    const theirs = await draftIn(b.id, other.conversationId, keyB.id);
    const own = inWorkspace(a.id, `/conversations/${one.conversationId}/drafts`);
    const replace = {
      ...body,
      afterMessageId: await newestIn(one.conversationId),
      replacesDraftId: theirs,
    };
    expect((await withKey(keyA.token, "POST", own, replace)).status).toBe(404);
    const made = await owner.select().from(draftReply).where(eq(draftReply.body, "crossed draft"));
    expect(made).toEqual([]);
    const [kept] = await owner.select().from(draftReply).where(eq(draftReply.id, theirs));
    expect(kept?.resolved).toBeNull();
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/handoff": async ({
    withKey,
    a,
    b,
    bea,
    one,
    other,
    keyA,
  }) => {
    const body = { clientId: randomUUID(), reason: "crossing", visitorMessage: "crossing over" };
    for (const id of [a.id, b.id]) {
      const path = inWorkspace(id, `/conversations/${other.conversationId}/handoff`);
      expect((await withKey(keyA.token, "POST", path, body)).status).toBe(404);
    }
    // Bea is real, and only in the other workspace.
    const own = inWorkspace(a.id, `/conversations/${one.conversationId}/handoff`);
    const toBea = { clientId: randomUUID(), reason: "crossing", operatorId: bea.id };
    expect((await withKey(keyA.token, "POST", own, toBea)).status).toBe(400);
    const row = await conversationById(other.conversationId);
    expect(row?.humanSince).toBeNull();
    expect(await owner.select().from(message).where(eq(message.body, "crossing over"))).toEqual([]);
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/give-back": async ({
    operator: as,
    anna,
    a,
    b,
    other,
  }) => {
    const since = new Date("2026-01-02T03:04:05.000Z");
    await owner
      .update(conversation)
      .set({ humanSince: since })
      .where(eq(conversation.id, other.conversationId));
    for (const id of [a.id, b.id]) {
      const path = inWorkspace(id, `/conversations/${other.conversationId}/give-back`);
      expect((await as(anna, "POST", path)).status).toBe(404);
    }
    const row = await conversationById(other.conversationId);
    expect(row?.humanSince).toEqual(since);
    await owner
      .update(conversation)
      .set({ humanSince: null })
      .where(eq(conversation.id, other.conversationId));
  },
  "PUT /v1/operator/workspaces/:workspaceId/bots-paused": async ({
    operator: as,
    anna,
    sam,
    a,
    b,
  }) => {
    expect(
      (await as(anna, "PUT", inWorkspace(b.id, "/bots-paused"), { paused: true })).status,
    ).toBe(404);
    // Sam owns A and manages B, so the pause must stay in the workspace he chose.
    expect((await as(sam, "PUT", inWorkspace(a.id, "/bots-paused"), { paused: true })).status).toBe(
      200,
    );
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.botsPausedAt).toBeNull();
    await as(sam, "PUT", inWorkspace(a.id, "/bots-paused"), { paused: false });
  },
  "POST /v1/operator/workspaces/:workspaceId/conversations/:conversationId/typing": async ({
    withKey,
    a,
    b,
    other,
    keyA,
  }) => {
    for (const id of [a.id, b.id]) {
      const path = inWorkspace(id, `/conversations/${other.conversationId}/typing`);
      expect((await withKey(keyA.token, "POST", path, { typing: true })).status).toBe(404);
    }
  },
  "GET /v1/events": async ({ withKey, keyA, other, secrets }) => {
    expect((await withKey("dk_none", "GET", "/v1/events")).status).toBe(401);
    // From the start of the feed, so anything from the other workspace would show.
    const own = await withKey(keyA.token, "GET", "/v1/events?after=1.0");
    expect(own.status).toBe(200);
    const text = await readStream(own);
    expect(text).toContain("message.created");
    expect(text).not.toContain(other.conversationId);
    expect(text).not.toContain(secrets.b);
  },
  "POST /v1/mcp": async (world) => {
    const { withKey, keyA, grantA, other, secrets } = world;
    const call = (name: string, args: Record<string, unknown>) =>
      callTool(world.server, keyA.token, name, args);
    const crossing = { conversationId: other.conversationId, clientId: randomUUID() };
    for (const [name, args] of [
      ["list_conversations", {}],
      ["list_conversations", { status: "closed" }],
      ["search_conversations", { q: "written" }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(false);
      const text = JSON.stringify(result);
      expect(text).not.toContain(other.conversationId);
      expect(text).not.toContain(secrets.b);
      if (name === "search_conversations") expect(text).toContain("written by one");
    }
    await setupToolsStayHome(world);
    for (const [name, args] of [
      ["get_conversation", { conversationId: other.conversationId }],
      ["reply", { ...crossing, body: "crossing" }],
      ["get_contact", { conversationId: other.conversationId }],
      ["get_contact", { visitorId: other.id }],
      ["add_note", { ...crossing, body: "crossing" }],
      ["hand_off", { ...crossing, reason: "crossing" }],
      ["set_typing", { conversationId: other.conversationId }],
    ] as const) {
      const answer = await call(name, args);
      expect(answer.isError, name).toBe(true);
      expect(answer.content[0]?.text, name).toMatch(/^not_found/);
    }
    for (const [name, args] of [
      ["list_drafts", { status: "all" }],
      ["wait_for_events", { cursor: "1.0", timeoutSeconds: 1 }],
      ["list_contacts", {}],
      ["search_contacts", { q: "written" }],
      ["get_live_visitors", {}],
      ["get_analytics", { days: 90 }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(false);
      const text = JSON.stringify(result);
      expect(text, name).not.toContain(other.conversationId);
      expect(text, name).not.toContain(other.id);
      expect(text, name).not.toContain(secrets.b);
    }
    const members = JSON.stringify(await call("list_members", {}));
    expect(members).toContain(world.anna.id);
    expect(members).not.toContain(world.bea.id);
    expect(members).not.toContain(world.bea.email);
    // An access token renamed to another workspace finds nothing.
    const renamed = grantA.access.replace(grantA.access.slice(4, 40), world.b.id);
    const crossedGrant = await withKey(renamed, "POST", "/v1/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    expect(crossedGrant.status).toBe(401);
    const bare = await withKey("dk_none", "POST", "/v1/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    expect(bare.status).toBe(401);
  },
  "GET /v1/mcp": async ({ withKey, keyA }) => {
    expect((await withKey(keyA.token, "GET", "/v1/mcp")).status).toBe(405);
  },
  "DELETE /v1/mcp": async ({ withKey, keyA }) => {
    expect((await withKey(keyA.token, "DELETE", "/v1/mcp")).status).toBe(405);
  },

  // ---- OAuth.
  "POST /v1/oauth/register": async ({ server, a, secrets }) => {
    // Registration stores nothing and names no workspace.
    const before = await owner.select().from(apiKey);
    const answer = await server.request("/v1/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1/cb"] }),
    });
    expect(answer.status).toBe(201);
    const text = await answer.text();
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(secrets.b);
    expect(await owner.select().from(apiKey)).toHaveLength(before.length);
  },
  "POST /v1/oauth/token": async ({ server, withKey, b, grantA, grantB }) => {
    // A's tokens renamed to B's workspace find nothing there.
    const refresh = grantA.refresh.replace(grantA.refresh.slice(4, 40), b.id);
    const answer = await oauthForm(server, "/v1/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: refresh,
    });
    expect(((await answer.json()) as { error: string }).error).toBe("invalid_grant");
    const code = grantA.access.replace("dko_", "dkc_").replace(grantA.access.slice(4, 40), b.id);
    const exchanged = await oauthForm(server, "/v1/oauth/token", {
      grant_type: "authorization_code",
      code,
      code_verifier: "x".repeat(43),
      client_id: grantB.clientId,
      redirect_uri: "http://127.0.0.1/cb",
    });
    expect(((await exchanged.json()) as { error: string }).error).toBe("invalid_grant");
    expect((await withKey(grantB.access, "GET", inWorkspace(b.id, "/conversations"))).status).toBe(
      200,
    );
  },
  // A renamed token finds nothing, and another client cannot end B's grant.
  "POST /v1/oauth/revoke": async ({ server, withKey, b, grantA, grantB }) => {
    const renamed = grantA.access.replace(grantA.access.slice(4, 40), b.id);
    for (const form of [
      { token: renamed },
      { token: grantB.access, client_id: "https://other.example/client" },
    ]) {
      expect((await oauthForm(server, "/v1/oauth/revoke", form)).status).toBe(200);
    }
    expect((await withKey(grantB.access, "GET", inWorkspace(b.id, "/conversations"))).status).toBe(
      200,
    );
  },
  "GET /v1/operator/oauth/authorize-info": async (world) => {
    const { operator: as, withKey, sam, anna, a, b, keyA, grantA } = world;
    const { query } = authorizeQuery(world.oauthClientId);
    const path = `/v1/operator/oauth/authorize-info?${query}`;
    const listed = async (who: { cookie: string }) =>
      ((await (await as(who, "GET", path)).json()) as { workspaces: { id: string }[] }).workspaces
        .map((one) => one.id)
        .sort();
    expect(await listed(anna)).toEqual([a.id]);
    // Sam manages both, and sees no workspace he is not in.
    expect(await listed(sam)).toEqual([a.id, b.id].sort());
    for (const token of [keyA.token, grantA.access]) {
      expect((await withKey(token, "GET", path)).status).toBe(403);
    }
  },
  "POST /v1/operator/oauth/deny": async (world) => {
    const { operator: as, withKey, anna, keyA, grantA } = world;
    const { query } = authorizeQuery(world.oauthClientId);
    expect((await as(anna, "POST", "/v1/operator/oauth/deny", { request: query })).status).toBe(
      200,
    );
    for (const token of [keyA.token, grantA.access]) {
      expect(
        (await withKey(token, "POST", "/v1/operator/oauth/deny", { request: query })).status,
      ).toBe(403);
    }
  },
  "POST /v1/operator/workspaces/:workspaceId/oauth/grants": async (world) => {
    const { operator: as, withKey, anna, a, b, keyA, grantA } = world;
    const inB = async () => owner.select().from(apiKey).where(eq(apiKey.workspaceId, b.id));
    const before = await inB();
    const body = { request: authorizeQuery(world.oauthClientId).query, level: "setup" };
    expect((await as(anna, "POST", inWorkspace(b.id, "/oauth/grants"), body)).status).toBe(404);
    for (const token of [keyA.token, grantA.access]) {
      expect((await withKey(token, "POST", inWorkspace(a.id, "/oauth/grants"), body)).status).toBe(
        403,
      );
    }
    expect(await inB()).toEqual(before);
  },
  "PATCH /v1/operator/workspaces/:workspaceId/api-keys/:keyId": async (world) => {
    const { withKey, a, keyA, keyB } = world;
    const body = { name: "Stolen", replyMode: "send" };
    const keyBRow = () => owner.select().from(apiKey).where(eq(apiKey.id, keyB.id));
    await refusedInBoth(world, "PATCH", `/api-keys/${keyB.id}`, keyBRow, body);
    expect(
      (await withKey(keyA.token, "PATCH", inWorkspace(a.id, `/api-keys/${keyA.id}`), body)).status,
    ).toBe(403);
    expect((await keyBRow())[0]?.name).toBe("Helper B");
  },
};

/** A Setup key's MCP tools, aimed at the other workspace's conversation, webhook and sites. */
async function setupToolsStayHome({ server, setupA, other, hookB, a, b }: World) {
  const call = (name: string, args: Record<string, unknown>) =>
    callTool(server, setupA.token, name, args);
  const into = await call("send_test_message", {
    body: "crossing",
    conversationId: other.conversationId,
  });
  expect(into.structuredContent).toMatchObject({ error: { code: "not_found" } });
  const listed = await call("list_webhook_deliveries", { webhookId: hookB.id });
  expect(listed.structuredContent).toEqual({ deliveries: [] });
  const replayed = await call("replay_webhook_delivery", {
    webhookId: hookB.id,
    deliveryId: randomUUID(),
  });
  expect(replayed.structuredContent).toMatchObject({ error: { code: "not_found" } });
  for (const [name, args] of [
    ["verify_install", {}],
    ["list_allowed_sites", {}],
    ["get_install_snippet", { framework: "html" }],
    ["get_appearance", {}],
    ["get_identity_setup", { language: "go" }],
  ] as const) {
    const result = await call(name, args);
    expect(result.isError, name).toBe(false);
    const text = JSON.stringify(result);
    expect(text).not.toContain("refused-in-b");
    expect(text).not.toContain(b.publicKey);
    expect(text).not.toContain(a.signingSecret);
  }
  const removed = await call("remove_allowed_site", { origin: SITE_B });
  expect(removed).toMatchObject({ isError: false, structuredContent: { sites: [SITE_A] } });
  const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
  expect(row?.allowedOrigins).toEqual([SITE_B]);

  await owner.insert(visitor).values(
    [a, b].map(({ id }) => ({
      workspaceId: id,
      tokenHash: randomUUID(),
      isTest: true,
    })),
  );
  const testVisitors = (workspaceId: string) =>
    owner
      .select({ id: visitor.id })
      .from(visitor)
      .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.isTest, true)))
      .orderBy(visitor.id);
  const before = await testVisitors(b.id);
  expect(before.length).toBeGreaterThan(0);
  const deleted = await call("delete_test_visitors", {});
  expect(deleted).toMatchObject({ isError: false, structuredContent: { deleted: 1 } });
  expect(await testVisitors(a.id)).toEqual([]);
  expect(await testVisitors(b.id)).toEqual(before);
}

const pushed: string[] = [];
const telegramSent: string[] = [];
const ANNA_CHAT_ID = "1001";
const BEA_CHAT_ID = "1002";
/** A bot whose Telegram answers every call, so the routes run without the network. */
const telegramBot = () =>
  createTelegramBot({
    token: "123:isolation",
    publicUrl: PUBLIC_URL,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sendMessage")) {
        telegramSent.push(String(JSON.parse(String(init?.body)).chat_id));
      }
      return Response.json({ ok: true, result: { username: "dinghy_bot" } });
    }) as typeof fetch,
  });
const signer = createUploads({
  store: localStore(tmpdir()),
  secret: AUTH_SECRET,
  publicUrl: PUBLIC_URL,
});

async function buildWorld(db: Database): Promise<World> {
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const directory = await mkdtemp(join(tmpdir(), "dinghy-isolation-"));
  uploadDirs.push(directory);
  const uploads = createUploads({
    store: localStore(directory),
    secret: AUTH_SECRET,
    publicUrl: PUBLIC_URL,
  });
  const server = createApp({
    alerts: {
      push: createPush(pushKeys, (async (url: string) => {
        pushed.push(url);
        return new Response(null, { status: 201 });
      }) as typeof fetch),
      nativePush: {
        providers: ["apns", "fcm"],
        async send() {
          return "sent";
        },
      },
      telegram: telegramBot(),
      emailAvailable: true,
      secret: AUTH_SECRET,
    },
    auth,
    db,
    uploads,
    inboundEmail: INBOUND,
    shipmailSending: SENDING,
    logger,
    valkey,
    checks: { postgres: async () => {}, valkey: async () => {} },
    stream: { heartbeatMs: 25_000, lifetimeMs: 60_000 },
  });
  const decoy = await createWorkspace(db, "Decoy", [SITE_A, SITE_B]);
  await owner
    .update(workspace)
    .set({ feedGeneration: 7, eventSeq: 5000n })
    .where(eq(workspace.id, decoy.id));
  const a = await createWorkspace(db, "Acme", [SITE_A]);
  const b = await createWorkspace(db, "Beta", [SITE_B]);

  const person = (workspaceId: string, name: string) =>
    signedInOperator({
      app: server,
      auth,
      owner,
      name,
      workspaceId,
    });

  const widget: World["widget"] = (key, method, path, token, origin, body) =>
    Promise.resolve(
      server.request(`/v1/widget/${key}/${path}`, {
        method,
        headers: {
          origin,
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  const visitorIn = async (space: NewWorkspace, site: string, text: string) => {
    const created = await widget(space.publicKey, "POST", "visitors", null, site);
    const { visitorId, token } = (await created.json()) as { visitorId: string; token: string };
    const sent = await widget(space.publicKey, "POST", "messages", token, site, {
      clientId: randomUUID(),
      body: text,
    });
    const { conversationId } = (await sent.json()) as { conversationId: string };
    const uploaded = await server.request(
      `/v1/widget/${space.publicKey}/uploads?clientId=${randomUUID()}`,
      {
        method: "POST",
        headers: { origin: site, authorization: `Bearer ${token}`, "content-type": "image/png" },
        body: await png(),
      },
    );
    const { attachment } = (await uploaded.json()) as { attachment: { url: string } };
    // A page in the visitor's journey, whose title holds their secret.
    await widget(space.publicKey, "POST", "page", token, site, {
      page: `${site}/journey`,
      title: `${text}, the page`,
    });
    return { id: visitorId, token, conversationId, attachment };
  };

  const anna = await person(a.id, "Anna");
  const bea = await person(b.id, "Bea");
  const sam = await person(a.id, "Sam");
  await owner
    .insert(workspaceMember)
    .values({ workspaceId: b.id, operatorId: sam.id, role: "admin", alertEmail: false });
  const operatorCall: World["operator"] = async (as, method, path, body) =>
    asOperator(server, as.cookie, method, path, body);
  await owner.insert(pushSubscription).values({
    operatorId: bea.id,
    endpoint: `https://fcm.googleapis.com/fcm/send/bea-${randomUUID()}`,
    p256dh: GOOD_P256DH,
    auth: GOOD_AUTH,
  });
  const madeInvite = await operatorCall(bea, "POST", inWorkspace(b.id, "/invites"), invitation());
  const withKey: World["withKey"] = async (token, method, path, body) =>
    asKey(server, token, method, path, body);
  const madeKey = async (
    as: { cookie: string },
    space: NewWorkspace,
    name: string,
    level: "conversations" | "setup" = "conversations",
  ) =>
    (await (
      await operatorCall(as, "POST", inWorkspace(space.id, "/api-keys"), { name, level })
    ).json()) as {
      id: string;
      token: string;
    };
  const oauthClientId = await registerClient(server);
  const madeGrant = async (as: { cookie: string }, space: NewWorkspace): Promise<Grant> => {
    const clientId = oauthClientId;
    const { verifier, query } = authorizeQuery(clientId);
    const approved = await operatorCall(as, "POST", inWorkspace(space.id, "/oauth/grants"), {
      request: query,
      level: "setup",
    });
    const { redirectTo } = (await approved.json()) as { redirectTo: string };
    const answer = await oauthForm(server, "/v1/oauth/token", {
      grant_type: "authorization_code",
      code: new URL(redirectTo).searchParams.get("code") ?? "",
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: "http://127.0.0.1/cb",
    });
    const tokens = (await answer.json()) as { access_token: string; refresh_token: string };
    return { clientId, access: tokens.access_token, refresh: tokens.refresh_token };
  };
  const madeReply = await operatorCall(bea, "POST", inWorkspace(b.id, "/saved-replies"), {
    shortcut: "secret-offer",
    body: "The other workspace's secret offer",
  });
  const madeArticle = await operatorCall(bea, "POST", inWorkspace(b.id, "/articles"), {
    title: "The other workspace's secret article",
    body: "A secret",
    isPublished: true,
  });
  const madeLabel = async (as: { cookie: string }, space: NewWorkspace, name: string) =>
    (await (await operatorCall(as, "POST", inWorkspace(space.id, "/labels"), { name })).json()) as {
      id: string;
      name: string;
    };
  const madeHook = await operatorCall(bea, "POST", inWorkspace(b.id, "/webhooks"), {
    url: "https://93.184.215.14/b-hook",
    events: ["message.created"],
  });
  const one = await visitorIn(a, SITE_A, "written by one");
  const two = await visitorIn(a, SITE_A, "written by two, in the same workspace");
  const other = await visitorIn(b, SITE_B, "written in the other workspace");
  const labelB = await madeLabel(bea, b, "Their secret label");
  const madeOutbound = async (as: { cookie: string }, space: NewWorkspace, visitorId: string) => {
    const made = await operatorCall(as, "POST", inWorkspace(space.id, "/outbound-messages"), {
      clientId: randomUUID(),
      visitor: { id: visitorId },
      body: "An outbound secret",
      dedupeKey: "secret",
      buttons: [
        { label: "Not now", dismiss: true },
        { label: "Read more", url: "https://example.com/more" },
      ],
    });
    return ((await made.json()) as { outboundMessage: { id: string } }).outboundMessage;
  };
  const madeCampaign = async () => {
    const key = "their-secret-campaign";
    const path = inWorkspace(b.id, `/campaigns/by-key/${key}`);
    const made = await operatorCall(bea, "PUT", path, campaignDefinition(key));
    await operatorCall(bea, "POST", `${path}/resume`);
    return { id: ((await made.json()) as { campaign: { id: string } }).campaign.id, key };
  };
  const onTheirs = `/conversations/${other.conversationId}/labels/${labelB.id}`;
  await operatorCall(bea, "PUT", inWorkspace(b.id, onTheirs));
  return {
    server,
    a,
    b,
    anna,
    bea,
    sam,
    decoy,
    one,
    two,
    other,
    inviteB: (await madeInvite.json()) as { id: string; email: string; token: string },
    keyA: await madeKey(anna, a, "Helper A"),
    keyB: await madeKey(bea, b, "Helper B"),
    setupA: await madeKey(anna, a, "Installer A", "setup"),
    oauthClientId,
    grantA: await madeGrant(anna, a),
    grantB: await madeGrant(bea, b),
    hookB: (await madeHook.json()) as { id: string; secret: string; url: string },
    replyB: (await madeReply.json()) as { id: string; body: string },
    articleB: (await madeArticle.json()) as { id: string; title: string },
    labelA: await madeLabel(anna, a, "Ours"),
    labelB,
    outboundTwo: await madeOutbound(anna, a, two.id),
    outboundB: await madeOutbound(bea, b, other.id),
    campaignB: await madeCampaign(),
    importB: await importIn(b, bea.id, one, uploads.importedUrl),
    secrets: { two: "written by two", b: "written in the other workspace" },
    widget,
    operator: operatorCall,
    withKey,
  };
}

describe.each([
  ["the app role, with row-level security", "app"],
  ["a BYPASSRLS role, so only the application's own filters protect the data", "bypass"],
] as const)("as %s", (_name, kind) => {
  let db: Database;
  let world: World;
  let bSeqAtStart: bigint | undefined;

  beforeAll(async () => {
    db = kind === "app" ? database.connect("app", 10).db : database.connectBypass("app");
    world = await buildWorld(db);
    bSeqAtStart = (await owner.select().from(workspace).where(eq(workspace.id, world.b.id)))[0]
      ?.eventSeq;
  }, 30_000);

  test.each(Object.keys(ATTACKS))("%s", async (route) => {
    await ATTACKS[route]?.(world);
  });

  test("the attacks moved nothing in the other workspace", async () => {
    const { b } = world;
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, b.id));
    expect(row?.eventSeq).toBe(bSeqAtStart);
    const inB = await owner.select().from(message).where(eq(message.workspaceId, b.id));
    expect(inB.map((one) => one.body).filter((body) => body?.includes("crossing"))).toEqual([]);
  });

  describe("an operator in both workspaces", () => {
    test("alert settings stay in their workspace", async () => {
      const { operator: as, sam, a, b } = world;
      await as(sam, "PATCH", inWorkspace(a.id, "/alerts"), { email: true });
      expect((await memberOf(a.id, sam.id))?.alertEmail).toBe(true);
      expect((await memberOf(b.id, sam.id))?.alertEmail).toBe(false);
      const there = await as(sam, "GET", inWorkspace(b.id, "/alerts"));
      expect(((await there.json()) as { email: boolean }).email).toBe(false);
      await as(sam, "PATCH", inWorkspace(a.id, "/alerts"), { email: false });
    });

    test("a role change stays in its workspace, and so does the role that allows it", async () => {
      const { operator: as, anna, sam, a, b } = world;
      await as(anna, "PATCH", inWorkspace(a.id, `/members/${sam.id}`), { role: "member" });
      expect((await memberOf(a.id, sam.id))?.role).toBe("member");
      expect((await memberOf(b.id, sam.id))?.role).toBe("admin");
      // A member here may not invite here, and an admin there still may invite there.
      expect((await as(sam, "POST", inWorkspace(a.id, "/invites"), invitation())).status).toBe(403);
      expect((await as(sam, "POST", inWorkspace(b.id, "/invites"), invitation())).status).toBe(201);
      await as(anna, "PATCH", inWorkspace(a.id, `/members/${sam.id}`), { role: "owner" });
    });

    test("removal and its revoked links stay in their workspace", async () => {
      const { operator: as, anna, sam, a, b } = world;
      const here = await as(sam, "POST", inWorkspace(a.id, "/invites"), invitation());
      const hereId = ((await here.json()) as { id: string }).id;
      const there = await as(sam, "POST", inWorkspace(b.id, "/invites"), invitation());
      const thereId = ((await there.json()) as { id: string }).id;

      await as(anna, "DELETE", inWorkspace(a.id, `/members/${sam.id}`));
      expect((await memberOf(a.id, sam.id))?.removedAt).toBeInstanceOf(Date);
      expect((await memberOf(b.id, sam.id))?.removedAt).toBeNull();
      const revoked = async (id: string) =>
        (await owner.select().from(invite).where(eq(invite.id, id)))[0]?.revokedAt;
      expect(await revoked(hereId)).toBeInstanceOf(Date);
      expect(await revoked(thereId)).toBeNull();

      // Still a member there means no assignment here, and no invite here.
      const id = world.one.conversationId;
      expect(
        (
          await as(anna, "PUT", inWorkspace(a.id, `/conversations/${id}/assignee`), {
            operatorId: sam.id,
          })
        ).status,
      ).toBe(400);
      expect((await as(sam, "POST", inWorkspace(a.id, "/invites"), invitation())).status).toBe(404);
      await owner
        .update(workspaceMember)
        .set({ removedAt: null, role: "owner" })
        .where(and(eq(workspaceMember.workspaceId, a.id), eq(workspaceMember.operatorId, sam.id)));
    });
  });

  test("a member of another workspace can still join this one by invite", async () => {
    const { operator: as, anna, bea, a } = world;
    const made = await as(anna, "POST", inWorkspace(a.id, "/invites"), {
      email: bea.email,
      role: "member",
    });
    const { token } = (await made.json()) as { token: string };
    const accepted = await as(bea, "POST", "/v1/operator/invites/accept", { token });
    expect(accepted.status).toBe(200);
    await owner
      .delete(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, a.id), eq(workspaceMember.operatorId, bea.id)));
  });

  test("one host user ID in two workspaces is two separate visitors", async () => {
    const { widget, a, b } = world;
    const signed = (space: NewWorkspace) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ email: `${space.id}@example.com` })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(space.publicKey)
        .setSubject("same-user")
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(new TextEncoder().encode(space.signingSecret));
    };
    // The rotate attack replaced this workspace's secret in the world, so this token is current.
    const tokenA = await signed(a);
    const tokenB = await signed(b);
    const inA = await widget(a.publicKey, "POST", "messages", tokenA, SITE_A, {
      clientId: randomUUID(),
      body: "same user, first workspace",
    });
    expect(inA.status).toBeLessThan(300);
    const inB = await widget(b.publicKey, "POST", "messages", tokenB, SITE_B, {
      clientId: randomUUID(),
      body: "same user, second workspace",
    });
    expect(inB.status).toBeLessThan(300);
    const rows = await owner.select().from(visitor).where(eq(visitor.userId, "same-user"));
    const here = rows.filter((row) => row.workspaceId === a.id);
    const there = rows.filter((row) => row.workspaceId === b.id);
    expect(here).toHaveLength(1);
    expect(there).toHaveLength(1);
    expect(here[0]?.id).not.toBe(there[0]?.id);
    const read = await widget(a.publicKey, "GET", "messages", tokenA, SITE_A);
    expect(await okText(read)).not.toContain("second workspace");
  });

  test("each feed's cursor comes from its own workspace", async () => {
    const { widget, operator: as, anna, a, one } = world;
    const visitorRead = await widget(a.publicKey, "GET", "stream", one.token, SITE_A);
    expect(await readStream(visitorRead)).toMatch(/"cursor":"1\./);
    const operatorRead = await as(anna, "GET", inWorkspace(a.id, "/stream"));
    expect(await readStream(operatorRead)).toMatch(/"cursor":"1\.(?!5000)/);
  });

  test("a client behind one workspace's pruned feed gets resync, whatever the others hold", async () => {
    const { operator: as, anna, a } = world;
    await owner.delete(event).where(eq(event.workspaceId, a.id));
    const opened = await as(anna, "GET", inWorkspace(a.id, "/stream?after=1.1"));
    expect(await readStream(opened, "event: resync")).toContain("event: resync");
  });

  test("nothing in this run moved the decoy workspace", async () => {
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, world.decoy.id));
    expect(row?.eventSeq).toBe(5000n);
  });

  test("the role is what this run says it is", async () => {
    const result = await db.execute<{ rolbypassrls: boolean }>(
      sql`select rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(result.rows[0]?.rolbypassrls).toBe(kind === "bypass");
  });
});

describe("the list of routes", () => {
  test("every route in the router has an attack, and every attack has a route", async () => {
    const db = database.connect("app", 1).db;
    const server = createApp({
      alerts: { telegram: telegramBot(), emailAvailable: true, secret: AUTH_SECRET },
      auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
      db,
      uploads: signer,
      inboundEmail: INBOUND,
      shipmailSending: SENDING,
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
    });
    const routes = server.routes
      // Sign-in lives in the auth library, and its tables are global, with no tenant data.
      .filter((route) => route.method !== "ALL" && route.method !== "OPTIONS")
      .filter((route) => route.path.startsWith("/v1/") && !route.path.startsWith("/v1/auth/"))
      .map((route) => `${route.method} ${route.path}`);
    expect([...new Set(routes)].sort()).toEqual(Object.keys(ATTACKS).sort());
  });

  test("a sign-in link signs in only its own operator, who sees only their own workspaces", async () => {
    const db = database.connect("app", 2).db;
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const server = createApp({
      auth,
      db,
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
    });
    const a = await createWorkspace(db, "Link A", [SITE_A]);
    const b = await createWorkspace(db, "Link B", [SITE_A]);
    const anna = await signedInOperator({
      app: server,
      auth,
      owner,
      workspaceId: a.id,
    });
    await signedInOperator({
      app: server,
      auth,
      owner,
      workspaceId: b.id,
    });
    const me = await server.request("/v1/operator/me", { headers: { cookie: anna.cookie } });
    const body = (await me.json()) as { id: string; workspaces: { workspaceId: string }[] };
    expect(body.id).toBe(anna.id);
    expect(body.workspaces.map((one) => one.workspaceId)).toEqual([a.id]);
    // The link route answers the same for any email, so it tells nobody about another tenant.
    const ask = (email: string) =>
      server.request("/v1/auth/sign-in/magic-link", {
        method: "POST",
        headers: { origin: new URL(PUBLIC_URL).origin, "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
    expect(await (await ask(anna.email)).text()).toBe(
      await (await ask(`nobody-${randomUUID()}@example.com`)).text(),
    );
  });
});

describe("the worker with no row-level security", () => {
  test("an alert uses its own workspace's name and message", async () => {
    const worker = database.connectBypass("worker");
    const app = database.connect("app", 2).db;
    await createWorkspace(app, "A workspace made first", [SITE_A]);
    const space = await createWorkspace(app, "The right workspace", [SITE_A]);
    const [row] = await owner
      .insert(operator)
      .values({ name: "W", email: `w-${randomUUID()}@example.com`, emailVerified: true })
      .returning({ id: operator.id });
    const operatorId = row?.id ?? "";
    await owner
      .insert(workspaceMember)
      .values({ workspaceId: space.id, operatorId, role: "owner" });
    await owner.insert(pushSubscription).values({
      operatorId,
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      p256dh: "p",
      auth: "a",
    });
    const visitorId = randomUUID();
    await owner
      .insert(visitor)
      .values({ workspaceId: space.id, id: visitorId, tokenHash: randomUUID() });
    await withWorkspace(app, space.id, (tx) =>
      appendMessage(
        tx,
        space.id,
        { kind: "visitor", visitorId },
        {
          clientId: randomUUID(),
          body: "Hello",
        },
      ),
    );
    while (await fanOutAlerts(worker, { push: true, telegram: false, email: false }));
    // Other tests leave due rows too, so this claims until it holds this workspace's row.
    const claimMine = async () => {
      for (;;) {
        const claims = await claimDeliveries(worker, 50, 60_000);
        const found = claims.find((claim) => claim.workspaceId === space.id);
        if (found !== undefined) return found;
        if (claims.length === 0) throw new Error("No claim for this workspace");
      }
    };
    const mine = await claimMine();
    const plan = await planDelivery(worker, mine, {
      publicUrl: PUBLIC_URL,
      secret: AUTH_SECRET,
      uploadsOrigin: PUBLIC_URL,
    });
    expect(plan).toMatchObject({
      channel: "push",
      payload: { title: "The right workspace", body: "Hello" },
    });
  });
});
