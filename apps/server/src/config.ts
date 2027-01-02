import { readFileSync } from "node:fs";
import { join } from "node:path";
import addressparser from "nodemailer/lib/addressparser";
import { z } from "zod";
import type { InboundEmail } from "./inbound-email.ts";
import type { AppReview } from "./native-auth.ts";
import type { NativePushConfig } from "./native-push.ts";
import type { PushKeys } from "./push.ts";
import type { ShipmailInbound } from "./shipmail-inbound.ts";
import type { ShipmailSending } from "./shipmail-sending.ts";

const schema = z.object({
  DINGHY_TELEMETRY: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  DO_NOT_TRACK: z
    .string()
    .default("0")
    .transform((v) => v !== "0" && v !== "false"),
  DATABASE_URL: z.url(),
  // The worker's own login, because only that role can find work across workspaces.
  WORKER_DATABASE_URL: z.url().optional(),
  VALKEY_URL: z.url(),
  // The server's public URL, such as https://chat.example.com.
  PUBLIC_URL: z.url(),
  AUTH_SECRET: z.string().min(32),
  // The scheme is checked, because mail.example.com:587 is a valid URL too and sends nothing.
  SMTP_URL: z
    .url({ protocol: /^smtps?$/, error: "Use smtp://user:password@host:587 or smtps://" })
    .optional(),
  MAIL_FROM: z.string().min(3).optional(),
  // Web push stays off until all three are set. `chat push-keys` makes the keys.
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  // A real contact that push services can use, as mailto: or https:.
  VAPID_SUBJECT: z
    .string()
    .regex(/^(mailto:|https:)/)
    .optional(),
  // Native push stays off for each provider until all of that provider's settings are set.
  APNS_TEAM_ID: z.string().min(1).optional(),
  APNS_KEY_ID: z.string().min(1).optional(),
  APNS_PRIVATE_KEY: z.string().min(1).optional(),
  APNS_BUNDLE_ID: z.string().min(1).optional(),
  APNS_ENVIRONMENT: z.enum(["production", "sandbox"]).default("production"),
  FCM_PROJECT_ID: z.string().min(1).optional(),
  FCM_CLIENT_EMAIL: z.email().optional(),
  FCM_PRIVATE_KEY: z.string().min(1).optional(),
  // How many proxies you run in front of this server, such as 1 for Cloudflare alone. The default of 0
  // reads the address from the connection. Too high lets a client choose its own address, and too
  // low makes all visitors share one, so limits would apply to all of them at once.
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  // Multiplies every rate limit. Keep the default. A load test from one machine needs a large one.
  RATE_LIMIT_SCALE: z.coerce.number().positive().default(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  WIDGET_DIR: z.string().optional(),
  OPERATOR_DIR: z.string().optional(),
  // Where images go: this directory, or S3-compatible storage when S3_BUCKET is set.
  STORAGE_DIR: z.string().default("/data/images"),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  // Optional. A separate origin for uploads, such as https://files.example.com, that reaches this same
  // server. Upload URLs then use it, and the file route answers only there.
  UPLOADS_ORIGIN: z.url().optional(),
  // Optional. A domain whose every subdomain reaches this server, such as help.example.com. Each help
  // center then has its own name on it, such as acme.help.example.com. Without it, a help center is at
  // PUBLIC_URL/help/<name>, or on a domain of its own.
  HELP_DOMAIN: z
    .hostname()
    .transform((domain) => domain.toLowerCase())
    .optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),
  // DB-IP's IP to Country Lite database, which the image downloads when it is built, for the live
  // view's countries. Without it, every country is unknown.
  GEOIP_COUNTRY_FILE: z.string().optional(),
  // Off by default: webhooks go only to https addresses on the public internet. Set it to true on a
  // self-hosted install that sends webhooks to its own network, over http or to a private address.
  WEBHOOK_ALLOW_PRIVATE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // Visitors reply to their emails when the domain of the reply addresses is set, such as
  // reply.example.com, with at least one way for that mail to reach this server: the secret that
  // signs each post of the raw forwarder, or the three Shipmail settings below.
  INBOUND_EMAIL_DOMAIN: z.hostname().optional(),
  INBOUND_EMAIL_SECRET: z.string().min(32).optional(),
  // Shipmail's webhook for the mailbox that gets the replies: the API key that downloads and
  // deletes each email, the webhook's signing secret, and the mailbox. All three or none.
  SHIPMAIL_API_KEY: z.string().min(1).optional(),
  SHIPMAIL_WEBHOOK_SECRET: z.string().min(1).optional(),
  SHIPMAIL_MAILBOX_ID: z.string().min(1).optional(),
  // Lets a team send its emails to visitors from its own domain, through a Shipmail organization
  // that Dinghy adds the domains to: its API key, and the signing secret of its webhook for bounces
  // and spam reports. Both or none.
  SHIPMAIL_SENDER_API_KEY: z.string().min(1).optional(),
  SHIPMAIL_SENDER_WEBHOOK_SECRET: z.string().min(1).optional(),
  // Tests point this at a local fake.
  SHIPMAIL_API_BASE: z
    .url()
    .default("https://shipmail.to/api/v1")
    .transform((url) => url.replace(/\/+$/, "")),
  // The metrics route stays off unless this is set, because it should not be public.
  METRICS_TOKEN: z.string().min(16).optional(),
  // The cloud plan's billing, read by ee/server. It stays off unless all three are set, so a
  // self-hosted install leaves them unset.
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PRICE_ID: z.string().min(1).optional(),
  STRIPE_PLUS_PRICE_ID: z.string().min(1).optional(),
  STRIPE_BUSINESS_PRICE_ID: z.string().min(1).optional(),
  STRIPE_PLAN_PORTAL_ID: z.string().min(1).optional(),
  // Tests point this at a local fake.
  STRIPE_API_BASE: z.url().default("https://api.stripe.com"),
  // Cloud dashboard access belongs to one account, independent of workspace roles.
  CLOUD_ADMIN_OPERATOR_ID: z.uuid().optional(),
  CLOUD_ADMIN_DIGEST: z.literal("weekly").optional(),
  // Cloud only, and a self-hosted install leaves it unset. With `early` and no Stripe keys, anyone
  // can sign up and use their workspace, and the widget stays off until the cloud opens. With Stripe
  // keys set, signup asks for payment first, whatever this says.
  CLOUD_SIGNUP: z.enum(["early"]).optional(),
  // Cloud only. Each new cloud workspace starts with a chat with Dinghy's founder: this operator,
  // in this workspace, whose inbox gets the replies. With either unset, there is none. The server refuses to start
  // when the operator is not an active member of the workspace.
  CLOUD_WELCOME_WORKSPACE_ID: z.uuid().optional(),
  CLOUD_WELCOME_OPERATOR_EMAIL: z
    .email()
    .transform((email) => email.toLowerCase())
    .optional(),
  // Cloud only. The ID of the one API key of the welcome workspace that may read which workspaces a
  // customer has, and their plans. Off unless set.
  CLOUD_SUPPORT_API_KEY_ID: z.uuid().optional(),
  // Cloud only. Admin notices about signups and billing go to this Telegram bot's group. Off unless
  // both are set. Each topic is a thread ID in the group, and unset posts to its General topic.
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  TELEGRAM_TOPIC_SIGNUPS: z.coerce.number().int().positive().optional(),
  TELEGRAM_TOPIC_BILLING: z.coerce.number().int().positive().optional(),
  // Optional. Operators can connect their own Telegram chat for alerts through this bot, which you
  // create with @BotFather. Telegram must reach PUBLIC_URL over https. Off unless set.
  TELEGRAM_ALERT_BOT_TOKEN: z.string().min(1).optional(),
  // Cloud only. The cloud's own app reports page views and signup steps to Dinghy's PostHog project,
  // with this public project key. Without the cloud's settings, the app ignores it.
  CLOUD_POSTHOG_KEY: z
    .string()
    .regex(/^phc_\w+$/)
    .optional(),
  CLOUD_POSTHOG_HOST: z
    .url()
    .default("https://eu.i.posthog.com")
    .transform((url) => url.replace(/\/+$/, "")),
  // Optional, for an app store's review of the Dinghy app. This one account signs in to the app
  // with this fixed six-digit code instead of an emailed one, and no email goes to it. Both or none.
  APP_REVIEW_EMAIL: z
    .email()
    .transform((email) => email.toLowerCase())
    .optional(),
  APP_REVIEW_CODE: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  // Optional. Errors go to this Sentry project, which the owner of the install chooses. Unset, the
  // Sentry SDK is never loaded.
  SENTRY_DSN: z.url().optional(),
  SENTRY_ENVIRONMENT: z.string().min(1).default("production"),
});

