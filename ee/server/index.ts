// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { eq } from "drizzle-orm";
import type { Redis } from "iovalkey";
import type { Logger } from "pino";
import type { App } from "../../apps/server/src/app.ts";
import type { Auth } from "../../apps/server/src/auth.ts";
import type { NoticeCloud } from "../../apps/server/src/cloud-notice.ts";
import type { Config } from "../../apps/server/src/config.ts";
import { subscription } from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import type { WelcomeFace } from "../../apps/server/src/inbox.ts";
import type { Limits } from "../../apps/server/src/limits.ts";
import type { Live, Signals } from "../../apps/server/src/live.ts";
import type { Mailer } from "../../apps/server/src/mailer.ts";
import type { RateLimit } from "../../apps/server/src/rate-limit.ts";
import type { CopyChange, CopyReply, CopyVisitorReply } from "../../apps/server/src/reply-copy.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import type { ObjectStore } from "../../apps/server/src/storage.ts";
import { CLOUD_CONTACT } from "../plans.ts";
import { registerAdmin } from "./admin.ts";
import { sampleCloud } from "./admin-data.ts";
import { captureWorkspaceEvent } from "./analytics.ts";
import { type BillingOptions, billingFromConfig, createBilling } from "./billing.ts";
import { registerBillingRoutes } from "./billing-routes.ts";
import { runLifecycle } from "./lifecycle.ts";
import { registerOnboardingStop } from "./lifecycle-emails.ts";
import { createLimits, type LimitOptions } from "./limits.ts";
import { createCloudNotice } from "./notices.ts";
import { removeOldUploads } from "./retention.ts";
import { registerSignup, type SignupMode } from "./signup.ts";
import { registerSupportAccount } from "./support-account.ts";
import { registerSupportChat } from "./support-chat.ts";
import { createTelegram, type TelegramSettings, telegramFromConfig } from "./telegram.ts";
import {
  createCopyChange,
  createReplyCopies,
  type WelcomeSettings,
  welcomeFace,
  welcomeProblem,
} from "./welcome.ts";

export { supportInbox } from "./lifecycle-emails.ts";

/** For `chat demo`, which adds teammates within the plan's limit. */
export { seatsTaken, workspacePlan } from "./limits.ts";
/** For `chat signups`, which lists the early signups that wait for the cloud. */
export { freeWorkspace, signupsCsv } from "./signup.ts";

/**
 * The entry point that core calls: once in the app, once in the worker. Nothing here runs on a
 * server without the cloud's settings, so a self-hosted install never turns this folder on.
 */
export interface CloudSettings {
  adminId?: string | undefined;
  weeklyDigest?: boolean | undefined;
  /** The cloud plan's billing. Signup then asks for payment, and Checkout and the webhook exist. */
  billing?: BillingOptions | undefined;
  /** `early` opens signup with no billing, before the cloud takes payments. Billing overrides it. */
  signup?: "early" | undefined;
  /** Smaller limits, for tests. The plan's own apply otherwise. */
  limits?: LimitOptions | undefined;
  /** Each new workspace starts with a chat with the founder. Off when unset. */
  welcome?: WelcomeSettings | undefined;
  /** The API key of the welcome workspace that may read a customer's account. None when unset. */
  supportApiKeyId?: string | undefined;
  /** Admin notices about signups and billing, in a Telegram group. Off when unset. */
  telegram?: TelegramSettings | undefined;
  /** Dinghy's PostHog project, which the cloud's app reports to. Off when unset. */
  analytics?: Analytics | undefined;
}

/** A PostHog project: its public key and the address that takes its events. */
interface Analytics {
  key: string;
  host: string;
}

/** The cloud's settings, or none on a self-hosted install, which leaves them all unset. */
export function cloudFromConfig(config: Config): CloudSettings | undefined {
  const billing = billingFromConfig(config);
  if (billing === undefined && config.CLOUD_SIGNUP === undefined) return undefined;
  const workspaceId = config.CLOUD_WELCOME_WORKSPACE_ID;
  const operatorEmail = config.CLOUD_WELCOME_OPERATOR_EMAIL;
  const welcome =
    workspaceId === undefined || operatorEmail === undefined
      ? undefined
      : { workspaceId, operatorEmail };
  const key = config.CLOUD_POSTHOG_KEY;
  const analytics = key === undefined ? undefined : { key, host: config.CLOUD_POSTHOG_HOST };
  return {
    billing,
    adminId: config.CLOUD_ADMIN_OPERATOR_ID,
    weeklyDigest: config.CLOUD_ADMIN_DIGEST === "weekly",
    signup: config.CLOUD_SIGNUP,
    welcome,
    supportApiKeyId: config.CLOUD_SUPPORT_API_KEY_ID,
    telegram: telegramFromConfig(config),
    analytics,
  };
}

