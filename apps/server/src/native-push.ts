import { type ClientHttp2Session, connect, constants, type IncomingHttpHeaders } from "node:http2";
import { importPKCS8, SignJWT } from "jose";
import type { NativePushProvider } from "./db/schema.ts";
import { type PushPayload, type PushResult, sendSignal } from "./push.ts";
import { MINUTE_MS } from "./time.ts";

interface ApnsConfig {
  teamId: string;
  keyId: string;
  privateKey: string;
  bundleId: string;
  environment: "production" | "sandbox";
}

interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface NativePushConfig {
  apns?: ApnsConfig;
  fcm?: FcmConfig;
}

interface NativePushTarget {
  provider: NativePushProvider;
  token: string;
}

/** A push for the mobile apps, which also know whose it is and what the operator can do with it. */
export interface NativePushPayload extends Omit<PushPayload, "details"> {
  /** The app takes a reply typed in the alert only while this operator is signed in. */
  operatorId: string;
  /** The Reply button answers the visitor, so only an alert with the visitor's words has it. */
  canReply: boolean;
  /** How many conversations wait for the operator's reply, for the count on an iPhone's app icon. */
  badge?: number;
}

export interface NativePush {
  providers: readonly NativePushProvider[];
  send(
    target: NativePushTarget,
    payload: NativePushPayload,
    signal?: AbortSignal,
  ): Promise<PushResult>;
}

const TTL_SECONDS = 86_400;
const APNS_TOKEN_MS = 50 * MINUTE_MS;
// Long enough for a chat's next message. A network can silently drop a connection idle for longer.
const APNS_IDLE_MS = MINUTE_MS;
/** The app registers this category, which puts a Reply button on an alert. */
const REPLY_CATEGORY = "conversation";
/** The app creates this channel, which holds the operator's sound and pop-up choices. */
const ANDROID_CHANNEL = "conversations";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_TOKEN_URL = "https://oauth2.googleapis.com/token";

const privateKey = (value: string) => value.replaceAll("\\n", "\n");

const routeData = (payload: NativePushPayload) => ({
  tag: payload.tag,
  url: payload.url,
  operatorId: payload.operatorId,
  workspaceId: payload.workspaceId,
  conversationId: payload.conversationId,
});

export function apnsBody(payload: NativePushPayload): string {
  return JSON.stringify({
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: "default",
      // iOS stacks the alerts of one conversation.
      "thread-id": payload.conversationId ?? payload.tag,
      ...(payload.canReply ? { category: REPLY_CATEGORY } : {}),
      badge: payload.badge,
    },
    // Expo maps this APNs field to notification.request.content.data on iOS.
    body: routeData(payload),
  });
}

export function fcmBody(token: string, payload: NativePushPayload): string {
  // With a notification block, Android draws the alert itself while the app is in the background or
  // closed, and leaves out Reply. With data alone, Expo draws it from these fields, with the button.
  const alert = payload.canReply
    ? {
        data: {
          ...routeData(payload),
          title: payload.title,
          message: payload.body,
          categoryId: REPLY_CATEGORY,
          channelId: ANDROID_CHANNEL,
        },
        android: { priority: "high" },
      }
    : {
        notification: { title: payload.title, body: payload.body },
        data: routeData(payload),
        android: {
          priority: "high",
          notification: { tag: payload.tag, channel_id: ANDROID_CHANNEL },
        },
      };
  return JSON.stringify({ message: { token, ...alert } });
}

type OpenApns = (origin: string) => ClientHttp2Session;

