import { setTimeout as delay } from "node:timers/promises";
import type { Redis } from "iovalkey";
import type { Logger } from "pino";
import { type CloudSettings, cloudNotice, cloudWorkerStep } from "../../../ee/server/index.ts";
import {
  type AlertSender,
  type ClaimedDelivery,
  claimDeliveries,
  finishDelivery,
  postponeDelivery,
  releaseDelivery,
  retryDelivery,
} from "./alert-queue.ts";
import {
  type AlertPlan,
  fanOutAlerts,
  MAX_ATTEMPTS,
  planDelivery,
  pruneOnce,
  sendToOperator,
} from "./alerts.ts";
import { openRuns, runCampaignRuns } from "./campaign-runs.ts";
import { endDueCampaigns } from "./campaigns.ts";
import type { Database } from "./db/tenant.ts";
import { dropAbandonedImages } from "./help/images.ts";
import { checkOldPages } from "./help/old-pages.ts";
import {
  type DueImport,
  dueImports,
  type ImportRunner,
  runImportPage,
  sweepEndedJobs,
} from "./imports/index.ts";
import { type Limits, NO_LIMITS } from "./limits.ts";
import { noLive, OPERATORS, type Signals } from "./live.ts";
import { emailFailureReason, MAIL_CONNECTIONS, type Mailer, recipientRejected } from "./mailer.ts";
import { recordHeartbeat } from "./metrics.ts";
import type { NativePush } from "./native-push.ts";
import { pruneOAuth } from "./oauth-grants.ts";
import { expireOutbound, runDueOutbound } from "./outbound.ts";
import type { Push } from "./push.ts";
import { checkSenders } from "./sender-address.ts";
import { senderReference } from "./sender-events.ts";
import { ShipmailBusyError, type ShipmailSender } from "./shipmail-sending.ts";
import { rollUpHours } from "./site-hours.ts";
import {
  type ClaimedDeletion,
  claimDeletions,
  finishDeletion,
  type ObjectStore,
  retryDeletion,
} from "./storage.ts";
import type { TelegramBot } from "./telegram-bot.ts";
import { pruneReports, sendDueReport } from "./telemetry.ts";
import { MINUTE_MS, RETENTION_MS } from "./time.ts";
import { trialEmailsWait } from "./trial.ts";
import { removalWorkerStep } from "./two-factor-removal.ts";
import type { Uploads } from "./uploads.ts";
import { alertLongWaits } from "./wait-alerts.ts";
import {
  abandonWebhook,
  type ClaimedWebhook,
  claimWebhookDeliveries,
  deliverWebhook,
  fanOutWebhooksOne,
  PUBLIC_ONLY,
  WEBHOOK_MAX_ATTEMPTS,
  type WebhookPolicy,
} from "./webhooks.ts";
import { idleWait, pendingFanOut } from "./worker-idle.ts";
import { purgeDeletedWorkspaces } from "./workspace-delete.ts";

export interface Worker {
  stop(): Promise<void>;
  /** Check for new alerts and webhooks now instead of waiting for the next poll. */
  wake(): void;
}

interface WorkerOptions {
  db: Database;
  /**
   * The app's role, which writes the outbound messages whose time came, as they write messages and
   * the worker's own role writes none.
   */
  appDb: Database;
  allowTelemetry?: boolean;
  logger: Logger;
  push?: Push | undefined;
  nativePush?: NativePush | undefined;
  telegram?: TelegramBot | undefined;
  mailer?: Mailer | undefined;
  /** Where deleted conversations' uploads are removed from. */
  store?: ObjectStore | undefined;
  /** Signs the image URLs in a webhook's message. Without it, a webhook's image is null. */
  uploads?: Uploads | undefined;
  /** Whether webhooks may go over http and to private addresses. */
  webhooks?: WebhookPolicy;
  /** Dinghy Cloud's settings, read by `ee/`. Without billing, no subscription lifecycle runs. */
  cloud?: CloudSettings | undefined;
  /** The plan's storage limit, which imported files count against. None on a self-hosted install. */
  limits?: Limits;
  /** Where imports' requests go. Tests replace it, because the tools are on the internet. */
  importTransport?: ImportRunner["transport"];
  /** Wakes open inboxes after a billing change. */
  signals?: Signals | undefined;
  /** Holds the site's hours, which the worker copies to Postgres. Without it, none are copied. */
  valkey?: Redis | undefined;
  publicUrl: string;
  secret: string;
  /** The domain of reply addresses. Without it, emails to visitors take no replies. */
  inboundDomain?: string | undefined;
  /** Sends from the teams' own addresses. Without it, every email comes from the server's own. */
  shipmail?: ShipmailSender | undefined;
  /** Sweeps the Shipmail mailbox for replies still to come in. Without it, Shipmail is off. */
  sweepMailbox?: ((stopping: AbortSignal) => Promise<void>) | undefined;
  /** How often the subscription lifecycle and the purge of deleted workspaces run. */
  lifecycleMs?: number;
  pollMs?: number;
  retryMs?: number;
  deleteTimeoutMs?: number;
  /** How long one email may take before it becomes a retry. */
  mailTimeoutMs?: number;
  /** How long a step beside the maintenance loop may run before the worker counts as stuck. */
  stuckStepMs?: number;
}

