import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { captureAudit } from "../test/audit.ts";
import { createTestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { captureWakes } from "../test/live.ts";
import { addOperator, signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { event } from "./db/schema.ts";
import { createWorkspace } from "./workspaces.ts";

test("retrying a role change, rename or invite revocation succeeds without reporting another change", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  const db = database.connect("app").db;
  const owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const { logger, lines } = captureAudit();
  const { live, wakes } = captureWakes();
  const ok = async () => {};
  const app = createApp({
    db,
    auth,
    logger,
    checks: { postgres: ok, valkey: ok },
    live,
  });
  const { id: workspaceId } = await createWorkspace(db, "Acme", [SITE]);
  const { cookie } = await signedInOperator({ app, auth, owner, workspaceId });
  const target = await addOperator({ owner, workspaceId, role: "member" });
  const call = (method: string, path: string, body?: unknown) =>
    asOperator(app, cookie, method, `/v1/operator/workspaces/${workspaceId}${path}`, body);
  const invite = await call("POST", "/invites", { email: "invitee@example.com", role: "member" });
  expect(invite.status).toBe(201);
  const { id } = (await invite.json()) as { id: string };
  lines.length = 0;
  wakes.length = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const role = await call("PATCH", `/members/${target.id}`, { role: "admin" });
    expect(role.status).toBe(200);
    expect(await role.json()).toEqual({ ok: true });
    const rename = await call("PATCH", "", { name: "New name" });
    expect(rename.status).toBe(200);
    expect(await rename.json()).toEqual({ name: "New name" });
    const revoke = await call("DELETE", `/invites/${id}`);
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toEqual({ ok: true });
    expect(lines.map((line) => line.event)).toEqual([
      "member.role_changed",
      "workspace.renamed",
      "invite.revoked",
    ]);
    expect(wakes).toHaveLength(2);
    const events = await owner
      .select({ kind: event.kind })
      .from(event)
      .where(eq(event.workspaceId, workspaceId))
      .orderBy(event.seq);
    expect(events.map((row) => row.kind)).toEqual(["team.changed", "workspace.changed"]);
  }
});