/** Why the web role cannot start with these settings, or null when it can. */
export async function cloudProblem(
  settings: CloudSettings | undefined,
  db: Database,
): Promise<string | null> {
  if (settings?.welcome === undefined) return null;
  return welcomeProblem(db, settings.welcome);
}

export interface CloudDeps {
  auth: Auth;
  db: Database;
  live: Live;
  logger: Logger;
  mailer: Mailer | undefined;
  rateLimit: RateLimit;
  /** Where images live, so a welcome chat can copy one. None on a server without images. */
  store: ObjectStore | undefined;
  valkey: Redis | null;
}

/** What the app needs from the cloud: its flags, the delete hook and its routes. */
export interface Cloud {
  adminId: string | undefined;
  billing: boolean;
  largerPlans: boolean;
  signup: SignupMode;
  /** Where the app reports its page views, or null without analytics. */
  analytics: Analytics | null;
  /** Cancels the subscription before the owner's delete. A throw stops the delete. */
  beforeDelete: ((workspaceId: string) => Promise<void>) | undefined;
  now: () => Date;
  /** The plan's limits on operators, images and open streams. */
  limits: Limits;
  /** Where a suspended workspace's operators write to. */
  contact: string;
  /** Copies a reply in a welcome chat to its other side. */
  copyReply: CopyReply | undefined;
  /** Copies what the customer writes to that chat in the widget. */
  copyVisitorReply: CopyVisitorReply | undefined;
  /** Gives that copy the reply's edit or delete. */
  copyChange: CopyChange | undefined;
  /** The founder's operator, whose picture the new workspace's welcome chat shows. */
  welcomeFace: WelcomeFace | undefined;
  /** Tells the cloud's admins about a widget's first site and a new operator. */
  notice: NoticeCloud | undefined;
  /** Checkout, the portal, the webhook and signup. */
  registerRoutes(app: App, setup: Setup): void;
}

/** How signup works, or null when the cloud is off. */
const signupMode = (settings: CloudSettings | undefined): SignupMode | null =>
  settings?.billing !== undefined ? "payment" : settings?.signup === "early" ? "early" : null;

/** The plan's limits for a message the worker writes, or none when the cloud is off. */
export function cloudLimits(
  settings: CloudSettings | undefined,
  valkey: Redis | null,
  logger: Logger,
): Limits | undefined {
  return signupMode(settings) === null ? undefined : createLimits(valkey, logger, settings?.limits);
}