export type Config = z.infer<typeof schema>;

/** The settings that can come from a file in DINGHY_SECRETS_DIR, named in lower case. */
const FROM_FILES = [
  "DATABASE_URL",
  "WORKER_DATABASE_URL",
  "VALKEY_URL",
  "AUTH_SECRET",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
  "APNS_PRIVATE_KEY",
  "FCM_PRIVATE_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ALERT_BOT_TOKEN",
  "INBOUND_EMAIL_SECRET",
  "SHIPMAIL_API_KEY",
  "SHIPMAIL_WEBHOOK_SECRET",
  "SHIPMAIL_SENDER_API_KEY",
  "SHIPMAIL_SENDER_WEBHOOK_SECRET",
  "APP_REVIEW_CODE",
] as const;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // Compose passes an unset optional setting as an empty string, which means not set.
  const merged: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== ""),
  );
  const directory = merged.DINGHY_SECRETS_DIR;
  if (directory !== undefined) {
    for (const name of FROM_FILES) {
      if (merged[name] !== undefined) continue;
      try {
        merged[name] = readFileSync(join(directory, name.toLowerCase()), "utf8").trim();
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ENOENT") throw error;
      }
    }
  }
  merged.PUBLIC_URL ??=
    merged.CHAT_DOMAIN === undefined
      ? `http://localhost:${merged.DINGHY_PORT ?? 3000}`
      : `https://${merged.CHAT_DOMAIN}`;
  // Older installations use this name.
  merged.UPLOADS_ORIGIN ??= merged.IMAGES_ORIGIN;
  const parsed = schema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(`Check these settings:\n${z.prettifyError(parsed.error)}`);
  }
  const config = parsed.data;
  // The uploads origin answers nothing but files, so on the app's own origin it would hide the app.
  if (
    config.UPLOADS_ORIGIN !== undefined &&
    new URL(config.UPLOADS_ORIGIN).host === new URL(config.PUBLIC_URL).host
  ) {
    throw new Error("Set UPLOADS_ORIGIN to another host than PUBLIC_URL, or leave it unset.");
  }
  return config;
}

