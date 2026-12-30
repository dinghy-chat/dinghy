import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { runCli } from "../test/run-cli.ts";
import { fakeSmtp } from "../test/smtp.ts";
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
])(
  "setup refuses blank names (%j, %j)",
  async (name, workspace) => {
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
  },
  // The first command compiles the whole app, which takes over 5 seconds on a busy CI machine.
  30_000,
);

test("suspension allows time for open chats to close when the signal cannot reach Valkey", async () => {
  const space = await createWorkspace(database.connect("app").db, "Suspend", []);
  const result = await runCli(["suspend", space.id], {
    ADMIN_DATABASE_URL: database.adminUrl(),
    VALKEY_URL: "redis://127.0.0.1:1",
  });
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toContain("15 minutes");
});

describe("chat test-email", () => {
  const testEmail = (env: NodeJS.ProcessEnv) =>
    runCli(["test-email", "owner@example.com"], {
      // Nothing listens there, because a test email needs no database.
      DATABASE_URL: "postgres://x@127.0.0.1:1/x",
      VALKEY_URL: "redis://127.0.0.1:1",
      AUTH_SECRET,
      PUBLIC_URL,
      ...env,
    });
  const MAIL_FROM = "Dinghy <chat@example.com>";

  test("sends one email with the server's settings", async () => {
    const smtp = await fakeSmtp();
    const result = await testEmail({ SMTP_URL: smtp.url, MAIL_FROM });
    smtp.close();
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("took the email to owner@example.com");
    expect(smtp.received).toHaveLength(1);
    expect(smtp.received[0]).toContain("Subject: A test email from Dinghy");
  });

  test("prints what the mail server refused", async () => {
    const smtp = await fakeSmtp({ endOfMessage: "554 5.7.1 sender not allowed" });
    const result = await testEmail({ SMTP_URL: smtp.url, MAIL_FROM });
    smtp.close();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("No email was sent.");
    expect(result.stderr).toContain("554 5.7.1 sender not allowed");
  });

  test.each([
    ["no mail server", {}, "Set SMTP_URL and MAIL_FROM"],
    ["no sender", { SMTP_URL: "smtp://mail.example.com" }, "Set MAIL_FROM"],
    ["no scheme", { SMTP_URL: "mail.example.com:587", MAIL_FROM }, "at SMTP_URL"],
  ])("with %s, it names the setting", async (_what, env, message) => {
    const result = await testEmail(env);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(message);
    // A sentence for the owner, not a stack.
    expect(result.stderr).not.toContain("    at ");
  });
});
