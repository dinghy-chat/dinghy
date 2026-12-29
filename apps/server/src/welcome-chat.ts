import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNull } from "drizzle-orm";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { conversation, visitor, welcomeLink } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { jsonAnswer, MEMBER_ERRORS } from "./errors.ts";
import { WORKSPACE_PREFIX as PREFIX, workspaceParams } from "./member.ts";
import { joinVisitor } from "./messages.ts";

const readRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/welcome-chat`,
  security: SESSION,
  summary: "Find the workspace's chat with Dinghy's founder, on Dinghy Cloud",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer(
      "The chat",
      z
        .object({
          // Null when a reply would reach nobody: with no welcome chat, as on a self-hosted server,
          // or once either side deleted it or this workspace blocked the founder.
          chat: z.object({ id: z.string(), status: z.enum(["open", "closed"]) }).nullable(),
        })
        .openapi("FoundWelcomeChat"),
    ),
    ...MEMBER_ERRORS,
  },
});

export function registerWelcomeChatRoute(app: App, db: Database): void {
  app.openapi(readRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const [chat] = await withWorkspace(db, id, (tx) =>
      tx
        .select({ id: conversation.id, status: conversation.status })
        .from(welcomeLink)
        .innerJoin(
          conversation,
          and(
            eq(conversation.workspaceId, welcomeLink.customerWorkspaceId),
            eq(conversation.id, welcomeLink.customerConversationId),
          ),
        )
        .innerJoin(visitor, joinVisitor())
        .where(and(eq(welcomeLink.customerWorkspaceId, id), isNull(visitor.blockedAt)))
        .limit(1),
    );
    return c.json({ chat: chat ?? null }, 200);
  });
}
