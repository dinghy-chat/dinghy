import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { runCli } from "../test/run-cli.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test.each([
  ["   ", "Acme"],
  ["Jane", "   "],
])("setup refuses blank names (%j, %j)", async (name, workspace) => {
  const result = await runCli(
    [
      "setup",
      "--email",
      "owner@example.com",
      "--name",
      name,
      "--workspace",
      workspace,
      "--origin",
      "https://example.com",
    ],
    { DATABASE_URL: database.url("app"), AUTH_SECRET, PUBLIC_URL, VALKEY_URL },
  );
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("Nothing was created");
});

test("suspension allows time for open chats to close when the signal cannot reach Valkey", async () => {
  const space = await createWorkspace(database.connect("app").db, "Suspend", []);
  const result = await runCli(["suspend", space.id], {
    ADMIN_DATABASE_URL: database.adminUrl(),
    VALKEY_URL: "redis://127.0.0.1:1",
  });
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toContain("15 minutes");
});
