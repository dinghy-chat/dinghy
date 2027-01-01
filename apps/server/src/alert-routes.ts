import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { REPLY_EMAIL_DELAYS_MINUTES } from "../../../packages/widget/src/shared.ts";
import { type Senders, sendToOperator, testPayload } from "./alerts.ts";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import {
  ALERT_SCOPES,
  emailStop,
  NATIVE_PUSH_PROVIDERS,
  nativePushDevice,
  pushSubscription,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, lockLiveOperator, withWorkspace } from "./db/tenant.ts";
import { retryEmail } from "./email-retry.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  jsonAnswer,
  jsonBody,
  MEMBER_ERRORS,
  MEMBER_WRITE_ERRORS,
  NOT_FOUND,
  OPERATOR_POST_ERRORS,
  OPERATOR_WRITE_ERRORS,
  okContent,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { conversationParams, workspaceParams } from "./member.ts";
import { isPushEndpoint, isPushKeys } from "./push.ts";
import { limitByIp, type RateLimit } from "./rate-limit.ts";
import { allowed } from "./team.ts";
import { queueTranscript } from "./transcripts.ts";
import { VISITOR_EMAILS_PER_DAY, verifyEmailStop } from "./visitor-email.ts";

const NO_PUSH = failure("push_unavailable", "This server has no push keys.");
const BAD_ENDPOINT = failure("bad_endpoint", "This browser's push service is not supported.");

// An operator with many old devices must not make each alert slower for the worker.
const MAX_DEVICES = 10;

const STOP_TEXT = {
  title: "Stop these emails",
  question: "Stop the reply emails sent to this address from this chat?",
  button: "Stop the emails",
  done: "You will not receive these emails again.",
  invalid: "This link does not work.",
};

const replyEmailDelayMinutes = z.literal(REPLY_EMAIL_DELAYS_MINUTES).openapi({
  type: "integer",
  enum: [...REPLY_EMAIL_DELAYS_MINUTES],
  description:
    "Minutes to wait after the latest reply before emailing the visitor. Zero turns off unread reply emails for this workspace.",
});

const scope = z.enum(ALERT_SCOPES).openapi({
  description:
    "The conversations whose messages alert you: all of them, only those assigned to you or to no one (mine), or none, so only a teammate's mention does (mentions).",
});
const pauseAway = z
  .boolean()
  .openapi({ description: "While you are away, only a teammate's mention alerts you." });

const productUpdates = z.boolean().openapi({
  description:
    "Extra tips by email for this workspace. Available to Cloud owners who have not unsubscribed from tips.",
});

const Settings = z
  .object({
    email: z.boolean(),
    productUpdates: productUpdates.optional(),
    scope,
    pauseAway,
    replyEmailDelayMinutes,
    pushKey: z.string().nullable(),
    nativePushProviders: z.array(z.enum(NATIVE_PUSH_PROVIDERS)),
    telegramAvailable: z.boolean(),
    emailAvailable: z.boolean(),
  })
  .openapi("AlertSettings");

const getSettings = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/alerts",
  security: SESSION,
  summary: "Get personal alerts and the workspace's visitor email delay",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The settings", Settings),
    ...MEMBER_ERRORS,
  },
});

const patchSettings = createRoute({
  method: "patch",
  path: "/v1/operator/workspaces/{workspaceId}/alerts",
  security: SESSION,
  summary:
    "Change your own alerts or set the workspace's visitor email delay (owners and admins only)",
  request: {
    params: workspaceParams,
    body: jsonBody(
      z.union([
        z.strictObject({ email: z.boolean() }),
        z.strictObject({ productUpdates }),
        z.strictObject({ scope }),
        z.strictObject({ pauseAway }),
        z.strictObject({ replyEmailDelayMinutes }),
      ]),
    ),
  },
  responses: {
    200: jsonAnswer("The settings", Settings),
    ...ROLE_WRITE_ERRORS,
  },
});

const Device = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(256) }),
});

const ok = {
  description: "Done",
  content: okContent,
};

const saveDevice = createRoute({
  method: "put",
  path: "/v1/operator/push-subscription",
  security: SESSION,
  summary: "Save this browser's push subscription",
  request: { body: jsonBody(Device) },
  responses: {
    200: ok,
    ...OPERATOR_WRITE_ERRORS,
    400: errorAnswer(
      "invalid_request: the request is not valid. bad_endpoint: this browser's push service is not supported",
    ),
  },
});

const deleteDevice = createRoute({
  method: "delete",
  path: "/v1/operator/push-subscription",
  security: SESSION,
  summary: "Delete this browser's push subscription",
  request: {
    body: jsonBody(z.object({ endpoint: z.string().max(2048) })),
  },
  responses: { 200: ok, ...OPERATOR_WRITE_ERRORS },
});

