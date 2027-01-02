import { randomBytes } from "node:crypto";
import { constants, gzipSync } from "node:zlib";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { bearerAuth } from "hono/bearer-auth";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { matchedRoutes } from "hono/route";
import type { Redis } from "iovalkey";
import type { Logger } from "pino";
import { type CloudSettings, createCloud, supportInbox } from "../../../ee/server/index.ts";
import { contentHash } from "../../../packages/widget/content-hash.ts";
import serverPackage from "../package.json" with { type: "json" };
import { registerAccountDelete } from "./account-delete.ts";
import { registerAlertRoutes, registerEmailStop } from "./alert-routes.ts";
import type { Senders } from "./alerts.ts";
import { registerAnalyticsRoute } from "./analytics.ts";
import { type Actor, registerApiKeyRoutes } from "./api-keys.ts";
import { registerSecuritySchemes } from "./api-security.ts";
import { registerAppLinks } from "./app-links.ts";
import { registerArticleRoutes } from "./articles.ts";
import { registerAuditRoute } from "./audit-history.ts";
import type { Auth } from "./auth.ts";
import { createWhoCanTake, registerAutomationRoutes } from "./automations.ts";
import { registerBulkRoute } from "./bulk.ts";
import { registerBusinessHoursRoutes } from "./business-hours.ts";
import { registerCampaignRoutes } from "./campaign-routes.ts";
import { createCampaigns } from "./campaigns.ts";
import { registerChatPage } from "./chat-link.ts";
import { clientIp } from "./client-ip.ts";
import { registerContactFieldRoutes } from "./contact-field-routes.ts";
import { AttributesFullError } from "./contact-fields.ts";
import { registerContactRoutes } from "./contacts.ts";
import {
  AbandonedError,
  AccountDeletedError,
  type Database,
  type Transaction,
  type WorkspaceAccess,
} from "./db/tenant.ts";
import { POOL_TIMEOUT } from "./db/workspace-turns.ts";
import { registerEmailInboxRoutes } from "./email-inbox.ts";
import { failure, safeErrorFields, UNAUTHORIZED } from "./errors.ts";
import { type CountryOf, NO_COUNTRIES } from "./geo.ts";
import { registerGetStartedRoutes } from "./get-started.ts";
import { registerHandlingRoutes } from "./handling.ts";
import { type HelpDns, publicDns } from "./help/center.ts";
import { registerHelpRoutes } from "./help/routes.ts";
import { registerHelpSite } from "./help/site.ts";
import { registerHistoryRoutes, registerImportRoutes, type Transport } from "./imports/index.ts";
import { createEmailIntake, type InboundEmail, registerInboundEmail } from "./inbound-email.ts";
import { registerInboxRoutes } from "./inbox.ts";
import { registerKeyEvents } from "./key-events.ts";
import { registerLabelRoutes } from "./labels.ts";
import { createLastSeen, type LastSeen } from "./last-seen.ts";
import { NO_LIMITS } from "./limits.ts";
import { type PreviewNetwork, registerLinkPreviewRoute } from "./link-preview.ts";
import { type Live, noLive } from "./live.ts";
import { createLiveVisitors, registerLiveVisitorRoutes } from "./live-visitors.ts";
import type { Mailer } from "./mailer.ts";
import { registerMcp } from "./mcp.ts";
import { registerMemberCheck } from "./member.ts";
import { createMetrics, workerState } from "./metrics.ts";
import { registerModerationRoutes } from "./moderation.ts";
import type { AppReview } from "./native-auth.ts";
import { oauthIssuer, registerOAuth, resourceMetadataUrl } from "./oauth.ts";
import { type FetchClientDocument, fetchClientDocument } from "./oauth-client.ts";
import { nameOperations } from "./operation-ids.ts";
import { registerOperatorRoutes } from "./operator.ts";
import { registerOperatorApp } from "./operator-app.ts";
import { createOutbound } from "./outbound.ts";
import { registerOutboundRoutes } from "./outbound-routes.ts";
import {
  createPresence,
  createVisitorPresence,
  registerOperatorPresence,
  registerWidgetPresence,
} from "./presence.ts";
import { imageUrls, registerPublicImages } from "./public-images.ts";
import { createRateLimit, createSlots } from "./rate-limit.ts";
import { registerSavedReplyRoutes } from "./saved-replies.ts";
import { registerSenderAddressRoutes } from "./sender-address.ts";
import { registerSenderEvents } from "./sender-events.ts";
import { createSetup, registerSetupRoutes } from "./setup.ts";
import { registerShipmailInbound } from "./shipmail-inbound.ts";
import { createShipmailSending, type ShipmailSending } from "./shipmail-sending.ts";
import { type StaticFile, sendStatic } from "./static-files.ts";
import { DEFAULT_STREAM, type StreamOptions } from "./stream.ts";
import { type Role, registerTeamRoutes } from "./team.ts";
import { registerTelegramRoutes } from "./telegram-routes.ts";
import { registerReportIntake, registerTelemetrySettings } from "./telemetry.ts";
import { createTestVisitors, registerTestVisitorRoutes } from "./test-visitors.ts";
import { createTracking, registerTrackRoute } from "./track.ts";
import { registerExportRoute } from "./transfer.ts";
import {
  createTwoFactorCodeChecker,
  registerTwoFactorRoutes,
  type TwoFactorState,
} from "./two-factor.ts";
import { registerRemovalRoutes } from "./two-factor-removal.ts";
import { type LatestRelease, registerUpdateCheck } from "./update-check.ts";
import { registerUploadFiles, type Uploads } from "./uploads.ts";
import {
  createWebhooks,
  PUBLIC_ONLY,
  registerWebhookRoutes,
  type WebhookPolicy,
} from "./webhooks.ts";
import { registerWidgetRoutes, type WidgetToken } from "./widget.ts";
import { registerWidgetFiles } from "./widget-files.ts";
import {
  createAppearance,
  registerWidgetAppearance,
  registerWidgetSettingsRoutes,
} from "./widget-settings.ts";
import { registerWorkspaceDelete } from "./workspace-delete.ts";
import type { WidgetWorkspace } from "./workspaces.ts";

