import { createRoute, z } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { recordAudit } from "./audit.ts";
import { workspace } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  jsonAnswer,
  MEMBER_ERRORS,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { inboundAddress, newAddressToken } from "./inbound-email.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { allowed } from "./team.ts";

const PATH = `${WORKSPACE_PREFIX}/{workspaceId}/email-inbox`;

const NOT_AVAILABLE = failure(
  "email_not_available",
  "This server does not both send and receive email.",
);

const EmailInbox = z
  .object({
    isAvailable: z.boolean().openapi({
      description:
        "False on a server that does not both send and receive email (`SMTP_URL` and `INBOUND_EMAIL_DOMAIN`)",
    }),
    address: z.string().nullable().openapi({
      description: "Forward support email to this address. Null when support email is off",
    }),
  })
  .openapi("EmailInbox");

const getRoute = createRoute({
  method: "get",
  path: PATH,
  security: SESSION,
  summary: "Get the support email forwarding address. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The address", EmailInbox),
    ...MEMBER_ERRORS,
    403: ROLE_WRITE_ERRORS[403],
  },
});

const createAddressRoute = createRoute({
  method: "post",
  path: PATH,
  security: SESSION,
  summary:
    "Create a support email forwarding address. This disables the previous address. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The new address", EmailInbox),
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer("email_not_available: the server does not both send and receive email"),
  },
});

const deleteAddressRoute = createRoute({
  method: "delete",
  path: PATH,
  security: SESSION,
  summary: "Disable the support email forwarding address. Owners and admins only",
  request: { params: workspaceParams },
  responses: { 200: jsonAnswer("The address is off", EmailInbox), ...ROLE_WRITE_ERRORS },
});

/**
 * The address a team forwards its support mailbox to. `domain` is the domain of reply addresses,
 * undefined on a server that does not both receive email and send the replies.
 */
export function registerEmailInboxRoutes(app: App, db: Database, domain: string | undefined): void {
  const view = (workspaceId: string, token: string | null) => ({
    isAvailable: domain !== undefined,
    address:
      domain === undefined || token === null ? null : inboundAddress(workspaceId, token, domain),
  });
  const save = (workspaceId: string, operatorId: string, token: string | null) =>
    withWorkspace(db, workspaceId, async (tx) => {
      await tx
        .update(workspace)
        .set({ emailInboxToken: token })
        .where(eq(workspace.id, workspaceId));
      const event = token === null ? "email_inbox.deleted" : "email_inbox.created";
      await recordAudit(tx, workspaceId, { operatorId }, event);
    });

  app.openapi(getRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const [row] = await withWorkspace(db, id, (tx) =>
      tx.select({ token: workspace.emailInboxToken }).from(workspace).where(eq(workspace.id, id)),
    );
    return c.json(view(id, row?.token ?? null), 200);
  });

  app.openapi(createAddressRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    if (domain === undefined) return c.json(NOT_AVAILABLE, 409);
    const id = c.get("memberWorkspaceId");
    const token = newAddressToken();
    await save(id, c.get("operatorId"), token);
    return c.json(view(id, token), 200);
  });

  app.openapi(deleteAddressRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    await save(id, c.get("operatorId"), null);
    return c.json(view(id, null), 200);
  });
}