const NativeDevice = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("apns"), token: z.string().regex(/^[A-Fa-f0-9]{64}$/) }),
  z.object({ provider: z.literal("fcm"), token: z.string().min(20).max(4096) }),
]);

const saveNativeDevice = createRoute({
  method: "put",
  path: "/v1/operator/push-device",
  security: SESSION,
  summary: "Save this native app's push token",
  request: { body: jsonBody(NativeDevice) },
  responses: {
    200: ok,
    ...OPERATOR_WRITE_ERRORS,
    409: errorAnswer("push_unavailable: this server has no configured provider for this device"),
  },
});

const deleteNativeDevice = createRoute({
  method: "delete",
  path: "/v1/operator/push-device",
  security: SESSION,
  summary: "Delete this native app's push token",
  request: { body: jsonBody(NativeDevice) },
  responses: { 200: ok, ...OPERATOR_WRITE_ERRORS },
});

const NO_EMAIL_SERVER = failure("email_unavailable", "This server sends no email.");
const NO_VISITOR_EMAIL = failure("no_email", "This visitor gave no email.");

const sendTranscript = createRoute({
  method: "post",
  path: "/v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/transcript",
  security: SESSION,
  summary:
    "Email the visitor the whole conversation now, up to its newest 100 messages that fit in one email, through the worker. A second request before a new message sends nothing more",
  request: { params: conversationParams },
  responses: {
    200: { description: "Queued", content: okContent },
    ...MEMBER_WRITE_ERRORS,
    409: errorAnswer(
      "no_email: the visitor gave no email. email_unavailable: this server sends no email",
    ),
  },
});

const RETRY_REFUSALS = {
  no_email: NO_VISITOR_EMAIL,
  email_not_failed: failure(
    "email_not_failed",
    "There is no failed email to send again, or the visitor has read the reply in the chat.",
  ),
  email_stopped: failure("email_stopped", "This visitor turned off these emails."),
  email_limit: failure(
    "email_limit",
    `This visitor got ${VISITOR_EMAILS_PER_DAY} emails in the last 24 hours, the most Dinghy sends. Try again later.`,
  ),
  reply_emails_off: failure(
    "reply_emails_off",
    "Emails for unread replies are off in this workspace. Turn them on, or send the transcript.",
  ),
} as const;

const retryReplyEmail = createRoute({
  method: "post",
  path: "/v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/messages/{messageId}/email-retry",
  security: SESSION,
  summary:
    "Send the email that failed to carry this reply again, through the worker. A second request while one waits sends nothing more",
  request: { params: conversationParams.extend({ messageId: z.uuid() }) },
  responses: {
    200: { description: "Queued", content: okContent },
    ...MEMBER_WRITE_ERRORS,
    409: errorAnswer(
      "email_not_failed: no email for this reply failed, one went out since, or the visitor read it. no_email: the visitor gave no email. email_stopped: the visitor turned these emails off. email_limit: the visitor got their emails of the day. reply_emails_off: the workspace sends no reply emails. email_unavailable: this server sends no email",
    ),
  },
});

const testPush = createRoute({
  method: "post",
  path: "/v1/operator/push-test",
  security: SESSION,
  summary: "Send a real test notification to this operator's devices",
  responses: {
    200: jsonAnswer(
      "How many devices the push services accepted it for",
      z.object({ sent: z.number(), failed: z.number() }),
    ),
    ...OPERATOR_POST_ERRORS,
    409: errorAnswer("push_unavailable: this server has no push keys"),
    429: errorAnswer("too_many_requests: over 5 tests a minute. Retry after `retry-after`"),
  },
});

interface AlertRouteOptions {
  db: Database;
  senders: Senders;
  emailAvailable: boolean;
  billing: boolean;
}