const BATCH = 10;
/**
 * Alerts in flight at once, for each kind of sender. Each finished one frees a slot, so a slow
 * device holds only its own. An email waits in its slot for a free connection, so a few more slots
 * than connections keep the next emails ready, and no long queue waits on a claim that runs out.
 */
const ALERTS_IN_FLIGHT: Record<AlertSender, number> = {
  devices: 20,
  mail: 2 * MAIL_CONNECTIONS,
};
/** Webhook requests in flight at once: one share for slow webhooks, and one they cannot take. */
const WEBHOOKS_IN_FLIGHT = 40;
/** The most requests one webhook may hold, and the most that all slow webhooks hold together. */
const WEBHOOK_SHARE = 20;
/** A webhook that takes this long to answer is slow. */
const SLOW_WEBHOOK_MS = 2000;
/** How long the worker remembers whether a webhook is quick or slow. */
const WEBHOOK_PACE_MS = 5 * MINUTE_MS;
/** How long a claimed delivery or deletion stays with this worker before another may take it. */
const CLAIM_MS = MINUTE_MS;
const FAN_OUT_BATCH = 50;
/**
 * Imports that read a page at once, each of another workspace. Two let a quick import pass a slow
 * one. More take memory and CPU from the chats: five with large files took 160 MB more than one.
 */
const IMPORTS_IN_FLIGHT = 2;
/** Due imports that take turns for those slots. */
const IMPORT_BATCH = 5;
const PRUNE_EVERY_MS = 60 * MINUTE_MS;
const LIFECYCLE_EVERY_MS = MINUTE_MS;
/** How often the site's hours go from Valkey to Postgres, which is how far behind Postgres can be. */
const ROLL_UP_EVERY_MS = MINUTE_MS;
/** How often Shipmail is asked about the teams' domains, as often as it checks a new one's DNS. */
const CHECK_SENDERS_EVERY_MS = 5 * MINUTE_MS;
const MAIL_TIMEOUT_MS = 20_000;
/** Over how long the emails that wait for Shipmail's limit come back. */
const SHIPMAIL_BUSY_SPREAD_MS = MINUTE_MS;
/** How long an idle loop waits before it looks again, unless a wake ends the wait. */
const POLL_MS = 2000;
/** The first wait before a failed alert or file deletion is tried again. */
const RETRY_MS = 30_000;
/** How long one file deletion may take before it becomes a retry. */
const DELETE_TIMEOUT_MS = 30_000;
/**
 * How long a step beside the maintenance loop may run before the worker counts as stuck. Twenty
 * billing emails to a mail server that hangs take over 3 minutes, and that is not stuck. It is the
 * lifecycle's own claim time, after which another worker may take the step's rows.
 */
const STUCK_STEP_MS = 10 * MINUTE_MS;
/** How often a worker records that its passes still finish. */
const HEARTBEAT_EVERY_MS = 30_000;
// A stop must finish before the process's 8-second limit.
const STOP_WAIT_MS = 5000;

const aborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/**
 * A stalled SMTP server must not hold the worker's pass, which also runs alerts and deletions. An
 * email waits for a free connection before its time starts, so a send that waits in nodemailer's
 * queue never times out there and goes out twice. An email that finds no free connection in time
 * becomes a retry: it never reached nodemailer, so it cannot go out twice either. A connection
 * counts as taken until nodemailer is done with it, even after the worker stopped waiting.
 */