const { version } = serverPackage;

const withRequestId = ({ error }: ReturnType<typeof failure>, requestId: string) => ({
  error: { ...error, requestId },
});

interface Checks {
  postgres(): Promise<void>;
  valkey(): Promise<void>;
}

export interface AppOptions {
  /** The account an app store's reviewer signs in to the app with. Unset on most servers. */
  appReview?: AppReview | undefined;
  auth?: Auth | undefined;
  /** Dinghy Cloud's settings, read by `ee/`. A self-hosted install leaves them unset. */
  cloud?: CloudSettings | undefined;
  /** Sends sign-in links and the cloud's emails. Without it, the server's admin hands out links. */
  mailer?: Mailer | undefined;
  alerts?: Senders & {
    emailAvailable: boolean;
    secret: string;
  };
  checks: Checks;
  db: Database;
  live?: Live;
  /** Notes when visitors leave. The server passes its own, to wait for the last writes at a stop. */
  lastSeen?: LastSeen;
  logger: Logger;
  telemetryLocked?: boolean;
  metricsToken?: string | undefined;
  uploads?: Uploads | undefined;
  /** Visitors' replies by email. Without it, their routes are off. */
  inboundEmail?: InboundEmail | undefined;
  /** Shipmail for the teams' own sender addresses. Without it, no team can have one. */
  shipmailSending?: ShipmailSending | undefined;
  stream?: StreamOptions;
  valkey?: Redis | null;
  /** How many proxies in front of the server may add to X-Forwarded-For. */
  trustedProxyHops?: number;
  /** Keys the hash of a blocked address. Without one, a block lasts only until a restart. */
  ipSecret?: string;
  /** Multiplies every rate limit. Browser tests send far more than one person can. */
  limitScale?: number;
  /** How long an operator stays online with no heartbeat. Tests set a short one. */
  presenceTtlMs?: number;
  /** The directory with the operator app. Without it, the app's pages get a 404. */
  operatorDirectory?: string | undefined;
  /** The directory with the widget's bundles. Without it, /widget/* gets a 404. */
  widgetDirectory?: string | undefined;
  /** The server's public URL. Without it, the reply email's chat page is off. */
  publicUrl?: string | undefined;
  /** Whether webhooks may go over http and to private addresses. Off by default. */
  webhooks?: WebhookPolicy;
  /** The country of an address, for the live view. Without it, every country is unknown. */
  countryOf?: CountryOf;
  /** Fetches an OAuth client's metadata document. Tests replace it, because it needs the internet. */
  fetchClientDocument?: FetchClientDocument;
  /** Where link previews connect. Tests point it at their own pages, which are private. */
  linkPreviewNetwork?: PreviewNetwork;
  /** Where an import's Check connects. Tests replace it, because the tools are on the internet. */
  importTransport?: Transport;
  /** Reads the newest release. Tests replace it, because GitHub is on the internet. */
  latestRelease?: LatestRelease;
  /** A domain whose every subdomain is a help center's, such as dinghy.help. */
  helpDomain?: string | undefined;
  /** Reads the records of a help center's own domain. Tests replace it. */
  helpDns?: HelpDns;
}