export function registerAlertRoutes(
  app: App,
  { db, senders, emailAvailable, billing }: AlertRouteOptions,
): void {
  const { push, nativePush, telegram } = senders;
  const canChooseTips = and(
    eq(workspaceMember.role, "owner"),
    isNull(workspaceMember.removedAt),
    isNull(workspaceMember.onboardingStoppedAt),
  );
  const read = async (workspaceId: string, operatorId: string) => {
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({
          email: workspaceMember.alertEmail,
          tips: sql<
            boolean | null
          >`case when ${canChooseTips} then ${workspaceMember.productUpdates} end`,
          scope: workspaceMember.alertScope,
          pauseAway: workspaceMember.alertPauseAway,
          replyEmailDelayMinutes: workspace.replyEmailDelayMinutes,
        })
        .from(workspaceMember)
        .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
        .where(
          and(
            eq(workspaceMember.workspaceId, workspaceId),
            eq(workspaceMember.operatorId, operatorId),
          ),
        ),
    );
    if (row === undefined) return null;
    const { tips, ...settings } = row;
    return {
      ...settings,
      ...(billing && tips !== null && { productUpdates: tips }),
      pushKey: push?.publicKey ?? null,
      nativePushProviders: [...(nativePush?.providers ?? [])],
      telegramAvailable: telegram !== undefined,
      emailAvailable,
    };
  };

  app.openapi(getSettings, async (c) => {
    const settings = await read(c.get("memberWorkspaceId"), c.get("operatorId"));
    return settings === null ? c.json(NOT_FOUND, 404) : c.json(settings, 200);
  });

  app.openapi(patchSettings, async (c) => {
    const workspaceId = c.get("memberWorkspaceId");
    const operatorId = c.get("operatorId");
    const change = c.req.valid("json");
    if ("productUpdates" in change) {
      if (!billing) return c.json(FORBIDDEN, 403);
      const [updated] = await withWorkspace(db, workspaceId, (tx) =>
        tx
          .update(workspaceMember)
          .set(change)
          .where(
            and(
              eq(workspaceMember.workspaceId, workspaceId),
              eq(workspaceMember.operatorId, operatorId),
              canChooseTips,
            ),
          )
          .returning({ id: workspaceMember.operatorId }),
      );
      if (!updated) return c.json(FORBIDDEN, 403);
    } else if ("replyEmailDelayMinutes" in change) {
      if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
      await withWorkspace(db, workspaceId, (tx) =>
        tx.update(workspace).set(change).where(eq(workspace.id, workspaceId)),
      );
    } else {
      await withWorkspace(db, workspaceId, (tx) =>
        tx
          .update(workspaceMember)
          .set(
            "email" in change
              ? { alertEmail: change.email }
              : "scope" in change
                ? { alertScope: change.scope }
                : { alertPauseAway: change.pauseAway },
          )
          .where(
            and(
              eq(workspaceMember.workspaceId, workspaceId),
              eq(workspaceMember.operatorId, operatorId),
            ),
          ),
      );
    }
    const settings = await read(workspaceId, operatorId);
    return settings === null ? c.json(NOT_FOUND, 404) : c.json(settings, 200);
  });

  app.openapi(saveDevice, async (c) => {
    const { endpoint, keys } = c.req.valid("json");
    if (!isPushEndpoint(endpoint) || !isPushKeys(keys.p256dh, keys.auth)) {
      return c.json(BAD_ENDPOINT, 400);
    }
    const operatorId = c.get("operatorId");
    await db.transaction(async (tx) => {
      await lockLiveOperator(tx, operatorId);
      // A browser that another operator used last now belongs to this one.
      await tx
        .insert(pushSubscription)
        .values({ operatorId, endpoint, p256dh: keys.p256dh, auth: keys.auth })
        .onConflictDoUpdate({
          target: pushSubscription.endpoint,
          set: { operatorId, p256dh: keys.p256dh, auth: keys.auth },
        });
      const rows = await tx
        .select({ id: pushSubscription.id })
        .from(pushSubscription)
        .where(eq(pushSubscription.operatorId, operatorId))
        // A device just reassigned to this operator may have the oldest creation date.
        .orderBy(desc(eq(pushSubscription.endpoint, endpoint)), desc(pushSubscription.createdAt))
        .limit(MAX_DEVICES);
      const newest = rows.map((row) => row.id);
      await tx
        .delete(pushSubscription)
        .where(
          and(eq(pushSubscription.operatorId, operatorId), notInArray(pushSubscription.id, newest)),
        );
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(deleteDevice, async (c) => {
    const { endpoint } = c.req.valid("json");
    await db
      .delete(pushSubscription)
      .where(
        and(
          eq(pushSubscription.endpoint, endpoint),
          eq(pushSubscription.operatorId, c.get("operatorId")),
        ),
      );
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(saveNativeDevice, async (c) => {
    const device = c.req.valid("json");
    if (!nativePush?.providers.includes(device.provider)) return c.json(NO_PUSH, 409);
    const operatorId = c.get("operatorId");
    await db.transaction(async (tx) => {
      await lockLiveOperator(tx, operatorId);
      await tx
        .insert(nativePushDevice)
        .values({ operatorId, sessionId: c.get("sessionId"), ...device })
        .onConflictDoUpdate({
          target: [nativePushDevice.provider, nativePushDevice.token],
          set: { operatorId, sessionId: c.get("sessionId") },
        });
      const rows = await tx
        .select({ id: nativePushDevice.id })
        .from(nativePushDevice)
        .where(eq(nativePushDevice.operatorId, operatorId))
        // A device just reassigned to this operator may have the oldest creation date.
        .orderBy(
          desc(
            sql`(${nativePushDevice.provider}, ${nativePushDevice.token}) = (${device.provider}, ${device.token})`,
          ),
          desc(nativePushDevice.createdAt),
        )
        .limit(MAX_DEVICES);
      const newest = rows.map((row) => row.id);
      await tx
        .delete(nativePushDevice)
        .where(
          and(eq(nativePushDevice.operatorId, operatorId), notInArray(nativePushDevice.id, newest)),
        );
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(deleteNativeDevice, async (c) => {
    const { provider, token } = c.req.valid("json");
    await db
      .delete(nativePushDevice)
      .where(
        and(
          eq(nativePushDevice.provider, provider),
          eq(nativePushDevice.token, token),
          eq(nativePushDevice.operatorId, c.get("operatorId")),
        ),
      );
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(sendTranscript, async (c) => {
    if (!emailAvailable) return c.json(NO_EMAIL_SERVER, 409);
    const { conversationId } = c.req.valid("param");
    const result = await queueTranscript(db, c.get("memberWorkspaceId"), conversationId);
    if (result === "missing") return c.json(NOT_FOUND, 404);
    if (result === "no_email") return c.json(NO_VISITOR_EMAIL, 409);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(retryReplyEmail, async (c) => {
    if (!emailAvailable) return c.json(NO_EMAIL_SERVER, 409);
    const { conversationId, messageId } = c.req.valid("param");
    const result = await retryEmail(db, c.get("memberWorkspaceId"), conversationId, messageId);
    if (result === "missing") return c.json(NOT_FOUND, 404);
    if (result !== "queued") return c.json(RETRY_REFUSALS[result], 409);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(testPush, async (c) => {
    if (push === undefined && nativePush === undefined) return c.json(NO_PUSH, 409);
    const result = await sendToOperator(
      db,
      { push, nativePush },
      c.get("operatorId"),
      testPayload(crypto.randomUUID()),
    );
    return c.json(result, 200);
  });
}

/** The headers of a stop link's page: nothing loads, and the form posts only to itself. */
export const STOP_PAGE_SECURITY = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** A stop link's page. `body` is fixed text and a form, never anything a person typed. */
export const stopPage = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;box-sizing:border-box;background:#0b2239;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:440px;padding:28px;border-radius:14px;background:#fff;color:#0b2239}button{margin-top:16px;min-height:44px;padding:0 18px;border:0;border-radius:10px;background:#ffc917;color:#0b2239;font:600 16px system-ui,sans-serif;cursor:pointer}button:hover{background:#ffd84d}button:focus-visible{outline:2px solid #1f6bff;outline-offset:2px}</style><main>${body}</main></html>`;

/** The stop link. GET only asks, because mail scanners open links. POST stops the emails. */
export function registerEmailStop(
  app: App,
  db: Database,
  secret: string,
  rateLimit: RateLimit,
): void {
  app.use("/v1/email-stop/*", limitByIp(rateLimit, "email-stop", 20, 60));
  const page = (body: string) => stopPage(STOP_TEXT.title, body);
  const valid = (workspaceId: string, addressHash: string, signature: string) =>
    z.uuid().safeParse(workspaceId).success &&
    /^[0-9a-f]{64}$/.test(addressHash) &&
    verifyEmailStop(secret, workspaceId, addressHash, signature);

  app.get("/v1/email-stop/:workspaceId/:addressHash", (c) => {
    const { workspaceId, addressHash } = c.req.param();
    const signature = c.req.query("signature") ?? "";
    if (!valid(workspaceId, addressHash, signature)) {
      return c.html(page(`<p>${STOP_TEXT.invalid}</p>`), 404, STOP_PAGE_SECURITY);
    }
    return c.html(
      page(
        `<p>${STOP_TEXT.question}</p><form method="post" action="?signature=${signature}"><button>${STOP_TEXT.button}</button></form>`,
      ),
      200,
      STOP_PAGE_SECURITY,
    );
  });

  app.post("/v1/email-stop/:workspaceId/:addressHash", async (c) => {
    const { workspaceId, addressHash } = c.req.param();
    if (!valid(workspaceId, addressHash, c.req.query("signature") ?? "")) {
      return c.html(page(`<p>${STOP_TEXT.invalid}</p>`), 404, STOP_PAGE_SECURITY);
    }
    await withWorkspace(db, workspaceId, (tx) =>
      tx.insert(emailStop).values({ workspaceId, addressHash }).onConflictDoNothing(),
    );
    return c.html(page(`<p>${STOP_TEXT.done}</p>`), 200, STOP_PAGE_SECURITY);
  });
}
