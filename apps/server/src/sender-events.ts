// What Shipmail reports about the emails that teams sent from their own addresses. Emails that keep
// bouncing or being reported as spam would hurt every team, so the ones of that workspace are limited.

import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import type pg from "pg";
import type { Logger } from "pino";
import type { App } from "./app.ts";
import type { NoticeCloud } from "./cloud-notice.ts";
import { alertDelivery, workspace } from "./db/schema.ts";
import { type Database, lockWrites, type Transaction, withWorkspace } from "./db/tenant.ts";
import { errorAnswer, okContent } from "./errors.ts";
import { BAD_SIGNATURE, OK } from "./inbound-email.ts";
import { emailsRestrictedMail } from "./letter.ts";
import { type Mailer, sendQuietly } from "./mailer.ts";
import { ownerEmails } from "./sender-address.ts";
import { SIGNATURE_TOLERANCE_MINUTES } from "./setup-code.ts";
import { EVENT_MAX_BYTES, EVENT_TOO_LARGE, isSigned } from "./shipmail-inbound.ts";
import { DAY_MS } from "./time.ts";

const PATH = "/v1/sender-events/shipmail";
const WINDOW_DAYS = 7;
/** A workspace is limited at this many addresses that bounced, when they are also this share. */
const BOUNCED_MAX = 10;
const BOUNCED_SHARE_MAX = 0.05;
/** And at this many spam reports, when they are also this share. Gmail asks to stay under 0.1%. */
const COMPLAINED_MAX = 2;
const COMPLAINED_SHARE_MAX = 0.001;

/** Names an email to a visitor in Shipmail's events. A retry with more replies is another email. */
export const senderReference = (workspaceId: string, deliveryId: string, toSeq: bigint) =>
  `${workspaceId}/${deliveryId}/${toSeq}`;

// Only what the receiver reads. Shipmail adds fields to events, and they pass.
const failedEvent = z.object({
  event_type: z.enum(["message.bounced", "message.complained"]),
  data: z.object({
    client_reference: z.string(),
    /** `permanent` when the address does not exist. Shipmail retries the others itself. */
    bounce_type: z.string().nullish(),
  }),
});

interface Failure {
  workspaceId: string;
  deliveryId: string;
  isComplaint: boolean;
}

/** The email that the event is about, or null for an event that changes nothing. */
function failureOf(body: Uint8Array): Failure | null {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    return null;
  }
  const { data: event } = failedEvent.safeParse(json);
  if (event === undefined) return null;
  const isComplaint = event.event_type === "message.complained";
  if (!isComplaint && event.data.bounce_type !== "permanent") return null;
  const [workspaceId, deliveryId] = event.data.client_reference.split("/");
  const ids = z.tuple([z.uuid(), z.uuid()]).safeParse([workspaceId, deliveryId]);
  if (!ids.success) return null;
  return { workspaceId: ids.data[0], deliveryId: ids.data[1], isComplaint };
}

/** Counts the emails of the last days, and limits the workspace when too many failed. */
async function restrictAfter(tx: Transaction, workspaceId: string) {
  const [counts] = await tx
    .select({
      sent: sql<number>`count(*)::int`,
      bounced: sql<number>`(count(distinct ${alertDelivery.recipientHash}) filter (where ${alertDelivery.bouncedAt} is not null))::int`,
      complained: sql<number>`(count(*) filter (where ${alertDelivery.complainedAt} is not null))::int`,
    })
    .from(alertDelivery)
    .where(
      and(
        eq(alertDelivery.workspaceId, workspaceId),
        eq(alertDelivery.fromOwnAddress, true),
        gt(alertDelivery.finishedAt, new Date(Date.now() - WINDOW_DAYS * DAY_MS)),
      ),
    );
  if (counts === undefined) return null;
  const { sent, bounced, complained } = counts;
  const isOver =
    (bounced >= BOUNCED_MAX && bounced >= sent * BOUNCED_SHARE_MAX) ||
    (complained >= COMPLAINED_MAX && complained >= sent * COMPLAINED_SHARE_MAX);
  if (!isOver) return null;
  const [restricted] = await tx
    .update(workspace)
    .set({ emailsRestrictedAt: new Date() })
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.emailsRestrictedAt)))
    .returning({ name: workspace.name });
  if (restricted === undefined) return null;
  return { ...restricted, bounced, complained, owners: await ownerEmails(tx, workspaceId) };
}