export interface AppEnv {
  Variables: {
    requestId: string;
    workspace: WidgetWorkspace;
    /** The widget request's bearer token, which the widget's access check reads once. */
    widgetToken: WidgetToken;
    /** Who makes an operator API request: a signed-in operator, or a workspace API key. */
    actor: Actor;
    /** The rest are set only for a signed-in operator, never for an API key. */
    operatorId: string;
    operatorName: string;
    operatorEmail: string;
    /** The operator set Away, so their beats do not count them online. */
    operatorAway: boolean;
    /** The signed-in operator's session, which a stream checks again on each wake. */
    sessionId: string;
    /** Whether this session passed two-step sign-in, or needs it. */
    twoFactor: TwoFactorState;
    memberWorkspaceId: string;
    memberRole: Role;
    /** The workspace's access, for a route open while closed that refuses some writes itself. */
    memberAccess: WorkspaceAccess;
    clientIp: string;
  };
}

export type App = OpenAPIHono<AppEnv>;

const metaRoute = createRoute({
  method: "get",
  path: "/v1/meta",
  summary: "Get the server's name and version",
  responses: {
    200: {
      description: "The server's name and version",
      content: {
        "application/json": {
          schema: z
            .object({
              name: z.string(),
              version: z.string(),
              billing: z.boolean(),
              largerPlans: z.boolean().optional(),
              // How cloud signup works on this server, or null where nobody can sign up.
              signup: z.enum(["payment", "early"]).nullable(),
              // Dinghy Cloud's own product analytics, or null on every other server.
              analytics: z.object({ key: z.string(), host: z.string() }).nullable(),
              // Whether sign-in links go by email. Without, the server's admin hands them out.
              email: z.boolean(),
            })
            .openapi("Meta"),
        },
      },
    },
  },
});

async function settled(check: () => Promise<void>): Promise<"ok" | "failed"> {
  try {
    await check();
    return "ok";
  } catch {
    return "failed";
  }
}

/**
 * A lock timeout (Postgres's 55P03), a full pool, or a workspace's turn that waited as long (see
 * inTurn). Drizzle wraps the first two in `cause`. Each is a moment's load, and a retry is safe.
 */