/** The cloud's part of the app, or none when its settings are unset. */
export function createCloud(
  settings: CloudSettings | undefined,
  deps: CloudDeps,
): Cloud | undefined {
  const billing = settings?.billing;
  const signup = signupMode(settings);
  if (signup === null) return undefined;
  const { auth, db, live, logger, mailer, rateLimit, store, valkey } = deps;
  const client = billing === undefined ? undefined : createBilling(billing, db, logger, live);
  const limits = createLimits(valkey, logger, settings?.limits);
  const welcome = settings?.welcome;
  const now = client?.now ?? (() => new Date());
  const notify = createTelegram(settings?.telegram, logger);
  const analytics = settings?.analytics;
  const copies =
    welcome && createReplyCopies(welcome, { db, limits, live, logger, rateLimit, store });
  const telegramNotice = cloudNotice(settings, db, logger);
  return {
    adminId: settings?.adminId,
    billing: client !== undefined,
    largerPlans: billing?.planChanges !== undefined,
    signup,
    analytics: analytics ?? null,
    now,
    limits,
    contact: CLOUD_CONTACT,
    copyReply: copies?.copyReply,
    copyVisitorReply: copies?.copyVisitorReply,
    copyChange: welcome === undefined ? undefined : createCopyChange({ db, live }),
    welcomeFace: welcome === undefined ? undefined : welcomeFace(welcome),
    notice:
      analytics === undefined
        ? telegramNotice
        : (event) => {
            telegramNotice?.(event);
            if (event.kind !== "widget_installed") return;
            void captureWorkspaceEvent(analytics, "widget installed", event.workspaceId).catch(() =>
              logger.warn({ workspaceId: event.workspaceId }, "widget install analytics failed"),
            );
          },
    beforeDelete:
      client &&
      (async (workspaceId) => {
        const [found] = await withWorkspace(db, workspaceId, (tx) =>
          tx
            .select({ customerId: subscription.stripeCustomerId })
            .from(subscription)
            .where(eq(subscription.workspaceId, workspaceId)),
        );
        if (found !== undefined) await client.settleSubscriptions(found.customerId, "cancel_all");
      }),
    registerRoutes(app, setup) {
      if (settings?.adminId) {
        const { adminId } = settings;
        registerAdmin(app, {
          db,
          logger,
          setup,
          adminId,
          supportId: welcome?.workspaceId,
          billing,
        });
      }
      if (billing !== undefined && client !== undefined) {
        registerBillingRoutes(app, { auth, billing, client, db, rateLimit });
        registerOnboardingStop(app, { db, secret: auth.options.secret, rateLimit });
      }
      registerSupportChat(app, { auth, db, welcome });
      const apiKeyId = settings?.supportApiKeyId;
      if (welcome !== undefined && apiKeyId !== undefined) {
        registerSupportAccount(app, { db, supportId: welcome.workspaceId, apiKeyId, now });
      }
      registerSignup(app, {
        auth,
        db,
        live,
        logger,
        mailer,
        mode: signup,
        now: client?.now,
        notify,
        rateLimit,
        valkey,
        welcome,
      });
    },
  };
}

/** Hands the worker's notices to the cloud's admins, or none without Telegram. */
export function cloudNotice(
  settings: CloudSettings | undefined,
  db: Database,
  logger: Logger,
): NoticeCloud | undefined {
  const notify = createTelegram(settings?.telegram, logger);
  return notify && createCloudNotice({ db, logger, notify });
}

export interface CloudWorkerDeps {
  appDb: Database;
  inboundDomain?: string | undefined;
  db: Database;
  logger: Logger;
  publicUrl: string;
  /** Signs the stop link in onboarding emails. */
  secret: string;
  signals: Signals;
}

/** One pass of the cloud's jobs. The lifecycle claims its rows for its own 10 minutes. */
export type CloudWorkerStep = (pass: { mailer: Mailer | undefined }) => Promise<void>;

/**
 * The cloud's worker pass: images and files older than 12 months go, and with billing, the subscription
 * lifecycle runs. None on a self-hosted install.
 */
export function cloudWorkerStep(
  settings: CloudSettings | undefined,
  { appDb, db, logger, publicUrl, secret, signals, inboundDomain }: CloudWorkerDeps,
): CloudWorkerStep | undefined {
  if (settings === undefined) return undefined;
  const billing =
    settings.billing === undefined
      ? undefined
      : createBilling(settings.billing, db, logger, signals);
  const notify = createTelegram(settings.telegram, logger);
  const { analytics } = settings;
  const onFirstPayment =
    analytics &&
    ((workspaceId: string) => {
      captureWorkspaceEvent(analytics, "subscription paid", workspaceId).catch(() =>
        logger.warn({ workspaceId }, "first payment analytics failed"),
      );
    });
  const sample =
    settings.adminId &&
    sampleCloud(
      db,
      appDb,
      settings.welcome?.workspaceId,
      settings.weeklyDigest ? notify : undefined,
    );
  return async ({ mailer }) => {
    const removed = await removeOldUploads(db);
    if (removed > 0) logger.info({ removed }, "removed images and files older than 12 months");
    if (billing !== undefined) {
      await runLifecycle({
        inboundDomain,
        supportId: settings.welcome?.workspaceId,
        db,
        billing,
        logger,
        mailer,
        publicUrl,
        secret,
        notify,
        onFirstPayment,
      });
    }
    if (sample) await sample();
  };
}
