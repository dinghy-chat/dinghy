import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { PushPayload, PushResult } from "./push.ts";

/** One bot per install, from @BotFather, whose operators connect their own chats for alerts. */
export interface TelegramBot {
  /** The link that opens the bot with `code`. The first call per process points the webhook here. */
  pairingLink(code: string): Promise<string>;
  send(chatId: string, payload: PushPayload, signal?: AbortSignal): Promise<PushResult>;
  /** Whether a webhook request carries the secret this server gave Telegram. */
  isWebhookSecret(header: string | undefined): boolean;
}

interface BotOptions {
  token: string;
  publicUrl: string;
  /** Tests answer in Telegram's place. */
  request?: typeof fetch;
}

export const TELEGRAM_WEBHOOK_PATH = "/v1/telegram/webhook";
const API_BASE = "https://api.telegram.org";
const SEND_TIMEOUT_MS = 15_000;
// The webhook's secret comes from the token, so the bot needs no second setting.
const WEBHOOK_SECRET_LABEL = "dinghy-telegram-webhook";

const text = { open: "Open conversation" };

const BotAnswer = z.object({ ok: z.boolean(), result: z.unknown() });
const Me = z.object({ username: z.string().min(1) });

const webhookSecret = (token: string) =>
  createHmac("sha256", token).update(WEBHOOK_SECRET_LABEL).digest("hex");

/** The message an alert becomes: plain text, because a visitor's words must never become markup. */
const alertMessage = (chatId: string, payload: PushPayload, publicUrl: string) => ({
  chat_id: chatId,
  text: `${payload.title}\n${payload.body}`,
  link_preview_options: { is_disabled: true },
  reply_markup: {
    inline_keyboard: [[{ text: text.open, url: new URL(payload.url, publicUrl).href }]],
  },
});

export function createTelegramBot({ token, publicUrl, request = fetch }: BotOptions): TelegramBot {
  const secret = webhookSecret(token);
  const post = (method: string, body: unknown, signal: AbortSignal) =>
    request(`${API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
  const call = async (method: string, body: unknown) => {
    const response = await post(method, body, AbortSignal.timeout(SEND_TIMEOUT_MS));
    const answer = BotAnswer.safeParse(await response.json().catch(() => null));
    if (!response.ok || !answer.success || !answer.data.ok) {
      throw new Error(`Telegram answered ${response.status} to ${method}`);
    }
    return answer.data.result;
  };
  const prepare = async () => {
    await call("setWebhook", {
      url: new URL(TELEGRAM_WEBHOOK_PATH, publicUrl).href,
      secret_token: secret,
      allowed_updates: ["message"],
    });
    return Me.parse(await call("getMe", {})).username;
  };
  let username: Promise<string> | undefined;

  return {
    async pairingLink(code) {
      username ??= prepare().catch((error: unknown) => {
        username = undefined;
        throw error;
      });
      return `https://t.me/${await username}?start=${code}`;
    },
    async send(chatId, payload, signal) {
      const timeout = AbortSignal.timeout(SEND_TIMEOUT_MS);
      try {
        const response = await post(
          "sendMessage",
          alertMessage(chatId, payload, publicUrl),
          signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        );
        const answer = await response.text();
        if (response.ok) return "sent";
        // 403: the operator blocked the bot or deleted the chat.
        const isGone =
          response.status === 403 || (response.status === 400 && /chat not found/i.test(answer));
        return isGone ? "gone" : "failed";
      } catch (error) {
        // A stopping worker gives its claim back, so this must not count as an attempt.
        if (signal?.aborted) throw error;
        return "failed";
      }
    },
    isWebhookSecret(header) {
      const given = Buffer.from(header ?? "");
      const expected = Buffer.from(secret);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}