function boundedMailer(mailer: Mailer, stopping: AbortSignal, timeoutMs: number): Mailer {
  const deadline = () => AbortSignal.any([stopping, AbortSignal.timeout(timeoutMs)]);
  let sending = 0;
  const waiters: (() => void)[] = [];
  // Every waiter checks again, because one that gave up waiting is still in the list, and waking
  // only the first could wake nobody. There are only a few of them.
  const freeConnection = () => {
    sending -= 1;
    for (const resolve of waiters.splice(0)) resolve();
  };
  return {
    async send(to, subject, text, extras) {
      const waiting = deadline();
      let gaveUp: Promise<never> | undefined;
      while (sending >= MAIL_CONNECTIONS) {
        gaveUp ??= aborted(waiting);
        await Promise.race([new Promise<void>((resolve) => waiters.push(resolve)), gaveUp]);
      }
      waiting.throwIfAborted();
      sending += 1;
      const sent = mailer.send(to, subject, text, extras).finally(freeConnection);
      await Promise.race([sent, aborted(deadline())]);
    },
  };
}

/**
 * How many rows to claim for `free` slots, and the workspace to leave out. The last slot is claimed
 * apart, so one workspace, whose receivers may all be slow, cannot hold every slot.
 */
function fairClaim(free: number, workspaces: Iterable<string>) {
  const active = free === 1 ? new Set(workspaces) : null;
  return {
    limit: Math.max(1, free - 1),
    skip: active?.size === 1 ? active.values().next().value : undefined,
  };
}

