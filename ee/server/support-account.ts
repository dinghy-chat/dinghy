// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNull } from "drizzle-orm";
import { API_KEY } from "../../apps/server/src/api-security.ts";
import type { App } from "../../apps/server/src/app.ts";
import {
  conversation,
  subscription,
  visitor,
  welcomeLink,
  workspace,
} from "../../apps/server/src/db/schema.ts";
import {
  type Database,
  operatorWorkspaces,
  withWorkspace,
} from "../../apps/server/src/db/tenant.ts";
import {
  errorAnswer,
  jsonAnswer,
  KEY_LIMITED,
  MEMBER_ERRORS,
  NOT_FOUND,
} from "../../apps/server/src/errors.ts";
import { conversationParams } from "../../apps/server/src/member.ts";
import { joinVisitor } from "../../apps/server/src/messages.ts";
import type { Role } from "../../apps/server/src/team.ts";
import { PLAN_IDS } from "../plans.ts";
import { BILLING_STATES } from "./billing-states.ts";
import { billingState } from "./lifecycle.ts";

const AccountWorkspace = z.object({
  id: z.string(),
  name: z.string(),
  // Null without a subscription.
  plan: z.enum(PLAN_IDS).nullable(),
  billing: z.enum(BILLING_STATES),
  trialEndsAt: z.string().nullable(),
  // The role of the operator who writes. Null in a welcome chat, where any of the team may write.
  role: z.enum(["owner", "admin", "member"]).nullable(),
});
type AccountWorkspace = z.infer<typeof AccountWorkspace>;

const supportAccountRoute = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/support-account",
  security: API_KEY,
  summary: "Get the cloud workspaces of a customer who writes to Dinghy's own team",
  request: { params: conversationParams },
  responses: {
    ...KEY_LIMITED,
    200: jsonAnswer(
      "The customer's workspaces. Empty for a visitor who is not signed in to the app",
      z.object({ workspaces: z.array(AccountWorkspace) }),
    ),
    ...MEMBER_ERRORS,
    404: errorAnswer("not_found: no such conversation, or not the key that may read accounts"),
  },
});

interface SupportAccountOptions {
  db: Database;
  /** Dinghy's own workspace, where customers write to the team. */
  supportId: string;
  /** The one API key of that workspace that may read accounts. */
  apiKeyId: string;
  now: () => Date;
}

/** One order for every read, so a caller can tell whether the account changed. */
const byId = (one: { workspaceId: string }, other: { workspaceId: string }) =>
  one.workspaceId < other.workspaceId ? -1 : 1;

/**
 * Who a chat in Dinghy's own workspace is with: the customer's workspaces, with no amounts, cards or
 * chats. It reads other workspaces, so it answers a single key that the server's settings name, and
 * every other caller gets the answer of a route that does not exist.
 */
export function registerSupportAccount(
  app: App,
  { db, supportId, apiKeyId, now }: SupportAccountOptions,
): void {
  /** One workspace, read in its own context. Undefined once it is deleted. */
  const account = (workspaceId: string, role: Role | null): Promise<AccountWorkspace | undefined> =>
    withWorkspace(db, workspaceId, async (tx) => {
      const [row] = await tx
        .select({ name: workspace.name, active: workspace.active, subscription })
        .from(workspace)
        .leftJoin(subscription, eq(subscription.workspaceId, workspace.id))
        .where(and(eq(workspace.id, workspaceId), isNull(workspace.deletedAt)));
      return (
        row && {
          id: workspaceId,
          name: row.name,
          plan: row.subscription?.plan ?? null,
          billing: billingState(row.active, row.subscription, now()).state,
          trialEndsAt: row.subscription?.trialEndsAt?.toISOString() ?? null,
          role,
        }
      );
    });

  app.openapi(supportAccountRoute, async (c) => {
    const actor = c.get("actor");
    if (actor.kind !== "key" || actor.apiKeyId !== apiKeyId) return c.json(NOT_FOUND, 404);
    if (c.get("memberWorkspaceId") !== supportId) return c.json(NOT_FOUND, 404);
    const { conversationId } = c.req.valid("param");
    const [chat] = await withWorkspace(db, supportId, (tx) =>
      tx
        .select({ userId: visitor.userId, customerId: welcomeLink.customerWorkspaceId })
        .from(conversation)
        .innerJoin(visitor, joinVisitor())
        .leftJoin(
          welcomeLink,
          and(
            eq(welcomeLink.founderWorkspaceId, conversation.workspaceId),
            eq(welcomeLink.founderConversationId, conversation.id),
          ),
        )
        .where(and(eq(conversation.workspaceId, supportId), eq(conversation.id, conversationId))),
    );
    if (chat === undefined) return c.json(NOT_FOUND, 404);
    // "Chat with us" signs an operator in with their own ID. Any other visitor has no account.
    const operatorId = z.uuid().safeParse(chat.userId).data;
    const found =
      chat.customerId !== null
        ? [{ workspaceId: chat.customerId, role: null }]
        : operatorId === undefined
          ? []
          : await operatorWorkspaces(db, operatorId);
    const workspaces: AccountWorkspace[] = [];
    // Row-level security shows one workspace at a time, and an operator has few.
    for (const { workspaceId, role } of found.toSorted(byId)) {
      const one = await account(workspaceId, role);
      if (one !== undefined) workspaces.push(one);
    }
    return c.json({ workspaces }, 200);
  });
}