function isBusy(error: unknown): boolean {
  let current = error;
  while (typeof current === "object" && current !== null) {
    if ("code" in current && current.code === "55P03") return true;
    if (current instanceof Error && current.message === POOL_TIMEOUT) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/** The routes that read the body's bytes themselves. */
const RAW_BODY_PATHS = new Set([
  "/v1/inbound-email/shipmail",
  "/v1/sender-events/shipmail",
  "/v1/mcp",
]);

export function createApp({
  alerts,
  appReview,
  auth,
  checks,
  cloud: cloudSettings,
  mailer,
  db,
  uploads,
  inboundEmail,
  shipmailSending,
  live = noLive,
  logger,
  lastSeen = createLastSeen(db, logger),
  metricsToken,
  telemetryLocked = false,
  valkey = null,
  presenceTtlMs,
  trustedProxyHops = 0,
  ipSecret = randomBytes(32).toString("hex"),
  limitScale = 1,
  operatorDirectory,
  stream = DEFAULT_STREAM,
  widgetDirectory,
  publicUrl,
  webhooks = PUBLIC_ONLY,
  countryOf = NO_COUNTRIES,
  fetchClientDocument: fetchDocument = fetchClientDocument,
  linkPreviewNetwork,
  importTransport,
  latestRelease,
  helpDomain,
  helpDns = publicDns(),
}: AppOptions): App {
  const app: App = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (result.success) return;
      return c.json(
        withRequestId(failure("invalid_request", "The request is not valid."), c.get("requestId")),
        400,
      );
    },
  });

  const { requests, duration, registry, collectAlerts } = createMetrics(db, logger);

  app.use(requestId());
  const baseUrl = auth === undefined ? "" : String(auth.options.baseURL);
  // HSTS keeps a browser on HTTPS after its first visit, so a hostile network cannot hold it on
  // HTTP. Operator answers hold the signing secret and invite tokens, so no cache may keep them.
  const https = baseUrl.startsWith("https:");
  app.use(async (c, next) => {
    await next();
    if (https) c.header("strict-transport-security", "max-age=31536000");
    if (c.req.path.startsWith("/v1/operator/") || c.req.path.startsWith("/v1/auth/")) {
      c.header("cache-control", "no-store");
    }
  });
  app.use(async (c, next) => {
    const started = performance.now();
    await next();
    const seconds = (performance.now() - started) / 1000;
    // The route pattern, not the path, so an ID or a scanner cannot create new label values. A
    // pattern with a wildcard is a check before the route, or stands for a request with no route.
    const matched = matchedRoutes(c);
    const route = (matched.find(({ path }) => !path.includes("*")) ?? matched.at(-1))?.path ?? "";
    requests.inc({ method: c.req.method, route, status: c.res.status });
    duration.observe({ method: c.req.method, route }, seconds);
    // Docker's health check alone would write a line every 5 seconds. A failing probe still logs.
    if ((route === "/healthz" || route === "/readyz") && c.res.status < 400) return;
    // Without /metrics, the log is the only record of successful widget heartbeats.
    if (
      metricsToken !== undefined &&
      route === "/v1/widget/:key/beat" &&
      c.req.method === "POST" &&
      c.res.ok
    ) {
      return;
    }
    // Logs never hold a query string or a body, because they can hold tokens and chat text.
    logger.info(
      {
        requestId: c.get("requestId"),
        method: c.req.method,
        route,
        status: c.res.status,
        ms: Math.round(seconds * 1000),
      },
      "request",
    );
  });

  // First, so a separate image origin serves uploads and nothing else.
  if (uploads !== undefined) registerUploadFiles(app, db, uploads, logger);
  // Before the widget routes, whose access check would refuse an <img>'s request.
  registerPublicImages(app, db, uploads);
  // Logos and pictures come from the image origin, like every user image, or from this server's own.
  const urls = imageUrls(uploads?.origin ?? publicUrl ?? baseUrl);

  // Liveness: the process answers. A restart cannot fix a database outage, so it checks nothing.
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  registerAppLinks(app);

  // Readiness: this instance can serve traffic. Only Postgres decides it. Without Valkey, chat
  // still works: limits fail open and streams read from Postgres. The body still says which one
  // failed, and whether the worker's passes still finish, which no instance of the web role can fix.
  app.get("/readyz", async (c) => {
    const [postgres, valkey, worker] = await Promise.all([
      settled(checks.postgres),
      settled(checks.valkey),
      workerState(db),
    ]);
    const ready = postgres === "ok";
    return c.json({ status: ready ? "ok" : "failed", postgres, valkey, worker }, ready ? 200 : 503);
  });

  if (metricsToken !== undefined) {
    app.get("/metrics", bearerAuth({ token: metricsToken }), async (c) => {
      await collectAlerts();
      return c.text(await registry.metrics(), 200, { "content-type": registry.contentType });
    });
  }

  const rateLimit = createRateLimit(valkey, logger, limitScale);
  // Only Dinghy Cloud sets these settings, and core works the same without them.
  const cloud =
    auth === undefined
      ? undefined
      : createCloud(cloudSettings, {
          auth,
          db,
          live,
          logger,
          mailer,
          rateLimit,
          store: uploads?.store,
          valkey,
        });
  app.openapi(metaRoute, (c) =>
    c.json({
      name: "dinghy",
      version,
      billing: cloud?.billing ?? false,
      signup: cloud?.signup ?? null,
      ...(cloud?.largerPlans && { largerPlans: true }),
      analytics: cloud?.analytics ?? null,
      email: auth !== undefined && mailer !== undefined,
    }),
  );
  // The plan's limits on Dinghy Cloud. A self-hosted install has none.
  const limits = cloud?.limits ?? NO_LIMITS;
  app.use("*", async (c, next) => {
    c.set("clientIp", clientIp(c, trustedProxyHops));
    await next();
  });
  // Before every route that answers on any host, so a help center's domain shows nothing else.
  if (publicUrl !== undefined) {
    registerHelpSite(app, {
      db,
      hosts: { publicUrl, domain: helpDomain },
      dns: helpDns,
      rateLimit,
      urls,
      uploadsOrigin: uploads?.origin,
    });
  }
  if (cloud !== undefined) registerReportIntake(app, db, rateLimit);
  const visitorPresence = createVisitorPresence(valkey, logger, presenceTtlMs);
  const liveVisitors = createLiveVisitors(valkey, logger);
  const ownOrigin = publicUrl === undefined ? undefined : new URL(publicUrl).origin;
  const setup = createSetup({ db, logger, valkey, liveVisitors });
  const outbound = createOutbound({ db, live, rateLimit });
  const campaigns = createCampaigns({ db, live, rateLimit });
  const tracking = createTracking({ db, live });
  const presence = createPresence(valkey, logger, presenceTtlMs);
  const whoCanTake = createWhoCanTake(db, presence);
  // Before the widget routes, because any site may read it.
  registerWidgetAppearance(app, db, urls, rateLimit);
  registerWidgetRoutes(app, {
    db,
    outbound,
    uploads,
    imageUrls: urls,
    ipSecret,
    limits,
    live,
    logger,
    rateLimit,
    slots: createSlots(valkey, logger, limitScale),
    stream,
    visitorPresence,
    lastSeen,
    liveVisitors,
    countryOf,
    ownOrigin,
    helpDomain,
    sites: setup,
    notice: cloud?.notice,
    whoCanTake,
    copyVisitorReply: cloud?.copyVisitorReply,
  });
  registerWidgetPresence(app, db, presence, alerts?.emailAvailable ?? false);
  if (ownOrigin !== undefined) {
    registerChatPage(app, { db, rateLimit, uploadsOrigin: uploads?.origin });
  }
  if (inboundEmail !== undefined) {
    const { domain, ownAddress } = inboundEmail;
    const intake = createEmailIntake({
      inbox: supportInbox(cloudSettings?.welcome?.workspaceId, domain),
      db,
      domain,
      ownAddress,
      uploads,
      limits,
      live,
      rateLimit,
      whoCanTake,
    });
    if (inboundEmail.secret !== undefined) registerInboundEmail(app, intake, inboundEmail.secret);
    if (inboundEmail.shipmail !== undefined) {
      registerShipmailInbound(app, intake, inboundEmail.shipmail);
    }
  }
  if (shipmailSending !== undefined) {
    const { webhookSecret } = shipmailSending;
    registerSenderEvents(app, { db, mailer, logger, notice: cloud?.notice, webhookSecret });
  }
  if (auth !== undefined) {
    const twoFactorCodes = createTwoFactorCodeChecker({
      db,
      live,
      logger,
      authSecret: auth.options.secret,
      valkey,
      mailer,
    });
    registerOperatorRoutes(app, {
      appReview,
      auth,
      billing: cloud?.billing ?? false,
      cloudAdminId: cloud?.adminId,
      contact: cloud?.contact ?? null,
      db,
      imageUrls: urls,
      logger,
      mailer,
      rateLimit,
      signup: cloud !== undefined,
      twoFactorCodes,
      valkey,
    });
    registerTwoFactorRoutes(app, {
      db,
      live,
      logger,
      // AUTH_SECRET itself. A fallback to a random secret would change the keys at each restart.
      authSecret: auth.options.secret,
      codeChecker: twoFactorCodes,
      mailer,
    });
    // Right after the session check, so every workspace route runs behind it, whatever its order.
    registerMemberCheck(app, db);
    registerAccountDelete(app, {
      appReviewEmail: appReview?.email,
      beforeDelete: cloud?.beforeDelete,
      db,
      keepsLastWorkspace: cloud === undefined,
      live,
      logger,
      mailer,
      publicUrl: baseUrl,
      rateLimit,
    });
    // After the account delete, whose limits on /v1/account/ the cancel link's route uses.
    registerRemovalRoutes(app, {
      db,
      live,
      logger,
      mailer,
      publicUrl: baseUrl,
      authSecret: auth.options.secret,
    });
    // The founder's picture as the picture route serves it, for a new workspace's welcome chat.
    const welcomeFace = cloud?.welcomeFace;
    const founderPicture =
      welcomeFace &&
      (async (tx: Transaction) => {
        const face = await welcomeFace(tx);
        return face === null ? null : urls.picture(face.operatorId, face.pictureUpdatedAt);
      });
    const inbox = registerInboxRoutes(app, {
      copyReply: cloud?.copyReply,
      copyChange: cloud?.copyChange,
      founderPicture,
      db,
      uploads,
      imageUrls: urls,
      limits,
      live,
      logger,
      stream,
      visitorPresence,
    });
    if (uploads !== undefined) {
      registerLinkPreviewRoute(app, { db, uploads, rateLimit, network: linkPreviewNetwork });
    }
    registerApiKeyRoutes(app, db, live, logger);
    // On https or a loopback address only, because OAuth 2.1 allows no other http issuer.
    const issuer = oauthIssuer(baseUrl);
    if (issuer !== null) {
      registerOAuth(app, {
        db,
        logger,
        rateLimit,
        valkey,
        secret: auth.options.secret ?? ipSecret,
        issuer,
        fetchDocument,
      });
    }
    const webhookManager = createWebhooks({ db, logger, policy: webhooks });
    registerWebhookRoutes(app, { webhooks: webhookManager });
    registerHandlingRoutes(app, { db, uploads, live, copyReply: cloud?.copyReply });
    const serverUrl = new URL(baseUrl).origin;
    registerSetupRoutes(app, setup, serverUrl);
    const testVisitors = createTestVisitors({ db, live, rateLimit });
    registerTestVisitorRoutes(app, testVisitors);
    registerMcp(app, {
      rateLimit,
      version,
      setup: {
        setup,
        appearance: createAppearance(db, urls),
        webhooks: webhookManager,
        testVisitors,
        serverUrl,
      },
      chat: {
        db,
        uploads,
        inbox,
        outbound,
        limits,
        live,
        liveVisitors,
        presence,
        visitorPresence,
        copyReply: cloud?.copyReply,
      },
      campaigns: { campaigns, tracking },
      resourceMetadata: issuer === null ? null : resourceMetadataUrl(issuer),
    });
    registerKeyEvents(app, {
      db,
      uploads,
      limits,
      live,
      logger,
      rateLimit,
      stream,
      publicOrigin: serverUrl,
    });
    registerAnalyticsRoute(app, db);
    registerOperatorPresence(app, db, presence);
    registerModerationRoutes(app, db, live);
    registerContactRoutes(app, { db, live, visitorPresence, founderPicture });
    registerContactFieldRoutes(app, { db, live });
    registerImportRoutes(app, {
      db,
      authSecret: auth.options.secret,
      rateLimit,
      transport: importTransport,
    });
    registerHistoryRoutes(app, { db, live, uploads });
    registerOutboundRoutes(app, { outbound });
    registerCampaignRoutes(app, { campaigns });
    registerTrackRoute(app, { tracking, rateLimit });
    registerLiveVisitorRoutes(app, db, liveVisitors);
    registerGetStartedRoutes(app, db, alerts?.telegram !== undefined);
    registerSavedReplyRoutes(app, db, live);
    registerLabelRoutes(app, db, live);
    registerBulkRoute(app, db, live);
    if (uploads !== undefined) registerExportRoute(app, db, uploads.store, rateLimit);
    const helpHosts = { publicUrl: publicUrl ?? baseUrl, domain: helpDomain };
    registerArticleRoutes(app, db, live, helpHosts);
    registerHelpRoutes(app, {
      transport: importTransport,
      db,
      live,
      hosts: helpHosts,
      dns: helpDns,
      limits,
      uploads,
      urls,
      rateLimit,
    });
    registerAutomationRoutes(app, db);
    // Without outgoing mail, nobody who writes there would get an answer.
    registerEmailInboxRoutes(app, db, alerts?.emailAvailable ? inboundEmail?.domain : undefined);
    registerSenderAddressRoutes(app, {
      db,
      shipmail: shipmailSending && createShipmailSending(shipmailSending),
      mailer,
      logger,
      rateLimit,
      publicUrl: publicUrl ?? baseUrl,
    });
    registerAuditRoute(app, db);
    // Dinghy Cloud updates itself.
    if (cloudSettings === undefined) {
      registerUpdateCheck(app, version, latestRelease);
      registerTelemetrySettings(app, db, telemetryLocked);
    }
    registerTeamRoutes(app, {
      auth,
      db,
      limits,
      live,
      logger,
      imageUrls: urls,
      mailer,
      rateLimit,
      keepsLastWorkspace: cloud === undefined,
      notice: cloud?.notice,
    });
    registerWidgetSettingsRoutes(app, db, urls, live);
    registerBusinessHoursRoutes(app, db, live);
    if (alerts !== undefined) {
      registerAlertRoutes(app, {
        db,
        senders: alerts,
        emailAvailable: alerts.emailAvailable,
        billing: cloud?.billing ?? false,
      });
      registerTelegramRoutes(app, { db, logger, rateLimit, telegram: alerts.telegram });
      registerEmailStop(app, db, alerts.secret, rateLimit);
    }
    registerWorkspaceDelete(app, {
      db,
      beforeDelete: cloud?.beforeDelete,
      now: cloud?.now,
      keepsLastWorkspace: cloud === undefined,
      live,
      logger,
      rateLimit,
    });
    cloud?.registerRoutes(app, setup);
  }
  if (operatorDirectory !== undefined)
    registerOperatorApp(app, operatorDirectory, {
      billing: cloud?.billing ?? false,
      signup: cloud !== undefined,
      uploadsOrigin: uploads?.origin,
      analyticsHost: cloud?.analytics?.host,
    });
  if (widgetDirectory !== undefined) registerWidgetFiles(app, widgetDirectory, operatorDirectory);

  registerSecuritySchemes(app.openAPIRegistry);
  app.openAPIRegistry.registerComponent("responses", "UnsupportedMediaType", {
    description: "unsupported_media_type: send a content type listed for this operation",
    content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
  });
  // The routes are fixed once the app is made, and nothing in the document comes from the request. So
  // it is built once, on first use: a build takes tens of milliseconds, and anyone may ask for it.
  const buildOpenApi = (): StaticFile => {
    const document = app.getOpenAPI31Document({
      openapi: "3.1.0",
      info: {
        title: "Dinghy API",
        version,
        description:
          "The widget API (`/v1/widget/{key}`, with the visitor's bearer token) and the operator API (`/v1/operator`, with the session cookie, or a workspace API key or OAuth token on routes marked `apiKey` or `setupKey`). MCP lives at `/v1/mcp`, with an API key or OAuth token. Outside OAuth protocol and JSON-RPC responses, the error format is `{ error: { code, message } }`, and clients branch on `code`. Sign-in lives at `/v1/auth`; the native app routes appear below, while the browser's BetterAuth routes are not part of the versioned API.",
      },
    });
    nameOperations(document.paths ?? {});
    // Hono checks the media type before it validates JSON and form fields. Raw webhook
    // and MCP handlers read the bytes themselves and do not use that check.
    for (const [path, item] of Object.entries(document.paths ?? {})) {
      if (RAW_BODY_PATHS.has(path)) continue;
      for (const method of ["post", "put", "patch", "delete"] as const) {
        const operation = item[method];
        const body = operation?.requestBody;
        if (!operation?.responses || !body || !("content" in body)) continue;
        if (body.content["application/json"] || body.content["application/x-www-form-urlencoded"]) {
          operation.responses[415] = { $ref: "#/components/responses/UnsupportedMediaType" };
        }
      }
    }
    const raw = new TextEncoder().encode(JSON.stringify(document));
    return {
      raw,
      br: null,
      gzip: new Uint8Array(gzipSync(raw, { level: constants.Z_BEST_COMPRESSION })),
      hash: contentHash(raw),
    };
  };
  let openApi: StaticFile | undefined;
  app.get("/v1/openapi.json", (c) => {
    openApi ??= buildOpenApi();
    return sendStatic(c, openApi, {
      "content-type": "application/json",
      // A client that keeps a copy asks each time whether it is still right, so an upgrade shows.
      "cache-control": "no-cache",
    });
  });

  app.notFound((c) =>
    c.json(
      withRequestId(failure("not_found", "This route does not exist."), c.get("requestId")),
      404,
    ),
  );

  app.onError((error, c) => {
    // A middleware that refuses a request, such as bearerAuth, sets its own status.
    if (error instanceof HTTPException) {
      // Answer through the context, because a new Response would drop the CORS headers.
      const response = error.getResponse();
      // A malformed body has no response of its own. bearerAuth's keeps its WWW-Authenticate.
      const refusal =
        error.status === 415
          ? failure("unsupported_media_type", "Use a content type this route accepts.")
          : error.status === 413
            ? failure("too_large", "The request is too large.")
            : error.status === 400 && error.res === undefined
              ? failure("invalid_request", "The request is not valid.")
              : undefined;
      if (refusal === undefined) return c.newResponse(response.body, response);
      return c.json(withRequestId(refusal, c.get("requestId")), error.status);
    }
    if (error instanceof AttributesFullError) return c.json(error.body, 400);
    // Nobody reads this answer. 499 is what nginx logs for a client that left.
    if (error instanceof AbandonedError) return new Response(null, { status: 499 });
    if (error instanceof AccountDeletedError) return c.json(UNAUTHORIZED, 401);
    // One stuck workspace row or a full pool: the client-generated ID makes the retry safe.
    if (isBusy(error)) {
      c.header("retry-after", "1");
      return c.json(
        withRequestId(failure("busy", "This workspace is busy. Try again."), c.get("requestId")),
        503,
      );
    }
    logger.error({ ...safeErrorFields(error), requestId: c.get("requestId") }, "unhandled error");
    return c.json(
      withRequestId(failure("internal_error", "Something went wrong."), c.get("requestId")),
      500,
    );
  });

  return app;
}