export function telemetryLocked(config: Config): boolean {
  return config.DO_NOT_TRACK || !config.DINGHY_TELEMETRY;
}

export function pushKeysFromConfig(config: Config): PushKeys | undefined {
  const {
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: subject,
  } = config;
  if (publicKey === undefined && privateKey === undefined && subject === undefined)
    return undefined;
  if (publicKey === undefined || privateKey === undefined || subject === undefined) {
    throw new Error("Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT together.");
  }
  return { publicKey, privateKey, subject };
}

/** The mail server and the sender, or undefined when this server sends no email. */
export function smtpFromConfig(config: Config): { url: string; from: string } | undefined {
  const { SMTP_URL: url, MAIL_FROM: from } = config;
  if (url === undefined) return undefined;
  if (from === undefined) throw new Error("Set MAIL_FROM, the sender's address, with SMTP_URL.");
  // The mailer would refuse to send every email from it.
  if (!addressparser(from, { flatten: true })[0]?.address) {
    throw new Error(
      `MAIL_FROM is not an address: ${from}. Use hello@example.com or Acme <hello@example.com>, with "quotes" around a name that holds an @.`,
    );
  }
  return { url, from };
}

export function nativePushFromConfig(config: Config): NativePushConfig {
  const {
    APNS_TEAM_ID: teamId,
    APNS_KEY_ID: keyId,
    APNS_PRIVATE_KEY: apnsKey,
    APNS_BUNDLE_ID: bundleId,
    APNS_ENVIRONMENT: environment,
    FCM_PROJECT_ID: projectId,
    FCM_CLIENT_EMAIL: clientEmail,
    FCM_PRIVATE_KEY: fcmKey,
  } = config;
  const push: NativePushConfig = {};
  if (teamId && keyId && apnsKey && bundleId) {
    push.apns = { teamId, keyId, privateKey: apnsKey, bundleId, environment };
  } else if (teamId || keyId || apnsKey || bundleId) {
    throw new Error("Set APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY and APNS_BUNDLE_ID together.");
  }
  if (projectId && clientEmail && fcmKey) {
    push.fcm = { projectId, clientEmail, privateKey: fcmKey };
  } else if (projectId || clientEmail || fcmKey) {
    throw new Error("Set FCM_PROJECT_ID, FCM_CLIENT_EMAIL and FCM_PRIVATE_KEY together.");
  }
  return push;
}