function createApnsSender(config: ApnsConfig, open: OpenApns) {
  const origin =
    config.environment === "sandbox"
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com";
  let authorization: { value: string; madeAt: number } | undefined;
  let authorizationWork: Promise<string> | undefined;

  const makeToken = async () => {
    const madeAt = Date.now();
    const key = await importPKCS8(privateKey(config.privateKey), "ES256");
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: config.keyId })
      .setIssuer(config.teamId)
      .setIssuedAt(Math.floor(madeAt / 1000))
      .sign(key);
    authorization = { value, madeAt };
    return value;
  };
  const token = () => {
    if (authorization !== undefined && Date.now() - authorization.madeAt < APNS_TOKEN_MS) {
      return authorization.value;
    }
    authorizationWork ??= makeToken().finally(() => {
      authorizationWork = undefined;
    });
    return authorizationWork;
  };

  // Apple asks for one connection that stays open, and a new one costs each alert two round trips.
  let shared: ClientHttp2Session | undefined;
  const connection = () => {
    if (shared !== undefined && !shared.closed && !shared.destroyed) return shared;
    const session = open(origin);
    const forget = () => {
      if (shared === session) shared = undefined;
    };
    session.on("goaway", forget);
    session.on("close", forget);
    // Each request on it also fails, and answers for itself.
    session.on("error", forget);
    session.setTimeout(APNS_IDLE_MS, () => session.close());
    // A stopping worker does not wait for it.
    session.unref();
    shared = session;
    return session;
  };

  return async (
    target: NativePushTarget,
    payload: NativePushPayload,
    stopping?: AbortSignal,
  ): Promise<PushResult> => {
    const signal = sendSignal(stopping);
    try {
      const bearer = await token();
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const session = connection();
        let settled = false;
        const finish = (result: { status: number; body: string } | Error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", abort);
          if (result instanceof Error) reject(result);
          else resolve(result);
        };
        const abort = () => {
          request.close(constants.NGHTTP2_CANCEL);
          // No answer in time can mean a dead connection, so the retry opens a new one.
          session.close();
          finish(signal.reason instanceof Error ? signal.reason : new Error("push aborted"));
        };
        const request = session.request({
          ":method": "POST",
          ":path": `/3/device/${encodeURIComponent(target.token)}`,
          authorization: `bearer ${bearer}`,
          "apns-topic": config.bundleId,
          "apns-push-type": "alert",
          "apns-priority": "10",
          "apns-expiration": String(Math.floor(Date.now() / 1000) + TTL_SECONDS),
          "apns-collapse-id": payload.tag.slice(0, 64),
          "content-type": "application/json",
        });
        let status = 0;
        let body = "";
        request.setEncoding("utf8");
        request.on("response", (headers: IncomingHttpHeaders) => {
          status = Number(headers[":status"] ?? 0);
        });
        request.on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => finish({ status, body }));
        request.on("error", (error) => finish(error));
        request.on("close", () => finish(new Error("APNs closed the request")));
        if (signal.aborted) abort();
        else {
          signal.addEventListener("abort", abort, { once: true });
          request.end(apnsBody(payload));
        }
      });
      if (response.status === 200) return "sent";
      if (
        response.status === 410 ||
        (response.status === 400 &&
          /BadDeviceToken|DeviceTokenNotForTopic|Unregistered/.test(response.body))
      ) {
        return "gone";
      }
      return "failed";
    } catch (error) {
      if (stopping?.aborted) throw error;
      return "failed";
    }
  };
}

function createFcmSender(config: FcmConfig, request: typeof fetch) {
  let authorization: { value: string; expiresAt: number } | undefined;
  let authorizationWork: Promise<string> | undefined;

  const makeToken = async (signal: AbortSignal) => {
    const now = Math.floor(Date.now() / 1000);
    const key = await importPKCS8(privateKey(config.privateKey), "RS256");
    const assertion = await new SignJWT({ scope: FCM_SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(config.clientEmail)
      .setAudience(FCM_TOKEN_URL)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const response = await request(FCM_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal,
    });
    const body: unknown = await response.json();
    if (
      !response.ok ||
      typeof body !== "object" ||
      body === null ||
      !("access_token" in body) ||
      typeof body.access_token !== "string"
    ) {
      throw new Error(`FCM authorization failed with ${response.status}`);
    }
    const expiresIn =
      "expires_in" in body && typeof body.expires_in === "number" ? body.expires_in : 3600;
    authorization = {
      value: body.access_token,
      expiresAt: Date.now() + Math.max(0, expiresIn) * 1000,
    };
    return authorization.value;
  };
  const token = (signal: AbortSignal) => {
    if (authorization !== undefined && authorization.expiresAt - Date.now() > 60_000) {
      return authorization.value;
    }
    authorizationWork ??= makeToken(signal).finally(() => {
      authorizationWork = undefined;
    });
    return authorizationWork;
  };

  return async (
    target: NativePushTarget,
    payload: NativePushPayload,
    stopping?: AbortSignal,
  ): Promise<PushResult> => {
    const signal = sendSignal(stopping);
    try {
      const bearer = await token(signal);
      const response = await request(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: fcmBody(target.token, payload),
          signal,
        },
      );
      const body = await response.text();
      if (response.ok) return "sent";
      if (response.status === 404 || response.status === 410 || body.includes("UNREGISTERED")) {
        return "gone";
      }
      return "failed";
    } catch (error) {
      if (stopping?.aborted) throw error;
      return "failed";
    }
  };
}

export function createNativePush(
  config: NativePushConfig,
  request: typeof fetch = fetch,
  openApns: OpenApns = connect,
): NativePush | undefined {
  const apns = config.apns === undefined ? undefined : createApnsSender(config.apns, openApns);
  const fcm = config.fcm === undefined ? undefined : createFcmSender(config.fcm, request);
  const providers: NativePushProvider[] = [
    ...(apns === undefined ? [] : (["apns"] as const)),
    ...(fcm === undefined ? [] : (["fcm"] as const)),
  ];
  if (providers.length === 0) return undefined;
  return {
    providers,
    send(target, payload, signal) {
      const sender = target.provider === "apns" ? apns : fcm;
      return sender === undefined ? Promise.resolve("failed") : sender(target, payload, signal);
    },
  };
}
