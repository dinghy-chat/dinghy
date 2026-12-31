// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { and, desc, eq } from "drizzle-orm";
import { pino } from "pino";
import {
  conversation,
  operator,
  subscription,
  visitor,
  workspaceMember,
} from "../../../apps/server/src/db/schema.ts";
import { createWorkspace } from "../../../apps/server/src/workspaces.ts";
import { startE2EServer } from "../../../apps/server/test/e2e-server.ts";
import { AUTH_SECRET } from "../../../apps/server/test/env.ts";
import { sendOperatorMessage } from "../../../apps/server/test/messages.ts";
import { createBilling } from "../billing.ts";
import { runLifecycle } from "../lifecycle.ts";
import { LARGER_PRICES, startFakeStripe } from "./fake-stripe.ts";

/** Dinghy's own workspace and its founder, as the welcome chat's settings name them. */
const FOUNDER_EMAIL = "julien@dinghy.example";

/**
 * The real server as Dinghy Cloud runs it, for browser tests. With `billing`, a fake of Stripe's
 * API and Checkout page stands in for Stripe. With `welcome`, each new workspace starts with a chat
 * with the founder. Postgres and Valkey stay real.
 */
export async function startCloudE2EServer({
  billing = false,
  early = false,
  welcome = false,
} = {}) {
  const stripe = billing ? await startFakeStripe() : null;
  const keys =
    stripe === null
      ? undefined
      : {
          ...stripe.billing,
          planChanges: { prices: LARGER_PRICES, portalId: "bpc_plans" },
        };
  /** Dinghy's own workspace and its founder. */
  const founder = { workspaceId: "", operatorId: "" };
  const server = await startE2EServer(
    {},
    {
      cloud: async ({ db, owner, apiOrigin }) => {
        const settings = { billing: keys, ...(early && { signup: "early" as const }) };
        if (!welcome) return settings;
        const dinghy = await createWorkspace(db, "Dinghy", [apiOrigin]);
        const [julien] = await owner
          .insert(operator)
          .values({ name: "Julien", email: FOUNDER_EMAIL })
          .returning({ id: operator.id });
        await owner
          .insert(workspaceMember)
          .values({ workspaceId: dinghy.id, operatorId: julien?.id ?? "", role: "owner" });
        founder.workspaceId = dinghy.id;
        founder.operatorId = julien?.id ?? "";
        return { ...settings, welcome: { workspaceId: dinghy.id, operatorEmail: FOUNDER_EMAIL } };
      },
    },
  );
  const { apiOrigin, owner, workerDb, signals } = server;

  /** Sends Stripe's signed webhook to the real server. */
  const sendWebhook = async (event: { payload: string; signature: string }) => {
    const response = await fetch(`${apiOrigin}/v1/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": event.signature },
      body: event.payload,
    });
    if (!response.ok) throw new Error(`The webhook answered ${response.status}`);
  };

  return {
    ...server,
    stripe,
    /** Pays a Checkout Session and sends Stripe's signed webhook to the real server. */
    async completeCheckout(sessionId: string) {
      if (stripe === null) throw new Error("Billing is off");
      const paid = stripe.pay(sessionId);
      await sendWebhook(stripe.completed(paid.metadata.workspace_id ?? "", paid.id));
    },
    /** Starts the trial that a Checkout Session asks for, with no card. */
    async startTrial(sessionId: string) {
      if (stripe === null) throw new Error("Billing is off");
      const started = stripe.startTrial(sessionId, new Date());
      await sendWebhook(stripe.completed(started.metadata.workspace_id ?? "", started.id));
    },
    /** Stripe collects the first payment after a trial. */
    async payTrial(workspaceId: string) {
      if (stripe === null) throw new Error("Billing is off");
      const paid = [...stripe.subscriptions.values()].find(
        (one) => one.metadata.workspace_id === workspaceId,
      );
      if (paid === undefined) throw new Error("The workspace has no subscription");
      paid.status = "active";
      stripe.settleTrial(paid.id);
      await sendWebhook(
        stripe.event("customer.subscription.updated", {
          id: paid.id,
          object: "subscription",
          metadata: paid.metadata,
        }),
      );
    },
    /** Ends a workspace's subscription at Stripe before the worker runs. */
    async endSubscription(workspaceId: string) {
      if (stripe === null || keys === undefined) throw new Error("Billing is off");
      const ended = [...stripe.subscriptions.values()].find(
        (one) => one.metadata.workspace_id === workspaceId,
      );
      if (ended === undefined) throw new Error("The workspace has no subscription");
      ended.status = "canceled";
      await sendWebhook(
        stripe.event("customer.subscription.deleted", {
          id: ended.id,
          object: "subscription",
          metadata: ended.metadata,
        }),
      );
    },
    async runLifecycle() {
      if (keys === undefined) throw new Error("Billing is off");
      const logger = pino({ level: "silent" });
      await runLifecycle({
        db: workerDb,
        billing: createBilling(keys, workerDb, logger, signals),
        logger,
        publicUrl: apiOrigin,
        secret: AUTH_SECRET,
      });
    },
    /** Makes a workspace read-only in the database alone, as if this page missed the change. */
    async markReadOnly(workspaceId: string) {
      await owner
        .update(subscription)
        .set({ status: "canceled", readOnlyAt: new Date() })
        .where(eq(subscription.workspaceId, workspaceId));
    },
    /** The people who wrote to Dinghy's own workspace through its widget. */
    supportVisitors() {
      return owner
        .select({ name: visitor.name, email: visitor.email })
        .from(visitor)
        .innerJoin(conversation, eq(conversation.visitorId, visitor.id))
        .where(and(eq(visitor.workspaceId, founder.workspaceId), eq(conversation.welcome, false)));
    },
    /** The founder answers the newest chat that started in Dinghy's own widget, or welcome chat. */
    async answerSupport(body: string, { welcome: isWelcome = false } = {}) {
      const [chat] = await owner
        .select({ id: conversation.id, visitorId: conversation.visitorId })
        .from(conversation)
        .where(
          and(
            eq(conversation.workspaceId, founder.workspaceId),
            eq(conversation.welcome, isWelcome),
          ),
        )
        .orderBy(desc(conversation.createdAt))
        .limit(1);
      if (chat === undefined) throw new Error("Nobody wrote to Dinghy");
      await sendOperatorMessage(owner, founder.workspaceId, founder.operatorId, chat.id, body);
      signals.wake(founder.workspaceId, chat.visitorId);
    },
    async stop() {
      await stripe?.stop();
      await server.stop();
    },
  };
}