const eventsRoute = createRoute({
  method: "post",
  path: PATH,
  summary: "Receive bounces and spam reports from Shipmail",
  description: `For Shipmail's webhook, and only on a server with \`SHIPMAIL_SENDER_API_KEY\` and \`SHIPMAIL_SENDER_WEBHOOK_SECRET\` set. \`X-Shipmail-Signature\` is the hex HMAC-SHA256 of "v1=<X-Shipmail-Timestamp>\\n<body>" under SHIPMAIL_SENDER_WEBHOOK_SECRET, and the time must be within ${SIGNATURE_TOLERANCE_MINUTES} minutes. The server reads \`message.bounced\` and \`message.complained\`, and any other event gets a 200 and is ignored. A workspace with ${BOUNCED_MAX} addresses that bounced in ${WINDOW_DAYS} days, at least ${BOUNCED_SHARE_MAX * 100}% of its emails, or with ${COMPLAINED_MAX} spam reports, at least ${COMPLAINED_SHARE_MAX * 100}%, is limited: its emails to visitors come from the server's own address and leave out outbound messages, until \`chat allow-emails\`.`,
  // Keep the signed bytes intact until the handler has checked the signature.
  request: {
    body: { required: true, content: { "application/json": { schema: { type: "object" } } } },
  },
  responses: {
    200: { description: "Noted, or an event the server ignores", content: okContent },
    401: errorAnswer(
      `bad_signature: the signature is missing, more than ${SIGNATURE_TOLERANCE_MINUTES} minutes old, or wrong`,
    ),
    413: errorAnswer(`too_large: the event is over ${EVENT_MAX_BYTES / 1024} KB`),
  },
});

interface EventOptions {
  db: Database;
  mailer: Mailer | undefined;
  logger: Logger;
  notice: NoticeCloud | undefined;
  webhookSecret: string;
}

/** The route Shipmail posts its events to. An event that comes twice counts once. */
export function registerSenderEvents(
  app: App,
  { db, mailer, logger, notice, webhookSecret }: EventOptions,
): void {
  app.use(
    PATH,
    bodyLimit({ maxSize: EVENT_MAX_BYTES, onError: (c) => c.json(EVENT_TOO_LARGE, 413) }),
  );
  app.openapi(eventsRoute, async (c) => {
    const body = new Uint8Array(await c.req.arrayBuffer());
    const time = c.req.header("x-shipmail-timestamp") ?? "";
    const signature = c.req.header("x-shipmail-signature") ?? "";
    if (!isSigned(webhookSecret, time, signature, body)) return c.json(BAD_SIGNATURE, 401);
    const failed = failureOf(body);
    if (failed === null) return c.json(OK, 200);
    const { workspaceId, deliveryId, isComplaint } = failed;
    const restricted = await withWorkspace(db, workspaceId, async (tx) => {
      // Two events at once must not both miss the one that reaches the limit.
      await lockWrites(tx, "sender-events", workspaceId);
      const noted = await tx
        .update(alertDelivery)
        .set(isComplaint ? { complainedAt: new Date() } : { bouncedAt: new Date() })
        .where(
          and(
            eq(alertDelivery.workspaceId, workspaceId),
            eq(alertDelivery.id, deliveryId),
            isNull(isComplaint ? alertDelivery.complainedAt : alertDelivery.bouncedAt),
          ),
        )
        .returning({ id: alertDelivery.id });
      return noted.length === 0 ? null : restrictAfter(tx, workspaceId);
    });
    if (restricted !== null) {
      const { name, bounced, complained, owners } = restricted;
      logger.warn({ workspaceId, bounced, complained }, "a workspace's emails are limited");
      for (const to of owners) sendQuietly(mailer, logger, to, emailsRestrictedMail(name));
      notice?.({ kind: "emails_restricted", workspaceId, bounced, complained });
    }
    return c.json(OK, 200);
  });
}

/**
 * Lifts a workspace's limits, as `chat allow-emails` does. Its bounces and reports so far no longer
 * count, or the next one would limit it again. False when no workspace has the ID.
 */
export async function allowEmails(client: pg.ClientBase, workspaceId: string): Promise<boolean> {
  const found = await client.query(
    `WITH cleared AS (
       UPDATE alert_delivery SET bounced_at = NULL, complained_at = NULL
       WHERE workspace_id = $1 AND (bounced_at IS NOT NULL OR complained_at IS NOT NULL))
     UPDATE workspace SET emails_restricted_at = NULL WHERE id = $1 AND deleted_at IS NULL`,
    [workspaceId],
  );
  return found.rowCount === 1;
}
