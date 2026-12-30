import { setTimeout as delay } from "node:timers/promises";
import { type ServerType, serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { Redis } from "iovalkey";
import pg from "pg";
import { pino } from "pino";
import {
  cloudFromConfig,
  cloudLimits,
  cloudProblem,
  supportInbox,
} from "../../../ee/server/index.ts";
import serverPackage from "../package.json" with { type: "json" };
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { createWhoCanTake } from "./automations.ts";
import {
  appReviewFromConfig,
  inboundEmailFromConfig,
  loadConfig,
  nativePushFromConfig,
  pushKeysFromConfig,
  sendingFromConfig,
  smtpFromConfig,
  telemetryLocked,
} from "./config.ts";
import { unsafeRole } from "./db/roles.ts";
import * as schema from "./db/schema.ts";
import { WARM_CONNECTIONS, WEB_CONNECTIONS } from "./db/workspace-turns.ts";
import { startErrorReports } from "./error-reports.ts";
import { loadCountries } from "./geo.ts";
import { createEmailIntake } from "./inbound-email.ts";
import { createLastSeen } from "./last-seen.ts";
import { NO_LIMITS } from "./limits.ts";
import { createLive, createSignals, type Signals, WORKER_CHANNEL } from "./live.ts";
import { createMailer } from "./mailer.ts";
import { createNativePush } from "./native-push.ts";
import { createPresence } from "./presence.ts";
import { createPush } from "./push.ts";
import { createRateLimit } from "./rate-limit.ts";
import { mailboxSweep } from "./shipmail-inbound.ts";
import { createShipmailSending } from "./shipmail-sending.ts";
import { storeFromConfig } from "./storage.ts";
import { createTelegramBot } from "./telegram-bot.ts";
import { createUploads } from "./uploads.ts";
import { startWorker } from "./worker.ts";

const ROLES = ["web", "worker", "all"] as const;
type Role = (typeof ROLES)[number];

// A stop must finish before Docker's 10-second kill.
const STOP_TIMEOUT_MS = 8000;
const CHECK_TIMEOUT_MS = 2000;
const IDLE_CLOSE_INTERVAL_MS = 50;
/**
 * How long an idle connection stays open, longer than a proxy keeps it for reuse: 2 minutes in Caddy,
 * 90 seconds in Traefik and 60 in nginx. When the server closes first, a message that the proxy sends
 * at that moment is lost, and the visitor gets a 502.
 */
const KEEP_ALIVE_TIMEOUT_MS = 150_000;

function isRole(value: string | undefined): value is Role {
  return ROLES.some((role) => role === value);
}

function withTimeout(work: Promise<unknown>): Promise<void> {
  return Promise.race([
    work.then(() => undefined),
    delay(CHECK_TIMEOUT_MS, undefined, { ref: false }).then(() => {
      throw new Error("check timed out");
    }),
  ]);
}

/** Stops the start when a connection's role skips row-level security. A database that is down waits. */
async function requireSafeRole(pool: pg.Pool): Promise<void> {
  const problem = await unsafeRole(pool).catch((err: unknown) => {
    logger.warn({ err }, "the database role could not be checked");
    return null;
  });
  if (problem === null) return;
  logger.error(problem);
  process.exit(2);
}

const role = process.argv[2];
if (!isRole(role)) {
  console.error(`Usage: main.ts <${ROLES.join("|")}>`);
  process.exit(2);
}

const config = loadConfig(process.env);
// Before the logger, so that Sentry sees what it writes.
const stopErrorReports = await startErrorReports(config, role, serverPackage.version);
const logger = pino({ level: config.LOG_LEVEL });
const stops: (() => Promise<unknown>)[] = [];
let stopping = false;
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
const pushKeys = pushKeysFromConfig(config);
// Unset on a self-hosted install, which then never turns on the code in ee/.
const cloud = cloudFromConfig(config);
const push = pushKeys === undefined ? undefined : createPush(pushKeys);
const nativePush = createNativePush(nativePushFromConfig(config));
const telegram =
  config.TELEGRAM_ALERT_BOT_TOKEN === undefined
    ? undefined
    : createTelegramBot({ token: config.TELEGRAM_ALERT_BOT_TOKEN, publicUrl: config.PUBLIC_URL });
const webhooks = { allowPrivate: config.WEBHOOK_ALLOW_PRIVATE };
const inboundEmail = inboundEmailFromConfig(config);
const shipmailSending = sendingFromConfig(config);
const uploadsFor = () =>
  createUploads({
    store: storeFromConfig(config),
    secret: config.AUTH_SECRET,
    publicUrl: config.PUBLIC_URL,
    origin: config.UPLOADS_ORIGIN,
  });
const smtp = smtpFromConfig(config);

if (role === "web" || role === "all") {
  const mailer = smtp === undefined ? undefined : createMailer(smtp.url, smtp.from);
  // A request waits at most 5 s for a connection, or for its workspace's turn (see inTurn), then gets
  // 503 busy. The turns keep one workspace whose sends queue on its row lock to a few connections.
  const pool = openPool({
    connectionString: config.DATABASE_URL,
    max: WEB_CONNECTIONS,
    connectionTimeoutMillis: 5000,
    // The pool closes a connection after 10 idle seconds, and a new one costs the next request about
    // 20 ms. The probes find one that a firewall dropped without a word before a request does.
    min: WARM_CONNECTIONS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
  });
  // Stop a Valkey outage from queueing commands, because a send must still succeed without it.
  const valkey = new Redis(config.VALKEY_URL, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    // A Valkey that accepts a connection and stops answering must not hold up a request.
    commandTimeout: 2000,
  });
  valkey.on("error", (err) => logger.error({ err }, "valkey error"));

  await requireSafeRole(pool);
  const live = createLive(valkey, config.VALKEY_URL, logger);
  const db = drizzle(pool, { schema });
  const problem = await cloudProblem(cloud, db);
  if (problem !== null) {
    logger.error(problem);
    process.exit(2);
  }
  const lastSeen = createLastSeen(db, logger);
  const app = createApp({
    appReview: appReviewFromConfig(config),
    trustedProxyHops: config.TRUSTED_PROXY_HOPS,
    limitScale: config.RATE_LIMIT_SCALE,
    ipSecret: config.AUTH_SECRET,
    alerts: {
      push,
      nativePush,
      telegram,
      emailAvailable: mailer !== undefined,
      secret: config.AUTH_SECRET,
    },
    cloud,
    mailer,
    auth: createAuth({ db, secret: config.AUTH_SECRET, baseURL: config.PUBLIC_URL }),
    db,
    uploads: uploadsFor(),
    inboundEmail,
    shipmailSending,
    webhooks,
    live,
    lastSeen,
    valkey,
    countryOf: loadCountries(config.GEOIP_COUNTRY_FILE, logger),
    logger,
    metricsToken: config.METRICS_TOKEN,
    telemetryLocked: telemetryLocked(config),
    widgetDirectory: config.WIDGET_DIR,
    operatorDirectory: config.OPERATOR_DIR,
    publicUrl: config.PUBLIC_URL,
    helpDomain: config.HELP_DOMAIN,
    checks: {
      postgres: () => withTimeout(pool.query("select 1")),
      valkey: () => withTimeout(valkey.ping()),
    },
  });
  const server: ServerType = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
    logger.info({ port: info.port, role }, "listening");
  });
  if ("keepAliveTimeout" in server) server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  stops.push(
    // Streams first, because the server waits for open connections before it closes.
    async () => live.stop(),
    () =>
      new Promise((resolve) => {
        // Each connection closes once it is idle, as close waits for all of them. A new request on an
        // open one still gets its answer, which tells a proxy to send no other there.
        server.prependListener("request", (_request, response) => {
          response.setHeader("connection", "close");
        });
        const idle = setInterval(() => {
          if ("closeIdleConnections" in server) server.closeIdleConnections();
        }, IDLE_CLOSE_INTERVAL_MS);
        server.close((error) => {
          clearInterval(idle);
          resolve(error);
        });
        // A client that stopped reading would hold its connection open past Docker's kill.
        const drop = setTimeout(() => {
          if ("closeAllConnections" in server) server.closeAllConnections();
        }, 2000);
        drop.unref();
      }),
    // The streams that just ended still note when their visitors left.
    () => lastSeen.settled(),
    () => pool.end(),
    async () => valkey.disconnect(),
  );
}

