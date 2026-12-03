import { randomBytes } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, gt } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { sendToOperator, testPayload } from "./alerts.ts";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { telegramChat } from "./db/schema.ts";
import { type Database, lockLiveOperator } from "./db/tenant.ts";
import {
  errorAnswer,
  failure,
  jsonAnswer,
  OPERATOR_ERRORS,
  OPERATOR_POST_ERRORS,
  okContent,
  safeErrorFields,
  UNAUTHORIZED,
} from "./errors.ts";
import { sha256Hex } from "./identity.ts";
import { type RateLimit, tooManyRequests } from "./rate-limit.ts";
import { TELEGRAM_WEBHOOK_PATH, type TelegramBot } from "./telegram-bot.ts";
import { MINUTE_MS } from "./time.ts";

const PAIRING_MS = 10 * MINUTE_MS;
// 32 characters of base64url, well inside Telegram's 64 for a start parameter.
const PAIRING_CODE_BYTES = 24;
const PAIRINGS_PER_MINUTE = 5;
// The device test's limit, in operator.ts, which this shares.
const TESTS_PER_MINUTE = 5;
const UPDATE_MAX_BYTES = 64 * 1024;
const START_COMMAND = /^\/start ([A-Za-z0-9_-]{1,64})$/;

const text = {
  connected:
    "Dinghy alerts now come to this chat. To stop them, disconnect Telegram in Dinghy, under Settings, Notifications.",
  tryAgain: "This link expired or was already used. Connect Telegram again from Dinghy.",
  alreadyConnected:
    "This chat already gets Dinghy alerts. To connect it to another account, use a new link from Dinghy.",
};

const NO_TELEGRAM = failure("telegram_unavailable", "This server has no Telegram bot.");
const TELEGRAM_FAILED = failure("telegram_failed", "Telegram did not answer. Try again.");

const Status = z
  .object({ chat: z.object({ name: z.string() }).nullable() })
  .openapi("TelegramStatus");

const getStatus = createRoute({
  method: "get",
  path: "/v1/operator/telegram",
  security: SESSION,
  summary: "Get the Telegram chat that gets this operator's alerts",
  responses: {
    200: jsonAnswer("The connected chat, or null with none", Status),
    ...OPERATOR_ERRORS,
  },
});

const startPairing = createRoute({
  method: "post",
  path: "/v1/operator/telegram",
  security: SESSION,
  summary:
    "Start connecting a Telegram chat. The link opens the bot with a code that works once, for 10 minutes",
  responses: {
    200: jsonAnswer(
      "The link to open in Telegram",
      z.object({ url: z.url(), expiresAt: z.string() }),
    ),
    ...OPERATOR_POST_ERRORS,
    409: errorAnswer("telegram_unavailable: this server has no Telegram bot"),
    429: errorAnswer("too_many_requests: over 5 a minute. Retry after `retry-after`"),
    502: errorAnswer("telegram_failed: Telegram did not answer"),
  },
});

const disconnect = createRoute({
  method: "delete",
  path: "/v1/operator/telegram",
  security: SESSION,
  summary: "Stop alerts to this operator's Telegram chat",
  responses: { 200: { description: "Done", content: okContent }, ...OPERATOR_POST_ERRORS },
});

const cancelPairing = createRoute({
  method: "delete",
  path: "/v1/operator/telegram/pairing",
  security: SESSION,
  summary: "Revoke the unused connect link. A connected chat stays connected",
  responses: { 200: { description: "Done", content: okContent }, ...OPERATOR_POST_ERRORS },
});

const testTelegram = createRoute({
  method: "post",
  path: "/v1/operator/telegram/test",
  security: SESSION,
  summary: "Send a test alert to this operator's Telegram chat only",
  responses: {
    200: jsonAnswer(
      "How many chats got it. A chat that blocked the bot is disconnected and counts in neither",
      z.object({ sent: z.number().int(), failed: z.number().int() }),
    ),
    ...OPERATOR_POST_ERRORS,
    409: errorAnswer("telegram_unavailable: this server has no Telegram bot"),
    429: errorAnswer(
      "too_many_requests: over 5 tests a minute, with the device test. Retry after `retry-after`",
    ),
  },
});

// Only what pairing reads. Telegram adds fields to updates, and they pass.
const Update = z.object({
  message: z
    .object({
      chat: z.object({
        id: z.number().int(),
        type: z.string(),
        first_name: z.string().optional(),
        last_name: z.string().optional(),
        username: z.string().optional(),
      }),
      text: z.string().optional(),
    })
    .optional(),
});
type Chat = NonNullable<z.infer<typeof Update>["message"]>["chat"];

