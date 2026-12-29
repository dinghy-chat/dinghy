// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { createRoute, z } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import type { App } from "../../apps/server/src/app.ts";
import type { Auth } from "../../apps/server/src/auth.ts";
import { workspace } from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { jsonAnswer, MEMBER_ERRORS } from "../../apps/server/src/errors.ts";
import { signHostToken } from "../../apps/server/src/identity.ts";
import { workspaceParams } from "../../apps/server/src/member.ts";
import type { WelcomeSettings } from "./welcome.ts";

const supportChatRoute = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/support-chat",
  summary: "Get what the app needs to open Dinghy's own widget as the signed-in operator",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer(
      "Dinghy's public key, and a token that signs the operator in to its widget",
      z.object({
        // Null when Dinghy's workspace is not set, or does not allow the app as one of its sites.
        chat: z.object({ key: z.string(), token: z.string() }).nullable(),
      }),
    ),
    ...MEMBER_ERRORS,
  },
});

interface SupportChatOptions {
  auth: Auth;
  db: Database;
  welcome: WelcomeSettings | undefined;
}

/** "Chat with us" in the app: Dinghy's own widget, where an operator is a signed-in visitor. */
export function registerSupportChat(app: App, { auth, db, welcome }: SupportChatOptions): void {
  const appOrigin = new URL(String(auth.options.baseURL)).origin;
  app.openapi(supportChatRoute, async (c) => {
    if (welcome === undefined) return c.json({ chat: null }, 200);
    const id = c.get("memberWorkspaceId");
    const [dinghy] = await withWorkspace(db, welcome.workspaceId, (tx) =>
      tx
        .select({
          key: workspace.publicKey,
          secret: workspace.signingSecret,
          allowedOrigins: workspace.allowedOrigins,
        })
        .from(workspace)
        .where(eq(workspace.id, welcome.workspaceId)),
    );
    if (dinghy === undefined || !dinghy.allowedOrigins.includes(appOrigin)) {
      return c.json({ chat: null }, 200);
    }
    const [customer] = await withWorkspace(db, id, (tx) =>
      tx.select({ name: workspace.name }).from(workspace).where(eq(workspace.id, id)),
    );
    const token = await signHostToken(
      c.get("operatorId"),
      {
        name: c.get("operatorName"),
        email: c.get("operatorEmail"),
        attributes: { company: customer?.name ?? "", role: c.get("memberRole") },
      },
      dinghy.secret,
      dinghy.key,
    );
    return c.json({ chat: { key: dinghy.key, token } }, 200);
  });
}