/** The OpenAPI document. It needs no running service, so a script and a test can build it. */
export async function openApiDocument(): Promise<unknown> {
  const unused = async () => {};
  const { pino } = await import("pino");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { default: pg } = await import("pg");
  const { createAuth } = await import("./auth.ts");
  const schema = await import("./db/schema.ts");
  // The pool connects on first use, and building the document runs no query.
  const db = drizzle(new pg.Pool(), { schema });
  const { createUploads } = await import("./uploads.ts");
  const app = createApp({
    alerts: { emailAvailable: false, secret: "unused-while-building-the-document" },
    uploads: createUploads({
      store: { put: unused, get: async () => null, delete: unused },
      secret: "unused-while-building-the-document",
      publicUrl: "http://localhost",
    }),
    auth: createAuth({
      db,
      secret: "unused-while-building-the-document",
      baseURL: "http://localhost",
    }),
    checks: { postgres: unused, valkey: unused },
    db,
    inboundEmail: {
      domain: "reply.example.com",
      secret: "unused-while-building-the-document",
      shipmail: {
        apiBase: "http://localhost",
        apiKey: "unused-while-building-the-document",
        webhookSecret: "unused-while-building-the-document",
        mailboxId: "unused-while-building-the-document",
      },
    },
    logger: pino({ level: "silent" }),
  });
  const response = await app.request("/v1/openapi.json");
  return response.json();
}
