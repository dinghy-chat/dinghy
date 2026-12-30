// The team's own address that emails to visitors come from, such as support@chat.acme.com. Shipmail
// checks the domain's DNS records by itself. Dinghy reads what it found.

import { isDeepStrictEqual } from "node:util";
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { recordAudit } from "./audit.ts";
import {
  operator,
  SENDER_STATUSES,
  type SenderStatus,
  senderAddress,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  INVALID,
  jsonAnswer,
  jsonBody,
  okContent,
  RESTRICTED_READ,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { VisitorName } from "./inputs.ts";
import { senderBrokenMail, senderReadyMail, senderTestMail } from "./letter.ts";
import { type Mailer, sendQuietly } from "./mailer.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { type RateLimit, tooManyRequests } from "./rate-limit.ts";
import type { SendingDomain, ShipmailSender } from "./shipmail-sending.ts";
import { allowed } from "./team.ts";
import { HOUR_SECONDS } from "./time.ts";

type SenderRow = typeof senderAddress.$inferSelect;

export interface SenderOptions {
  db: Database;
  shipmail: ShipmailSender;
  mailer: Mailer | undefined;
  logger: Logger;
  publicUrl: string;
}

const PATH = `${WORKSPACE_PREFIX}/{workspaceId}/sender-address`;
/** Setups and tests of one workspace in an hour. Each one is a few calls to Shipmail. */
const SETUPS_PER_HOUR = 10;
const TESTS_PER_HOUR = 10;

// Shipmail's own rule for the name in front of the @, and a domain as DNS writes it.
const SENDER_ADDRESS =
  /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The emails of the members that `who` picks. */
async function memberEmails(tx: Transaction, workspaceId: string, who: SQL): Promise<string[]> {
  const members = await tx
    .select({ email: operator.email })
    .from(workspaceMember)
    .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
    .where(
      and(eq(workspaceMember.workspaceId, workspaceId), isNull(workspaceMember.removedAt), who),
    );
  return members.map(({ email }) => email);
}

export const ownerEmails = (tx: Transaction, workspaceId: string) =>
  memberEmails(tx, workspaceId, eq(workspaceMember.role, "owner"));

/** Brings a sender address in line with its domain at Shipmail, and tells who has to know. */
async function follow(
  { db, shipmail, mailer, logger, publicUrl }: SenderOptions,
  row: SenderRow,
  domain: SendingDomain,
): Promise<void> {
  const { workspaceId, address, name, status: before } = row;
  let status: SenderStatus = before === "waiting" ? "waiting" : "broken";
  if (domain.isVerified) status = "ready";
  if (status === before && isDeepStrictEqual(domain.records, row.records)) return;
  if (status === "ready" && before === "waiting") {
    await shipmail.createSender(domain.id, address, name);
  }
  const letters = await withWorkspace(db, workspaceId, async (tx) => {
    const [changed] = await tx
      .update(senderAddress)
      .set({ status, records: domain.records })
      .where(
        and(
          eq(senderAddress.workspaceId, workspaceId),
          eq(senderAddress.shipmailDomainId, domain.id),
          // Of two checks at once, one makes the change and sends its email.
          eq(senderAddress.status, before),
        ),
      )
      .returning({ status: senderAddress.status });
    if (changed === undefined || status === before) return [];
    const [place] = await tx
      .select({ name: workspace.name })
      .from(workspace)
      .where(eq(workspace.id, workspaceId));
    if (place === undefined) return [];
    if (status === "broken") {
      const url = `${publicUrl.replace(/\/$/, "")}/settings/workspace?workspace=${workspaceId}`;
      const mail = senderBrokenMail(address, place.name, url);
      return (await ownerEmails(tx, workspaceId)).map((to) => ({ to, mail }));
    }
    if (before !== "waiting") return [];
    const mail = senderReadyMail(address, place.name);
    const creator = eq(workspaceMember.operatorId, row.createdBy);
    return (await memberEmails(tx, workspaceId, creator)).map((to) => ({ to, mail }));
  });
  for (const { to, mail } of letters) sendQuietly(mailer, logger, to, mail);
}

/** Deletes the row, unless a new setup took its place. */
const remove = (tx: Transaction, { workspaceId, shipmailDomainId }: SenderRow) =>
  tx
    .delete(senderAddress)
    .where(
      and(
        eq(senderAddress.workspaceId, workspaceId),
        shipmailDomainId === null
          ? isNull(senderAddress.shipmailDomainId)
          : eq(senderAddress.shipmailDomainId, shipmailDomainId),
      ),
    )
    .returning({ address: senderAddress.address });

/**
 * The worker's pass over every sender address, with one call to Shipmail for all of them. It also
 * takes the domains of deleted workspaces out of Shipmail, for which the purge waits.
 */
export async function checkSenders(options: SenderOptions): Promise<void> {
  const { db, shipmail, logger } = options;
  const rows = await db
    .select({
      row: senderAddress,
      isDeleted: sql<boolean>`workspace_access(${senderAddress.workspaceId}) = 'deleted'`,
    })
    .from(senderAddress)
    .where(isNotNull(senderAddress.shipmailDomainId));
  if (rows.length === 0) return;
  const domains = new Map((await shipmail.domains()).map((domain) => [domain.id, domain]));
  const checkOne = async ({ row, isDeleted }: (typeof rows)[number]) => {
    const id = row.shipmailDomainId ?? "";
    const domain = domains.get(id);
    if (isDeleted) {
      await shipmail.removeDomain(id);
      await withWorkspace(db, row.workspaceId, (tx) => remove(tx, row));
    } else if (domain !== undefined) {
      await follow(options, row, domain);
    } else if (row.status === "waiting") {
      // Shipmail drops a domain that nobody proved in 30 days.
      await withWorkspace(db, row.workspaceId, (tx) => remove(tx, row));
    } else {
      const records = row.records.map((record) => ({ ...record, isFound: false }));
      await follow(options, row, { id, name: row.domain, isVerified: false, records });
    }
  };
  for (const one of rows) {
    // One that keeps failing must not hold back the ones after it.
    await checkOne(one).catch((err: unknown) =>
      logger.error({ err, workspaceId: one.row.workspaceId }, "a sender address check failed"),
    );
  }
  // Shipmail stops looking for the records of a domain that broke, so Dinghy asks for one at a
  // time, as Shipmail allows one check a minute.
  const broken = rows.filter(({ row, isDeleted }) => row.status === "broken" && !isDeleted);
  const next = broken[Math.floor(Math.random() * broken.length)];
  if (next === undefined || !domains.has(next.row.shipmailDomainId ?? "")) return;
  const checked = await shipmail.verify(next.row.shipmailDomainId ?? "");
  if (checked !== null) await follow(options, next.row, checked);
}

const SenderAddress = z
  .object({
    isAvailable: z.boolean().openapi({
      description:
        "False on a server without the `SHIPMAIL_SENDER_` settings, where emails to visitors come from the server's own address",
    }),
    isRestricted: z.boolean().openapi({
      description:
        "Too many emails bounced or were reported as spam, so they come from the server's own address and leave out outbound messages",
    }),
    sender: z
      .object({
        address: z.string(),
        name: z.string(),
        status: z.enum(SENDER_STATUSES).openapi({
          description:
            "waiting: the DNS records are not all found yet. ready: emails to visitors come from the address. broken: records that were there are gone, so emails come from the server's own address",
        }),
        records: z.array(
          z.object({
            type: z.string(),
            host: z.string(),
            value: z.string(),
            priority: z.number().nullable(),
            isFound: z.boolean(),
          }),
        ),
      })
      .nullable(),
  })
  .openapi("SenderAddress");

const UNAVAILABLE_TEXT = "sender_unavailable: Shipmail did not answer, so nothing changed";
const NOT_AVAILABLE = failure(
  "email_not_available",
  "This server does not let a team send from its own address.",
);
const UNAVAILABLE = failure(
  "sender_unavailable",
  "The email service did not answer. Try again in a minute.",
);
const EXISTS = failure("sender_address_exists", "Remove the current sender address first.");
const TAKEN = failure(
  "sender_domain_taken",
  "This domain is already in use. Use another one, such as a subdomain.",
);
const DOMAIN_INVALID = failure(
  "sender_domain_invalid",
  "Emails can't be sent from this domain. Use a domain that you own.",
);
const NOT_READY = failure("sender_not_ready", "This address can't send emails yet.");

const getRoute = createRoute({
  method: "get",
  path: PATH,
  security: SESSION,
  summary: "Get the address that emails to visitors come from. Owners and admins only",
  request: { params: workspaceParams },
  responses: { 200: jsonAnswer("The sender address", SenderAddress), ...RESTRICTED_READ },
});

const createAddressRoute = createRoute({
  method: "post",
  path: PATH,
  security: SESSION,
  summary:
    "Start to send emails to visitors from the team's own address, and get the DNS records to add. Owners and admins only",
  request: {
    params: workspaceParams,
    body: jsonBody(
      z.object({
        address: z.string().trim().toLowerCase().max(254).regex(SENDER_ADDRESS).openapi({
          example: "support@chat.acme.com",
        }),
        name: VisitorName.openapi({ description: "The name that visitors see" }),
      }),
    ),
  },
  responses: {
    200: jsonAnswer("The address waits for its DNS records", SenderAddress),
    ...ROLE_WRITE_ERRORS,
    ...INVALID,
    409: errorAnswer(
      "email_not_available: the server has no Shipmail settings for this. sender_address_exists: remove the current one first. sender_domain_taken: the domain is in use. sender_domain_invalid: not a domain that a team can own",
    ),
    429: errorAnswer(`too_many_requests: over ${SETUPS_PER_HOUR} setups in an hour`),
    502: errorAnswer(UNAVAILABLE_TEXT),
  },
});

const checkRoute = createRoute({
  method: "post",
  path: `${PATH}/check`,
  security: SESSION,
  summary: "Look for the DNS records of the sender address now. Owners and admins only",
  description:
    "Dinghy looks by itself every 5 minutes in the first 7 days. Shipmail allows one check a minute for the whole server, and a request over that answers with what the last check found.",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The sender address", SenderAddress),
    ...ROLE_WRITE_ERRORS,
    502: errorAnswer(UNAVAILABLE_TEXT),
  },
});

