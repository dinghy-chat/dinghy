import { eq, sql } from "drizzle-orm";
import { expect, test } from "vitest";
import "../src/app.ts";
import { automation, message, subscription, visitor, workspaceMember } from "../src/db/schema.ts";
import { withWorkspace } from "../src/db/tenant.ts";
import { appendMessage } from "../src/messages.ts";
import { alertLongWaits } from "../src/wait-alerts.ts";
import { createWorkspace } from "../src/workspaces.ts";
import { createTestDatabase } from "./database.ts";
import { addOperator } from "./operators.ts";

test("a visitor who is still waiting triggers no alert until the team can reply again", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  await database.migrate();
  const owner = database.connect("migrator").db;
  const worker = database.connect("worker").db;
  const { id: workspaceId } = await createWorkspace(owner, "Wait", []);
  const { id: operatorId } = await addOperator({ owner });
  await withWorkspace(owner, workspaceId, async (tx) => {
    await tx
      .insert(workspaceMember)
      .values({ workspaceId, operatorId, role: "owner", alertEmail: true });
    await tx.insert(automation).values({
      workspaceId,
      waitAlertMinutes: 10,
      waitAlertSince: sql`now() - interval '1 hour'`,
    });
    const visitorId = crypto.randomUUID();
    await tx.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: crypto.randomUUID() });
    await appendMessage(
      tx,
      workspaceId,
      { kind: "visitor", visitorId },
      { clientId: crypto.randomUUID(), body: "Hello" },
    );
    await tx
      .update(message)
      .set({ createdAt: sql`now() - interval '11 minutes'` })
      .where(eq(message.workspaceId, workspaceId));
    await tx
      .insert(subscription)
      .values({ workspaceId, stripeCustomerId: "test", readOnlyAt: new Date() });
  });
  const channels = { push: false, telegram: false, email: true };
  expect(await alertLongWaits(worker, channels)).toBe(0);
  await withWorkspace(owner, workspaceId, (tx) =>
    tx
      .update(subscription)
      .set({ readOnlyAt: null })
      .where(eq(subscription.workspaceId, workspaceId)),
  );
  expect(await alertLongWaits(worker, channels)).toBe(1);
});