const chatName = (chat: Chat) =>
  [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || String(chat.id);

/** Binds the chat to the operator whose unexpired code this is, and uses the code up. */
async function pairChat(db: Database, code: string, chat: Chat): Promise<boolean> {
  const paired = await db
    .update(telegramChat)
    .set({
      chatId: String(chat.id),
      chatName: chatName(chat),
      pairingCodeHash: null,
      pairingExpiresAt: null,
    })
    .where(
      and(
        eq(telegramChat.pairingCodeHash, sha256Hex(code)),
        gt(telegramChat.pairingExpiresAt, new Date()),
      ),
    )
    .returning({ operatorId: telegramChat.operatorId });
  return paired.length > 0;
}

/** Whether `chat` already gets some operator's alerts, as after a second tap on a used link. */
async function isConnected(db: Database, chat: Chat): Promise<boolean> {
  const [row] = await db
    .select({ operatorId: telegramChat.operatorId })
    .from(telegramChat)
    .where(eq(telegramChat.chatId, String(chat.id)))
    .limit(1);
  return row !== undefined;
}

const replyText = async (db: Database, code: string, chat: Chat) => {
  if (await pairChat(db, code, chat)) return text.connected;
  return (await isConnected(db, chat)) ? text.alreadyConnected : text.tryAgain;
};

interface TelegramRouteOptions {
  db: Database;
  logger: Logger;
  rateLimit: RateLimit;
  bot?: TelegramBot | undefined;
}

export function registerTelegramRoutes(
  app: App,
  { db, logger, rateLimit, bot }: TelegramRouteOptions,
): void {
  app.use("/v1/operator/telegram", async (c, next) => {
    if (c.req.method !== "POST") return next();
    const wait = await rateLimit.hit("telegram", c.get("operatorId"), PAIRINGS_PER_MINUTE, 60);
    return wait === null ? next() : tooManyRequests(c, wait);
  });

  // One budget with the device test, because both send through the install's shared senders.
  app.use("/v1/operator/telegram/test", async (c, next) => {
    const wait = await rateLimit.hit("push-test", c.get("operatorId"), TESTS_PER_MINUTE, 60);
    return wait === null ? next() : tooManyRequests(c, wait);
  });

  app.openapi(getStatus, async (c) => {
    const [row] = await db
      .select({ chatId: telegramChat.chatId, chatName: telegramChat.chatName })
      .from(telegramChat)
      .where(eq(telegramChat.operatorId, c.get("operatorId")));
    const chat =
      row === undefined || row.chatId === null ? null : { name: row.chatName ?? row.chatId };
    return c.json({ chat }, 200);
  });

  app.openapi(startPairing, async (c) => {
    if (bot === undefined) return c.json(NO_TELEGRAM, 409);
    const code = randomBytes(PAIRING_CODE_BYTES).toString("base64url");
    let url: string;
    try {
      url = await bot.pairingLink(code);
    } catch (err) {
      logger.warn(safeErrorFields(err), "Telegram refused the bot's setup");
      return c.json(TELEGRAM_FAILED, 502);
    }
    const operatorId = c.get("operatorId");
    const pairing = {
      pairingCodeHash: sha256Hex(code),
      pairingExpiresAt: new Date(Date.now() + PAIRING_MS),
    };
    await db.transaction(async (tx) => {
      await lockLiveOperator(tx, operatorId);
      await tx
        .insert(telegramChat)
        .values({ operatorId, ...pairing })
        .onConflictDoUpdate({ target: telegramChat.operatorId, set: pairing });
    });
    return c.json({ url, expiresAt: pairing.pairingExpiresAt.toISOString() }, 200);
  });

  app.openapi(disconnect, async (c) => {
    await db.delete(telegramChat).where(eq(telegramChat.operatorId, c.get("operatorId")));
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(cancelPairing, async (c) => {
    await db
      .update(telegramChat)
      .set({ pairingCodeHash: null, pairingExpiresAt: null })
      .where(eq(telegramChat.operatorId, c.get("operatorId")));
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(testTelegram, async (c) => {
    if (bot === undefined) return c.json(NO_TELEGRAM, 409);
    const result = await sendToOperator(
      db,
      { telegram: bot },
      c.get("operatorId"),
      testPayload(crypto.randomUUID()),
    );
    return c.json(result, 200);
  });

  if (bot === undefined) return;
  // Telegram retries an update until it gets a 2xx, so every update with the secret gets one. A
  // reply goes back in the answer, as a Bot API call, which costs no request of our own.
  app.post(TELEGRAM_WEBHOOK_PATH, bodyLimit({ maxSize: UPDATE_MAX_BYTES }), async (c) => {
    if (!bot.isWebhookSecret(c.req.header("x-telegram-bot-api-secret-token"))) {
      return c.json(UNAUTHORIZED, 401);
    }
    const update = Update.safeParse(await c.req.json().catch(() => null));
    const message = update.success ? update.data.message : undefined;
    const code =
      message?.chat.type === "private" ? START_COMMAND.exec(message.text ?? "")?.[1] : undefined;
    if (message === undefined || code === undefined) return c.body(null, 200);
    return c.json(
      {
        method: "sendMessage",
        chat_id: message.chat.id,
        text: await replyText(db, code, message.chat),
      },
      200,
    );
  });
}