const testRoute = createRoute({
  method: "post",
  path: `${PATH}/test`,
  security: SESSION,
  summary: "Email the signed-in operator from the sender address. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: { description: "Sent", content: okContent },
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer("sender_not_ready: the address cannot send emails now"),
    429: errorAnswer(`too_many_requests: over ${TESTS_PER_HOUR} tests in an hour`),
    502: errorAnswer("sender_unavailable: Shipmail did not take the email"),
  },
});

const deleteAddressRoute = createRoute({
  method: "delete",
  path: PATH,
  security: SESSION,
  summary:
    "Send emails to visitors from the server's own address again. Setting the address up later needs new DNS records. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The address is gone", SenderAddress),
    ...ROLE_WRITE_ERRORS,
    502: errorAnswer(UNAVAILABLE_TEXT),
  },
});

interface RouteOptions extends Omit<SenderOptions, "shipmail"> {
  /** Undefined on a server without the settings for it. */
  shipmail: ShipmailSender | undefined;
  rateLimit: RateLimit;
}

export function registerSenderAddressRoutes(app: App, options: RouteOptions): void {
  const { db, shipmail, logger, rateLimit } = options;

  const read = (workspaceId: string) =>
    withWorkspace(db, workspaceId, async (tx) => {
      const [found] = await tx
        .select({ restrictedAt: workspace.emailsRestrictedAt, sender: senderAddress })
        .from(workspace)
        .leftJoin(senderAddress, eq(senderAddress.workspaceId, workspace.id))
        .where(eq(workspace.id, workspaceId));
      return { isRestricted: found?.restrictedAt != null, row: found?.sender ?? null };
    });
  const view = async (workspaceId: string) => {
    const { isRestricted, row } = await read(workspaceId);
    // One that Shipmail did not make yet has no records to show.
    const isSetUp = row !== null && row.shipmailDomainId !== null;
    return {
      isAvailable: shipmail !== undefined,
      isRestricted,
      sender: isSetUp
        ? { address: row.address, name: row.name, status: row.status, records: row.records }
        : null,
    };
  };
  /** The work, or undefined when a call to Shipmail failed. */
  const asked = async <T>(work: Promise<T>): Promise<T | undefined> => {
    try {
      return await work;
    } catch (err) {
      logger.error({ err }, "a call to Shipmail for a sender address failed");
      return undefined;
    }
  };

  app.openapi(getRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    return c.json(await view(c.get("memberWorkspaceId")), 200);
  });

  app.openapi(createAddressRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    if (shipmail === undefined) return c.json(NOT_AVAILABLE, 409);
    const id = c.get("memberWorkspaceId");
    const operatorId = c.get("operatorId");
    const wait = await rateLimit.hit("sender-setup", id, SETUPS_PER_HOUR, HOUR_SECONDS);
    if (wait !== null) return tooManyRequests(c, wait);
    const { address, name } = c.req.valid("json");
    const domain = address.slice(address.lastIndexOf("@") + 1);
    const claim = await withWorkspace(db, id, async (tx) => {
      const result = await tx.execute<{ claim: "claimed" | "exists" | "taken" }>(
        sql`select claim_sender_domain(${id}, ${operatorId}, ${address}, ${name}, ${domain}) as claim`,
      );
      return result.rows[0]?.claim;
    });
    if (claim !== "claimed") return c.json(claim === "taken" ? TAKEN : EXISTS, 409);

    const made = await asked(shipmail.createDomain(domain));
    if (made === undefined || typeof made === "string") {
      await withWorkspace(db, id, (tx) =>
        tx
          .delete(senderAddress)
          .where(and(eq(senderAddress.workspaceId, id), isNull(senderAddress.shipmailDomainId))),
      );
      if (made === undefined) return c.json(UNAVAILABLE, 502);
      return c.json(made === "taken" ? TAKEN : DOMAIN_INVALID, 409);
    }
    const isKept = await withWorkspace(db, id, async (tx) => {
      const kept = await tx
        .update(senderAddress)
        .set({ shipmailDomainId: made.id, records: made.records })
        .where(
          and(
            eq(senderAddress.workspaceId, id),
            eq(senderAddress.domain, domain),
            isNull(senderAddress.shipmailDomainId),
          ),
        )
        .returning({ address: senderAddress.address });
      if (kept.length === 0) return false;
      await recordAudit(tx, id, { operatorId }, "sender_address.created", { address });
      return true;
    });
    return isKept ? c.json(await view(id), 200) : c.json(TAKEN, 409);
  });

  app.openapi(checkRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { row } = await read(id);
    if (shipmail !== undefined && row !== null && row.shipmailDomainId !== null) {
      const { shipmailDomainId } = row;
      const isDone = await asked(
        (async () => {
          const domain = await shipmail.verify(shipmailDomainId);
          if (domain !== null) await follow({ ...options, shipmail }, row, domain);
          return true;
        })(),
      );
      if (isDone === undefined) return c.json(UNAVAILABLE, 502);
    }
    return c.json(await view(id), 200);
  });

  app.openapi(testRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { row, isRestricted } = await read(id);
    if (shipmail === undefined || row?.status !== "ready" || isRestricted) {
      return c.json(NOT_READY, 409);
    }
    const wait = await rateLimit.hit("sender-test", id, TESTS_PER_HOUR, HOUR_SECONDS);
    if (wait !== null) return tooManyRequests(c, wait);
    const sent = await asked(
      shipmail.send({
        ...senderTestMail(row.address),
        from: row.address,
        to: c.get("operatorEmail"),
        reference: `test/${crypto.randomUUID()}`,
      }),
    );
    return sent === "sent" ? c.json({ ok: true as const }, 200) : c.json(UNAVAILABLE, 502);
  });

  app.openapi(deleteAddressRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { row } = await read(id);
    // Without the settings, there is no Shipmail to tell.
    if (row !== null) {
      const { shipmailDomainId } = row;
      if (shipmail !== undefined && shipmailDomainId !== null) {
        const isDone = await asked(shipmail.removeDomain(shipmailDomainId).then(() => true));
        if (isDone === undefined) return c.json(UNAVAILABLE, 502);
      }
      await withWorkspace(db, id, async (tx) => {
        const [gone] = await remove(tx, row);
        if (gone === undefined) return;
        const actor = { operatorId: c.get("operatorId") };
        await recordAudit(tx, id, actor, "sender_address.deleted", gone);
      });
    }
    return c.json(await view(id), 200);
  });
}