if (role === "worker" || role === "all") {
  if (config.WORKER_DATABASE_URL === undefined) {
    logger.error("WORKER_DATABASE_URL is required for the worker");
    process.exit(2);
  }
  const pool = openPool({ connectionString: config.WORKER_DATABASE_URL, max: 5 });
  await requireSafeRole(pool);
  const workerDb = drizzle(pool, { schema });
  // Publishes, to wake open inboxes after a billing change, and reads the site's hours to copy them
  // to Postgres. A lost signal loses no data.
  const publisher = new Redis(config.VALKEY_URL, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 2000,
  });
  publisher.on("error", (err) => logger.error({ err }, "valkey error"));
  const signals = createSignals(publisher, logger);
  const sweep = mailboxSweepFor(signals, publisher);
  // The outbound messages whose time came write messages, through the app's role. Two imports can
  // hold a connection each while they write a page, and the third stays free for the messages.
  const appPool = openPool({ connectionString: config.DATABASE_URL, max: 3 });
  // `all` checked this role already, for the web side.
  if (role === "worker") await requireSafeRole(appPool);
  const worker = startWorker({
    db: workerDb,
    allowTelemetry: !telemetryLocked(config),
    appDb: drizzle(appPool, { schema }),
    cloud,
    limits: cloudLimits(cloud, publisher, logger) ?? NO_LIMITS,
    signals,
    valkey: publisher,
    logger,
    push,
    nativePush,
    telegram,
    // Its own connections, so the web side's emails never queue in front of an alert, whose time
    // starts when it gets a connection.
    mailer: smtp === undefined ? undefined : createMailer(smtp.url, smtp.from),
    publicUrl: config.PUBLIC_URL,
    secret: config.AUTH_SECRET,
    store: storeFromConfig(config),
    uploads: uploadsFor(),
    inboundDomain: inboundEmail?.domain,
    shipmail: shipmailSending && createShipmailSending(shipmailSending),
    sweepMailbox: sweep?.run,
    webhooks,
  });
  // A wake only shortens the worker's idle wait, so a lost one delays an alert by a poll at most.
  const wakes = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: null });
  wakes.on("error", (err) => logger.error({ err }, "valkey subscriber error"));
  wakes.on("message", () => worker.wake());
  wakes.on("ready", () => {
    // autoResubscribe restores only an acknowledged channel, and a fatal error can reject a queued
    // subscribe. Subscribing twice is harmless. Wakes sent while it was away are gone, so it looks.
    wakes.subscribe(WORKER_CHANNEL).catch((err: unknown) => {
      logger.warn({ err }, "the worker could not subscribe to wakes");
    });
    worker.wake();
  });
  stops.push(
    // Wakes first, as the worker no longer needs them while it stops.
    async () => wakes.disconnect(),
    () => worker.stop(),
    () => pool.end(),
    () => appPool.end(),
    async () => sweep?.pool.end(),
    async () => publisher.disconnect(),
  );
}

