import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import pg from "pg";
import { expect, test } from "vitest";
import "../src/app.ts";
import { workspace, workspaceMember } from "../src/db/schema.ts";
import { withWorkspace } from "../src/db/tenant.ts";
import { createWorkspace } from "../src/workspaces.ts";
import { createTestDatabase } from "../test/database.ts";
import { addOperator } from "../test/operators.ts";
import { devOwnerCommand, devWidgetKey, removeEarlierDemo } from "./dev-workspace.ts";

test("a fresh checkout cannot erase another checkout's demo, even with the same owner, name and site", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  await database.migrate();
  const owner = database.connect("migrator").db;
  const app = database.connect("app").db;
  const directory = await mkdtemp(join(tmpdir(), "dinghy-seed-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "seed-workspace");
  const demo = await createWorkspace(app, "Acme", ["https://acme.example"]);
  await addOperator({ owner, workspaceId: demo.id, email: "anna@acme.example" });
  const deletedAt = async () =>
    (
      await withWorkspace(app, demo.id, (tx) =>
        tx
          .select({ deletedAt: workspace.deletedAt })
          .from(workspace)
          .where(eq(workspace.id, demo.id)),
      )
    )[0]?.deletedAt;
  await removeEarlierDemo(app, file);
  expect(await deletedAt()).toBeNull();
  await writeFile(file, `${demo.id}\n`);
  await removeEarlierDemo(app, file);
  expect(await deletedAt()).toBeInstanceOf(Date);
});

test("development signs in the intended owner and serves only an available widget", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  await database.migrate();
  const owner = database.connect("migrator").db;
  const admin = new pg.Client({ connectionString: database.adminUrl() });
  await admin.connect();
  onTestFinished(() => admin.end());
  const email = "owner@example.com";
  expect(await devOwnerCommand(admin, email)).toBe("setup");
  await addOperator({ owner });
  expect(await devOwnerCommand(admin, email)).toBe("create-operator");
  const old = await createWorkspace(owner, "Old", []);
  const { id: operatorId } = await addOperator({ owner, email, workspaceId: old.id });
  expect(await devOwnerCommand(admin, email)).toBe("sign-in-link");
  await withWorkspace(owner, old.id, (tx) =>
    tx.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, old.id)),
  );
  await expect(devWidgetKey(admin, email)).rejects.toThrow("workspace");
  const current = await createWorkspace(owner, "Dev", []);
  await withWorkspace(owner, current.id, (tx) =>
    tx.insert(workspaceMember).values({ workspaceId: current.id, operatorId, role: "owner" }),
  );
  expect(await devWidgetKey(admin, email)).toBe(current.publicKey);
});