export function startWorker({
  db,
  appDb,
  allowTelemetry = false,
  logger,
  push,
  nativePush,
  telegram,
  mailer,
  store,
  uploads,
  webhooks = PUBLIC_ONLY,
  cloud,
  limits = NO_LIMITS,
  importTransport,
  signals = noLive,
  valkey,
  publicUrl,
  secret,
  inboundDomain,
  shipmail,
  sweepMailbox,
  lifecycleMs = LIFECYCLE_EVERY_MS,
  pollMs = POLL_MS,
  retryMs = RETRY_MS,
  deleteTimeoutMs = DELETE_TIMEOUT_MS,
  mailTimeoutMs = MAIL_TIMEOUT_MS,
  stuckStepMs = STUCK_STEP_MS,
}: WorkerOptions): Worker {
  const stopping = new AbortController();
  const bounded =
    mailer === undefined ? undefined : boundedMailer(mailer, stopping.signal, mailTimeoutMs);
  const cloudStep = cloudWorkerStep(cloud, {
    appDb,
    db,
    logger,
    publicUrl,
    secret,
    signals,
    inboundDomain,
  });
  const noticeCloud = cloudNotice(cloud, db, logger);
  const removalStep = removalWorkerStep({
    db,
    logger,
    mailer: bounded,
    push,
    nativePush,
    signals,
    publicUrl,
    secret,
    retryMs,
  });
  const channels = {
    push: push !== undefined,
    nativePushProviders: nativePush?.providers ?? [],
    telegram: telegram !== undefined,
    email: mailer !== undefined,
  };
  // Maintenance, event processing and delivery run independently.
  const fanOutIdle = idleWait(stopping.signal);
  const pushesIdle = idleWait(stopping.signal);
  const mailIdle = idleWait(stopping.signal);
  const hooksIdle = idleWait(stopping.signal);
  const importsIdle = idleWait(stopping.signal);

  /** Sends a visitor's email from the team's own address, and says whether it went. */
  const sendFromOwnAddress = async (
    row: ClaimedDelivery,
    plan: Extract<AlertPlan, { channel: "email" }>,
    headers: Record<string, string> | undefined,
  ): Promise<boolean> => {
    // The last try goes from the server's address, so an outage at Shipmail loses no email.
    if (shipmail === undefined || !plan.from || !plan.carries) return false;
    if (row.attempts >= MAX_ATTEMPTS) return false;
    const mail = {
      from: plan.from,
      to: plan.to,
      subject: plan.subject,
      body: plan.text,
      html: plan.html ?? "",
      headers,
      replyTo: plan.replyTo,
      reference: senderReference(row.workspaceId, row.id, plan.carries.toSeq),
    };
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(mailTimeoutMs)]);
    try {
      if ((await shipmail.send(mail, signal)) === "sent") return true;
    } catch (err) {
      // A large campaign waits its turn, but no email waits for hours.
      if (!(err instanceof ShipmailBusyError && row.isLate)) throw err;
      return false;
    }
    logger.warn(
      { workspaceId: row.workspaceId },
      "Shipmail refused an email from a team's address",
    );
    return false;
  };

  const send = async (
    row: ClaimedDelivery,
    plan: Exclude<AlertPlan, { channel: "later" }>,
  ): Promise<"sent" | "sent_from_own_address" | "skipped"> => {
    if (plan.channel === "push") {
      const result = await sendToOperator(
        db,
        { push, nativePush, telegram },
        plan.operatorId,
        plan.payload,
        stopping.signal,
      );
      // A retry would alert the working devices again, so one device reaching the operator is enough.
      if (result.sent === 0 && result.failed > 0) {
        throw new Error(`${result.failed} push devices failed`);
      }
      return result.sent > 0 ? "sent" : "skipped";
    }
    if (bounded === undefined) return "skipped";
    const headers =
      plan.stopUrl === undefined
        ? undefined
        : {
            "list-unsubscribe": `<${plan.stopUrl}>`,
            "list-unsubscribe-post": "List-Unsubscribe=One-Click",
          };
    if (await sendFromOwnAddress(row, plan, headers)) return "sent_from_own_address";
    await bounded.send(plan.to, plan.subject, plan.text, {
      html: plan.html,
      headers,
      replyTo: plan.replyTo,
    });
    return "sent";
  };

  /** A reply email to a visitor finished, so the operators' threads show how it went. */
  const tellReceipts = ({ workspaceId, visitorId }: ClaimedDelivery) => {
    if (visitorId !== null) signals.tell(workspaceId, { kind: "receipts", visitorId });
  };

  /** The inbox and the cloud's admins hear about a trial's first email that waits. */
  const tellTrialFull = async (workspaceId: string, until: Date) => {
    if (!(await trialEmailsWait(db, workspaceId, until))) return;
    signals.wake(workspaceId, OPERATORS);
    noticeCloud?.({ kind: "trial_emails_full", workspaceId });
  };

  const deliver = async (row: ClaimedDelivery) => {
    // This row's earlier claims ended in crashes, so it does not get another.
    if (row.attempts > MAX_ATTEMPTS) {
      logger.error({ deliveryId: row.id }, "alert stopped after repeated crashes");
      await finishDelivery(db, row, "failed");
      tellReceipts(row);
      return;
    }
    try {
      const plan = await planDelivery(db, row, {
        publicUrl,
        secret,
        uploadsOrigin: uploads?.origin ?? publicUrl,
        inboundDomain,
        hasOwnSenders: shipmail !== undefined,
      });
      if (plan?.channel === "later") {
        if (plan.isTrialFull) await tellTrialFull(row.workspaceId, plan.until);
        await postponeDelivery(db, row, plan.until);
        return;
      }
      const outcome = plan === null ? "skipped" : await send(row, plan);
      if (outcome === "sent_from_own_address") {
        await finishDelivery(db, row, "sent", { fromOwnAddress: true });
      } else await finishDelivery(db, row, outcome);
      tellReceipts(row);
    } catch (err) {
      const rejected = recipientRejected(err);
      if (stopping.signal.aborted) {
        await releaseDelivery(db, row);
      } else if (err instanceof ShipmailBusyError) {
        // Spread, so the emails that wait do not all come back at once.
        const spread = Math.random() * SHIPMAIL_BUSY_SPREAD_MS;
        await postponeDelivery(db, row, new Date(err.until.getTime() + spread));
      } else if (rejected || row.attempts >= MAX_ATTEMPTS) {
        // An address that rejects mail is not a server fault to report.
        if (rejected) {
          logger.warn({ err, deliveryId: row.id }, "an alert's address refuses mail");
        } else {
          logger.error({ err, deliveryId: row.id }, "alert failed for good");
        }
        await finishDelivery(
          db,
          row,
          "failed",
          row.visitorId === null ? {} : { emailFailure: emailFailureReason(err) },
        );
        tellReceipts(row);
      } else {
        logger.warn({ err, deliveryId: row.id }, "alert failed and will retry");
        await retryDelivery(db, row, retryMs);
      }
    }
  };

  const removeFile = async (from: ObjectStore, row: ClaimedDeletion) => {
    try {
      // A stalled store must release the batch before its claims expire.
      const timeout = AbortSignal.timeout(deleteTimeoutMs);
      await Promise.race([from.delete(row.storageKey, timeout), aborted(timeout)]);
      await finishDeletion(db, row);
    } catch (err) {
      logger.warn({ err, deletionId: row.id }, "a file delete failed and will retry");
      await retryDeletion(db, row, retryMs);
    }
  };

  /**
   * The alerts one kind of sender sends, in slots of their own. A delivery holds no database
   * connection while it sends, so the slots only bound the open requests.
   */
  const alertSlots = (sender: AlertSender, idle: ReturnType<typeof idleWait>) => {
    const slots = ALERTS_IN_FLIGHT[sender];
    const inFlight = new Map<Promise<void>, string>();
    const start = async () => {
      const free = slots - inFlight.size;
      if (free <= 0) return false;
      const { limit, skip } = fairClaim(free, inFlight.values());
      const rows = await claimDeliveries(db, limit, CLAIM_MS, { sender, skipWorkspace: skip });
      for (const row of rows) {
        const job: Promise<void> = deliver(row)
          .catch((err) => logger.error({ err, deliveryId: row.id }, "alert could not finish"))
          .finally(() => {
            // A completion can unblock a claim only if the worker was at capacity, including
            // when a single workspace held all but the reserved slot.
            if (inFlight.size >= slots - 1) idle.wake();
            inFlight.delete(job);
          });
        inFlight.set(job, row.workspaceId);
      }
      return rows.length === limit;
    };
    return { inFlight, start };
  };
  const pushes = alertSlots("devices", pushesIdle);
  const mails = alertSlots("mail", mailIdle);
  /** New rows committed, of either kind. */
  const wakeAlerts = () => {
    pushesIdle.wake();
    mailIdle.wake();
  };

  /**
   * Runs one stage, which is busy when it answers true. A failure is logged and skips only this
   * stage, never the ones after it.
   */
  const stage = async (name: string, work: () => Promise<boolean> | Promise<void>) => {
    try {
      return (await work()) === true;
    } catch (err) {
      logger.error({ err, stage: name }, "worker stage failed");
      return false;
    }
  };

  const fanOut = async () => {
    // Count events, not transactions, so a burst still gives webhooks their turn.
    let done = 0;
    while (done < FAN_OUT_BATCH && !stopping.signal.aborted) {
      const count = await fanOutAlerts(db, channels, FAN_OUT_BATCH - done);
      if (count === 0) break;
      done += count;
      wakeAlerts();
    }
    return done > 0;
  };

  const fanOutWebhooks = async () => {
    let busy = false;
    for (let done = 0; done < FAN_OUT_BATCH && !stopping.signal.aborted; done++) {
      if (!(await fanOutWebhooksOne(db))) break;
      hooksIdle.wake();
      busy = true;
    }
    return busy;
  };

  // Webhooks get their own slots, so a slow receiver never holds an alert back. A webhook holds one
  // request until it answers, so many that hang at once cannot take every slot. After that a quick
  // one may hold a full share, and the slow ones divide one. The slots and the paces are this
  // process's own: each worker keeps room for quick webhooks by itself.
  const hooksInFlight = new Map<Promise<void>, ClaimedWebhook & { startedAt: number }>();
  /** How fast each webhook answered lately. Times are `performance.now()`. */
  const paces = new Map<string, { slow: boolean; until: number }>();
  /** How many requests each webhook holds. */
  const openRequests = () => {
    const open = new Map<string, number>();
    for (const { webhookId } of hooksInFlight.values()) {
      open.set(webhookId, (open.get(webhookId) ?? 0) + 1);
    }
    return open;
  };

  /** Notes a pace. A slow webhook stays slow until its time ends, even if one answer is quick. */
  const notePace = (webhookId: string, startedAt: number, now: number) => {
    const slow = now - startedAt >= SLOW_WEBHOOK_MS;
    if (slow || paces.get(webhookId)?.slow !== true) {
      paces.set(webhookId, { slow, until: now + WEBHOOK_PACE_MS });
    }
  };

  const startWebhook = (row: ClaimedWebhook) => {
    const startedAt = performance.now();
    const work =
      row.attempts > WEBHOOK_MAX_ATTEMPTS
        ? abandonWebhook(db, row)
        : deliverWebhook(db, row, {
            uploads,
            policy: webhooks,
            retryMs,
            stopping: stopping.signal,
          });
    const job: Promise<void> = work
      .catch((err) => logger.error({ err, deliveryId: row.id }, "webhook could not finish"))
      .finally(() => {
        // A completion can unblock a claim only if a limit held one back.
        if (
          hooksInFlight.size >= WEBHOOKS_IN_FLIGHT - 1 ||
          paces.get(row.webhookId)?.slow !== false ||
          (openRequests().get(row.webhookId) ?? 0) >= WEBHOOK_SHARE
        ) {
          hooksIdle.wake();
        }
        notePace(row.webhookId, startedAt, performance.now());
        hooksInFlight.delete(job);
      });
    hooksInFlight.set(job, { ...row, startedAt });
  };

  /** Claims and starts at most `most` rows. True when it got them all, so more may be due. */
  const claimWebhooks = async (most: number, which: { only: string[] } | { not: string[] }) => {
    const free = WEBHOOKS_IN_FLIGHT - hooksInFlight.size;
    if (free <= 0 || most <= 0) return false;
    const fair = fairClaim(
      free,
      [...hooksInFlight.values()].map((row) => row.workspaceId),
    );
    const limit = Math.min(fair.limit, most);
    const rows = await claimWebhookDeliveries(db, limit, CLAIM_MS, {
      skipWorkspace: fair.skip,
      ...which,
    });
    for (const row of rows) startWebhook(row);
    return rows.length === limit;
  };

  /** Claims for those of these webhooks that hold fewer than `each` requests. */
  const claimFor = async (webhookIds: string[], each: number, most: number) => {
    const open = openRequests();
    const only = webhookIds.filter((webhookId) => (open.get(webhookId) ?? 0) < each);
    if (only.length === 0) return false;
    // Every row of a claim may be one webhook's, so the one with the most requests sets the limit.
    const fullest = Math.max(...only.map((webhookId) => open.get(webhookId) ?? 0));
    return claimWebhooks(Math.min(most, each - fullest), { only });
  };

  const startWebhooks = async () => {
    const now = performance.now();
    for (const [webhookId, pace] of paces) if (pace.until <= now) paces.delete(webhookId);
    // A request that is still open can already be slow.
    for (const row of hooksInFlight.values()) {
      if (now - row.startedAt >= SLOW_WEBHOOK_MS) notePace(row.webhookId, row.startedAt, now);
    }
    const withPace = (slow: boolean) =>
      [...paces].filter(([, pace]) => pace.slow === slow).map(([webhookId]) => webhookId);

    // The quick ones go last, because a long queue of theirs would otherwise take every slot.
    const slow = withPace(true);
    const open = openRequests();
    const held = slow.reduce((sum, webhookId) => sum + (open.get(webhookId) ?? 0), 0);
    const each = Math.max(1, Math.floor(WEBHOOK_SHARE / slow.length));
    const moreSlow = await claimFor(slow, each, WEBHOOK_SHARE - held);
    const known = new Set([...paces.keys(), ...openRequests().keys()]);
    const moreNew = await claimWebhooks(1, { not: [...known] });
    const moreQuick = await claimFor(withPace(false), WEBHOOK_SHARE, WEBHOOK_SHARE);
    return moreSlow || moreNew || moreQuick;
  };

  /** The steps that run beside the maintenance loop, with when each one's current run started. */
  const steps = new Map<string, { startedAt: number; ended: Promise<void> }>();
  /**
   * Starts a step that waits on another service, and does not wait for it, so a file store or a
   * mail server that hangs never holds the maintenance loop. A step that still runs is not started
   * again. One that was busy runs again at once, as more may be due.
   */
  const startStep = (name: string, work: () => Promise<boolean> | Promise<void>) => {
    if (steps.has(name)) return;
    const step = { startedAt: performance.now(), ended: Promise.resolve() };
    steps.set(name, step);
    const run = async () => {
      while ((await stage(name, work)) && !stopping.signal.aborted) {
        step.startedAt = performance.now();
      }
      steps.delete(name);
    };
    step.ended = run();
  };

  // Its Shipmail calls can take minutes, so the sweep goes beside the pass and never holds it.
  let sweepRun: Promise<void> | undefined;
  const startSweep = () => {
    if (sweepMailbox === undefined || sweepRun !== undefined) return;
    sweepRun = sweepMailbox(stopping.signal)
      .catch((err: unknown) => logger.error({ err, stage: "mailbox sweep" }, "worker stage failed"))
      .finally(() => {
        sweepRun = undefined;
      });
  };

  const deleteFiles = async () => {
    if (store === undefined) return false;
    const deletions = await claimDeletions(db, BATCH, CLAIM_MS);
    await Promise.all(deletions.map((row) => removeFile(store, row)));
    return deletions.length > 0;
  };

  const outboundStep = async () => {
    // Expiry first, so a message whose send time and expiry both passed while the worker was down
    // never goes.
    const expired = await expireOutbound(db, appDb, signals, BATCH);
    return (await runDueOutbound(db, appDb, signals, BATCH)) || expired;
  };

  // A slow file store or billing provider must not delay the next visitor's alert.
  let fanOutPassed = false;
  const makingDeliveries = (async () => {
    let timedOut = false;
    while (!stopping.signal.aborted) {
      let pending = { alerts: true, webhooks: true };
      if (timedOut) {
        await stage("fan-out poll", async () => {
          pending = (await pendingFanOut(db)) ?? pending;
        });
      }
      const alerts = pending.alerts && (await stage("fan-out", fanOut));
      const hooks = pending.webhooks && (await stage("webhook fan-out", fanOutWebhooks));
      fanOutPassed = true;
      timedOut = !alerts && !hooks && !(await fanOutIdle.wait(pollMs));
    }
  })();

  let beatAt = 0;
  const heartbeat = async () => {
    // Record progress only after both maintenance and fan-out have finished a pass, and while no
    // step beside them is stuck, because nothing else would show that its work stopped.
    if (!fanOutPassed || Date.now() < beatAt) return;
    const now = performance.now();
    if ([...steps.values()].some(({ startedAt }) => now - startedAt > stuckStepMs)) return;
    fanOutPassed = false;
    await recordHeartbeat(db);
    beatAt = Date.now() + HEARTBEAT_EVERY_MS;
  };

  const running = (async () => {
    let pruneAt = 0;
    let lifecycleAt = 0;
    let rollUpAt = 0;
    let checkSendersAt = 0;
    let purging = false;
    while (!stopping.signal.aborted) {
      startStep("file deletions", deleteFiles);
      // Each pass, so a removal request's first warning goes out within seconds.
      startStep("two-factor removal", removalStep);
      startStep("old help pages", () => checkOldPages(db, appDb, importTransport));
      let busy = await stage("outbound messages", outboundStep);
      busy =
        (await stage("campaign runs", () => runCampaignRuns(db, appDb, signals, BATCH))) || busy;
      if (Date.now() >= pruneAt) {
        pruneAt = Date.now() + PRUNE_EVERY_MS;
        await stage("prune", async () => {
          await pruneOnce(db, new Date(Date.now() - RETENTION_MS));
          await pruneOAuth(db);
          await dropAbandonedImages(db, appDb);
          if (cloud !== undefined) await pruneReports(db);
        });
      }
      if (valkey !== undefined && Date.now() >= rollUpAt) {
        rollUpAt = Date.now() + ROLL_UP_EVERY_MS;
        await stage("site hours", () => rollUpHours(db, valkey));
      }
      if (shipmail !== undefined && Date.now() >= checkSendersAt) {
        checkSendersAt = Date.now() + CHECK_SENDERS_EVERY_MS;
        startStep("sender addresses", () =>
          checkSenders({ db, shipmail, mailer: bounded, logger, publicUrl }),
        );
      }
      // One batch a pass, so a large workspace's purge never holds up the other stages. Its uploads
      // go through the deletions above, and the purge keeps the workspace row until they are done.
      // It waits for the cloud step, which clears a deleted workspace's billing first, and which
      // could lock the same old uploads in another order. It comes before the next cloud step
      // starts, or that step could keep it waiting for good.
      if (purging && !steps.has("cloud") && !stopping.signal.aborted) {
        purging = await stage("purge", () => purgeDeletedWorkspaces(db));
        busy = purging || busy;
      }
      if (Date.now() >= lifecycleAt) {
        lifecycleAt = Date.now() + lifecycleMs;
        if (cloud === undefined && allowTelemetry) {
          startStep("usage report", async () => {
            try {
              await sendDueReport(db, appDb);
            } catch {
              logger.warn("Could not send the daily usage report");
            }
          });
        }
        // The cloud step keeps its own claim time, sized for slow Stripe calls and emails.
        startStep("cloud", async () => cloudStep?.({ mailer: bounded }));
        // A schedule's time is a minute at the finest, and an end date passes once.
        await stage("campaign schedules", async () => {
          await endDueCampaigns(db, appDb, signals);
          await openRuns(db, appDb);
        });
        await stage("wait alerts", async () => {
          if ((await alertLongWaits(db, channels)) > 0) wakeAlerts();
        });
        purging = true;
        startSweep();
      }
      await stage("heartbeat", heartbeat);
      if (busy) fanOutIdle.wake();
      else await delay(pollMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  })();

  // Alert traffic must not poll the webhook queue for every send, or vice versa.
  const poll = async (
    name: string,
    start: () => Promise<boolean>,
    idle: ReturnType<typeof idleWait>,
  ) => {
    while (!stopping.signal.aborted) {
      if (!(await stage(name, start))) await idle.wait(pollMs);
    }
  };
  const sendingPushes = poll("deliveries", pushes.start, pushesIdle);
  const sendingMail = poll("email deliveries", mails.start, mailIdle);
  const sendingHooks = poll("webhooks", startWebhooks, hooksIdle);

  const importRunner: ImportRunner = {
    db: appDb,
    finder: db,
    store,
    limits,
    authSecret: secret,
    logger,
    transport: importTransport,
  };
  // Each import's page has a slot of its own, so one with many files or a slow tool holds up no
  // other import. By job, so a page that has not claimed its job yet is not started twice.
  const importPages = new Map<string, Promise<void>>();
  /** The jobs that got a page last, the latest at the end, so the imports take turns. */
  let importTurns: string[] = [];
  const runPage = async (job: DueImport) => {
    let wasDue = false;
    try {
      wasDue = await runImportPage(importRunner, job);
    } catch (err) {
      logger.error({ err, stage: "imports", importJobId: job.jobId }, "worker stage failed");
    }
    importPages.delete(job.jobId);
    // The job's next page may be due now. A page that failed waits for the next poll.
    if (wasDue) importsIdle.wake();
  };
  const startImports = async () => {
    if (importPages.size < IMPORTS_IN_FLIGHT) {
      const due = await dueImports(importRunner, IMPORT_BATCH);
      due.sort((a, b) => importTurns.indexOf(a.jobId) - importTurns.indexOf(b.jobId));
      for (const job of due) {
        if (importPages.size >= IMPORTS_IN_FLIGHT) break;
        if (importPages.has(job.jobId)) continue;
        importPages.set(job.jobId, runPage(job));
        importTurns = [...importTurns.filter((jobId) => jobId !== job.jobId), job.jobId].slice(
          -(IMPORT_BATCH + IMPORTS_IN_FLIGHT),
        );
      }
    }
    return sweepEndedJobs(importRunner, IMPORT_BATCH);
  };
  const importing = poll("imports", startImports, importsIdle);

  logger.info("worker started");
  return {
    async stop() {
      stopping.abort(new Error("The worker is stopping"));
      fanOutIdle.wake();
      wakeAlerts();
      hooksIdle.wake();
      importsIdle.wake();
      await Promise.race([
        Promise.allSettled([
          makingDeliveries,
          running,
          sendingPushes,
          sendingMail,
          sendingHooks,
          importing,
        ]).then(() =>
          Promise.allSettled([
            ...pushes.inFlight.keys(),
            ...mails.inFlight.keys(),
            ...hooksInFlight.keys(),
            ...[...steps.values()].map(({ ended }) => ended),
            ...importPages.values(),
            sweepRun,
          ]),
        ),
        delay(STOP_WAIT_MS, undefined, { ref: false }),
      ]);
      logger.info("worker stopped");
    },
    wake() {
      fanOutIdle.wake();
    },
  };
}