/**
 * A pool whose lost connections never stop the process, as when Postgres restarts. The pool listens
 * for errors only on its idle connections, and Node exits on an error event that nobody hears. For
 * a connection in use there is nothing to log here, because its query fails with the same error.
 */
function openPool(options: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(options);
  pool.on("error", (err) => logger.error({ err }, "postgres pool error"));
  pool.on("connect", (client) => client.on("error", () => undefined));
  return pool;
}

/**
 * The sweep of the Shipmail mailbox, when Shipmail is set. It takes emails as the webhook does,
 * through the app's role, so the worker's own role writes no messages. Its two connections are the
 * sweep's lock and the intake's writes.
 */
function mailboxSweepFor(signals: Signals, valkey: Redis) {
  const shipmail = inboundEmail?.shipmail;
  if (inboundEmail === undefined || shipmail === undefined) return undefined;
  const pool = openPool({ connectionString: config.DATABASE_URL, max: 2 });
  const db = drizzle(pool, { schema });
  const { domain, ownAddress } = inboundEmail;
  const intake = createEmailIntake({
    inbox: supportInbox(cloud?.welcome?.workspaceId, domain),
    db,
    domain,
    ownAddress,
    uploads: uploadsFor(),
    limits: cloudLimits(cloud, valkey, logger) ?? NO_LIMITS,
    live: signals,
    rateLimit: createRateLimit(valkey, logger, config.RATE_LIMIT_SCALE),
    whoCanTake: createWhoCanTake(db, createPresence(valkey, logger)),
  });
  return { pool, run: mailboxSweep({ db, intake, domain, settings: shipmail, logger }) };
}

async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "stopping");
  const forced = setTimeout(() => {
    logger.error("stop timed out");
    process.exit(1);
  }, STOP_TIMEOUT_MS);
  // Error reports last, so they still send what the other stops log.
  for (const stopOne of stopErrorReports === undefined ? stops : [...stops, stopErrorReports]) {
    await stopOne().catch((err: unknown) => logger.error({ err }, "stop failed"));
  }
  clearTimeout(forced);
  logger.info("stopped");
  process.exit(0);
}