export function appReviewFromConfig(config: Config): AppReview | undefined {
  const { APP_REVIEW_EMAIL: email, APP_REVIEW_CODE: code } = config;
  if (email === undefined && code === undefined) return undefined;
  if (email === undefined || code === undefined) {
    throw new Error("Set APP_REVIEW_EMAIL and APP_REVIEW_CODE together.");
  }
  return { email, code };
}

export function inboundEmailFromConfig(config: Config): InboundEmail | undefined {
  const { INBOUND_EMAIL_DOMAIN: domain, INBOUND_EMAIL_SECRET: secret } = config;
  const shipmail = shipmailFromConfig(config);
  if (domain === undefined && secret === undefined && shipmail === undefined) return undefined;
  if (domain === undefined || (secret === undefined && shipmail === undefined)) {
    throw new Error(
      "Set INBOUND_EMAIL_DOMAIN with INBOUND_EMAIL_SECRET, with the three SHIPMAIL_ settings, or with both.",
    );
  }
  return {
    domain: domain.toLowerCase(),
    secret,
    shipmail,
    ownAddress: ownAddress(config),
  };
}

/** The address in MAIL_FROM, which can have a name with the address in angle brackets. */
const ownAddress = ({ MAIL_FROM: from }: Config) =>
  from?.match(/[^\s<>]+@[^\s<>]+/)?.[0].toLowerCase();

/** Shipmail for the teams' own sender addresses, or undefined when teams cannot have one. */
export function sendingFromConfig(config: Config): ShipmailSending | undefined {
  const { SHIPMAIL_SENDER_API_KEY: apiKey, SHIPMAIL_SENDER_WEBHOOK_SECRET: webhookSecret } = config;
  if (apiKey === undefined && webhookSecret === undefined) return undefined;
  if (apiKey === undefined || webhookSecret === undefined) {
    throw new Error("Set SHIPMAIL_SENDER_API_KEY and SHIPMAIL_SENDER_WEBHOOK_SECRET together.");
  }
  const replyTo = ownAddress(config);
  if (replyTo === undefined || config.SMTP_URL === undefined || !config.INBOUND_EMAIL_DOMAIN) {
    throw new Error("Set SMTP_URL, MAIL_FROM and INBOUND_EMAIL_DOMAIN with SHIPMAIL_SENDER_.");
  }
  return { apiBase: config.SHIPMAIL_API_BASE, apiKey, webhookSecret, replyTo };
}

function shipmailFromConfig(config: Config): ShipmailInbound | undefined {
  const {
    SHIPMAIL_API_KEY: apiKey,
    SHIPMAIL_WEBHOOK_SECRET: webhookSecret,
    SHIPMAIL_MAILBOX_ID: mailboxId,
  } = config;
  if (apiKey === undefined && webhookSecret === undefined && mailboxId === undefined) {
    return undefined;
  }
  if (apiKey === undefined || webhookSecret === undefined || mailboxId === undefined) {
    throw new Error(
      "Set SHIPMAIL_API_KEY, SHIPMAIL_WEBHOOK_SECRET and SHIPMAIL_MAILBOX_ID together.",
    );
  }
  return { apiBase: config.SHIPMAIL_API_BASE, apiKey, webhookSecret, mailboxId };
}
