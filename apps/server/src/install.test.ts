import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { loadConfig, nativePushFromConfig, smtpFromConfig } from "./config.ts";
import { operator, telemetry, workspace, workspaceMember } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { runInit, widgetSnippet } from "./install.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

async function newRoot() {
  const root = await mkdtemp(join(tmpdir(), "dinghy-init-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function initializedRoot() {
  const root = await newRoot();
  await runInit(root);
  return root;
}

const read = (root: string, ...path: string[]) => readFile(join(root, ...path), "utf8");

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const folder of ["postgres", "migrate", "app", "valkey"]) {
    for (const name of await readdir(join(root, folder))) {
      files[`${folder}/${name}`] = await read(root, folder, name);
    }
  }
  return files;
}

describe("chat init", () => {
  test("each service gets only the secrets it needs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const root = await initializedRoot();
    expect((await readdir(join(root, "postgres"))).sort()).toEqual(["password"]);
    expect((await readdir(join(root, "app"))).sort()).toEqual([
      "auth_secret",
      "database_url",
      "valkey_url",
      "worker_database_url",
    ]);
    expect((await readdir(join(root, "valkey"))).sort()).toEqual(["valkey.conf"]);
    expect((await readdir(join(root, "migrate"))).sort()).toEqual([
      "admin_database_url",
      "admin_password",
      "app",
      "backup",
      "migrator",
      "valkey",
      "worker",
    ]);
    const app = await read(root, "app", "database_url");
    expect(app).toContain("dinghy_app:");
    expect(app).not.toContain(await read(root, "migrate", "admin_password"));
    expect(app).not.toContain(await read(root, "migrate", "backup"));
  });

  test("the logins agree with each other, and every secret is different and long", async () => {
    const root = await initializedRoot();
    const admin = await read(root, "migrate", "admin_password");
    expect(await read(root, "postgres", "password")).toBe(admin);
    expect(await read(root, "migrate", "admin_database_url")).toContain(`postgres:${admin}@`);
    expect(await read(root, "app", "database_url")).toContain(await read(root, "migrate", "app"));
    expect(await read(root, "app", "worker_database_url")).toContain(
      await read(root, "migrate", "worker"),
    );
    const secrets = [
      admin,
      await read(root, "migrate", "app"),
      await read(root, "migrate", "worker"),
      await read(root, "migrate", "migrator"),
      await read(root, "migrate", "backup"),
      await read(root, "app", "auth_secret"),
      await read(root, "migrate", "valkey"),
    ];
    expect(new Set(secrets).size).toBe(secrets.length);
    for (const secret of secrets) expect(secret.length).toBeGreaterThanOrEqual(32);
  });

  test("a second run changes nothing, and two installs share nothing", async () => {
    const root = await initializedRoot();
    const first = await snapshot(root);
    await runInit(root);
    expect(await snapshot(root)).toEqual(first);
    const other = await initializedRoot();
    const second = await snapshot(other);
    for (const [file, value] of Object.entries(first)) {
      expect(second[file]).toBeDefined();
      expect(second[file]).not.toBe(value);
    }
  });

  test("a run after a crash fills in only what is missing", async () => {
    const root = await initializedRoot();
    const first = await snapshot(root);
    await rm(join(root, "app", "auth_secret"), { force: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runInit(root);
    expect(log).toHaveBeenLastCalledWith("The secrets are ready.");
    const second = await snapshot(root);
    const secret = second["app/auth_secret"];
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect(secret).not.toBe(first["app/auth_secret"]);
    expect(second).toEqual({ ...first, "app/auth_secret": secret });
  });

  test("Valkey's copies follow its password, even if only some volumes were lost", async () => {
    const root = await initializedRoot();
    await rm(join(root, "migrate"), { recursive: true });
    await runInit(root);
    const password = await read(root, "migrate", "valkey");
    expect(await read(root, "valkey", "valkey.conf")).toBe(`requirepass ${password}\n`);
    expect(await read(root, "app", "valkey_url")).toBe(`redis://:${password}@valkey:6379`);
  });

  test("only the owner can read a secret", async () => {
    const root = await initializedRoot();
    expect((await stat(join(root, "app", "auth_secret"))).mode & 0o077).toBe(0);
    expect((await stat(join(root, "migrate"))).mode & 0o077).toBe(0);
  });

  test("chat init and chat migrate load nothing of the app, as an upgrade waits for them", async () => {
    // Prints each module that Node loads.
    const hook = `data:text/javascript,${encodeURIComponent(`
      import { registerHooks } from "node:module";
      registerHooks({ load: (url, context, next) => (console.log(url), next(url, context)) });
    `)}`;
    const loadedBy = (command: string, env: Record<string, string>) => {
      const { stdout } = spawnSync(process.execPath, ["--import", hook, CLI, command], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ...env },
      });
      const own = /^file:.*\/(?:apps\/server\/src|ee)\/(.*)$/gm;
      return Array.from(stdout.matchAll(own), (match) => match[1]).sort();
    };
    expect(loadedBy("init", { INIT_DIR: await newRoot() })).toEqual([
      "cli-usage.ts",
      "cli.ts",
      "install.ts",
    ]);
    // With no settings it stops once it has loaded.
    expect(loadedBy("migrate", {})).toEqual([
      "archive.ts",
      "backup.ts",
      "cli-database.ts",
      "cli-usage.ts",
      "cli.ts",
      "db/migrate.ts",
      "db/roles.ts",
    ]);
  });
});

describe("the settings", () => {
  const base = {
    DATABASE_URL: "postgres://x@db/x",
    VALKEY_URL: "redis://valkey",
    AUTH_SECRET: "a".repeat(40),
  };

  test("an empty value means not set, as Compose passes an unset one", () => {
    const config = loadConfig({ ...base, SMTP_URL: "", METRICS_TOKEN: "", TRUSTED_PROXY_HOPS: "" });
    expect(config.SMTP_URL).toBeUndefined();
    expect(config.METRICS_TOKEN).toBeUndefined();
    expect(config.TRUSTED_PROXY_HOPS).toBe(0);
  });

  test("a mail server needs its scheme and a sender, so email cannot stay off without a word", () => {
    const url = "smtp://user:password@mail.example.com:587";
    expect(smtpFromConfig(loadConfig(base))).toBeUndefined();
    expect(() => loadConfig({ ...base, SMTP_URL: "mail.example.com:587" })).toThrow(/smtp:\/\//);
    expect(() => smtpFromConfig(loadConfig({ ...base, SMTP_URL: url }))).toThrow(/MAIL_FROM/);
    expect(
      smtpFromConfig(loadConfig({ ...base, SMTP_URL: url, MAIL_FROM: "chat@example.com" })),
    ).toEqual({ url, from: "chat@example.com" });
  });

  test("a sender that no email could have is refused at the start", () => {
    const from = (MAIL_FROM: string) =>
      smtpFromConfig(loadConfig({ ...base, SMTP_URL: "smtp://mail.example.com", MAIL_FROM }))?.from;
    for (const good of ["Acme, Inc. <a@example.com>", '"Acme @ Work" <a@example.com>']) {
      expect(from(good)).toBe(good);
    }
    for (const bad of ["Acme", "a@example.com Acme", "Acme @ Work <a@example.com>"]) {
      expect(() => from(bad)).toThrow("MAIL_FROM is not an address");
    }
  });

  test("the public address comes from the domain, and otherwise is this machine", () => {
    expect(loadConfig(base).PUBLIC_URL).toBe("http://localhost:3000");
    // The published port and the address the app gives out must agree.
    expect(loadConfig({ ...base, DINGHY_PORT: "8080" }).PUBLIC_URL).toBe("http://localhost:8080");
    expect(loadConfig({ ...base, CHAT_DOMAIN: "chat.example.com" }).PUBLIC_URL).toBe(
      "https://chat.example.com",
    );
    expect(
      loadConfig({ ...base, CHAT_DOMAIN: "a.example.com", PUBLIC_URL: "https://b.example.com" })
        .PUBLIC_URL,
    ).toBe("https://b.example.com");
  });

  test("secrets come from files, and a value in the environment wins", async () => {
    const directory = await newRoot();
    await writeFile(join(directory, "database_url"), "postgres://file@db/x\n");
    await writeFile(join(directory, "auth_secret"), "b".repeat(40));
    await writeFile(join(directory, "valkey_url"), "redis://:pw@valkey:6379\n");
    const fromFile = loadConfig({ DINGHY_SECRETS_DIR: directory });
    expect(fromFile.DATABASE_URL).toBe("postgres://file@db/x");
    expect(fromFile.VALKEY_URL).toBe("redis://:pw@valkey:6379");
    expect(fromFile.AUTH_SECRET).toBe("b".repeat(40));
    expect(fromFile.WORKER_DATABASE_URL).toBeUndefined();
    const fromEnv = loadConfig({
      VALKEY_URL: "redis://v",
      DINGHY_SECRETS_DIR: directory,
      DATABASE_URL: "postgres://env@db/x",
    });
    expect(fromEnv.DATABASE_URL).toBe("postgres://env@db/x");
  });

  test("native push providers are optional, and each provider needs all of its settings", () => {
    expect(nativePushFromConfig(loadConfig(base))).toEqual({
      apns: undefined,
      fcm: undefined,
    });
    expect(() => nativePushFromConfig(loadConfig({ ...base, APNS_TEAM_ID: "team" }))).toThrow(
      /APNS_TEAM_ID/,
    );
    expect(() => nativePushFromConfig(loadConfig({ ...base, FCM_PROJECT_ID: "project" }))).toThrow(
      /FCM_PROJECT_ID/,
    );

    const config = nativePushFromConfig(
      loadConfig({
        ...base,
        APNS_TEAM_ID: "team",
        APNS_KEY_ID: "key",
        APNS_PRIVATE_KEY: "private",
        APNS_BUNDLE_ID: "chat.dinghy.operator",
        APNS_ENVIRONMENT: "sandbox",
        FCM_PROJECT_ID: "project",
        FCM_CLIENT_EMAIL: "push@example.com",
        FCM_PRIVATE_KEY: "private",
      }),
    );
    expect(config.apns).toMatchObject({
      teamId: "team",
      keyId: "key",
      bundleId: "chat.dinghy.operator",
      environment: "sandbox",
    });
    expect(config.fcm).toMatchObject({
      projectId: "project",
      clientEmail: "push@example.com",
    });
  });
});

describe("chat setup", () => {
  let database: TestDatabase;
  let owner: Database;
  beforeAll(async () => {
    database = await createTestDatabase();
    owner = database.connect("migrator").db;
  }, 30_000);
  afterAll(async () => {
    await database.drop();
  });

  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CLI, "setup", ...args], {
      encoding: "utf8",
      input: "",
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: database.url("app"),
        VALKEY_URL,
        AUTH_SECRET,
        PUBLIC_URL,
        ...env,
      },
    });
  const flags = (email: string, origin = "https://www.example.com") => [
    "--email",
    email,
    "--name",
    "Owner",
    "--workspace",
    "Acme",
    "--origin",
    origin,
  ];

  test("with no terminal, a missing answer stops it, and nothing is created", async () => {
    const result = run(["--email", "owner@example.com"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--name");
    expect(await owner.select().from(operator)).toEqual([]);
  });

  test.each([
    ["a flag with no value", ["--name", "--email", "owner@example.com"]],
    ["an unknown flag", ["--orgin", "https://www.example.com"]],
  ])("%s stops it with a reason, and nothing is created", async (_what, args) => {
    const result = run(args);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/--name|--orgin/);
    expect(await owner.select().from(operator)).toEqual([]);
  });

  test.each([
    ["The email", "not-an-email", "https://www.example.com"],
    ["The website's address", "owner@example.com", "not a site"],
    ["The website's address", "owner@example.com", "ftp://example.com"],
  ])("%s, when wrong, is named, and nothing is created", async (what, email, origin) => {
    const result = run(flags(email, origin));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Nothing was created");
    expect(result.stderr).toContain(
      `${what} is not valid: ${what === "The email" ? email : origin}`,
    );
    expect(result.stderr.match(/is not valid/g)).toHaveLength(1);
    expect(await owner.select().from(operator)).toEqual([]);
    expect(await owner.select().from(workspace)).toEqual([]);
  });

  test("it creates an owner and a workspace, with the push keys, and runs once", async () => {
    const secrets = await newRoot();
    const email = `Owner-${randomUUID()}@Example.com`;
    // As people type it: with no scheme, and with the page they copied it from.
    const result = run(flags(email, "www.example.com/pricing"), { DINGHY_SECRETS_DIR: secrets });
    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/password/i);
    expect(result.stdout).toContain(`${new URL(PUBLIC_URL).origin}/link?for=sign-in&token=`);
    expect(result.stdout).toContain("It works once, for the next 15 minutes");
    expect(result.stdout).toContain(
      `docker compose exec app chat sign-in-link ${email.toLowerCase()}`,
    );
    expect(result.stdout).toContain("The chat works on https://www.example.com.");
    expect(result.stdout).toContain(`${new URL(PUBLIC_URL).origin}/widget/loader.js`);
    expect(result.stdout).toContain("docker compose restart app");
    // No mail server here, so it says what that means.
    expect(result.stdout).toContain("no mail server");
    expect(result.stdout).toContain("Daily usage reports: on");
    expect(await owner.select().from(telemetry)).toMatchObject([{ enabled: true }]);

    const [row] = await owner
      .select()
      .from(operator)
      .where(eq(operator.email, email.toLowerCase()));
    if (row === undefined) throw new Error("No operator");
    const members = await owner
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.operatorId, row.id));
    expect(members.map((member) => member.role)).toEqual(["owner"]);
    const [space] = await owner.select().from(workspace);
    expect(space?.allowedOrigins).toEqual(["https://www.example.com"]);
    expect(result.stdout).toContain(`data-key="${space?.publicKey}"`);

    expect((await readFile(join(secrets, "vapid_public_key"), "utf8")).length).toBeGreaterThan(40);
    expect(await readFile(join(secrets, "vapid_subject"), "utf8")).toBe(
      `mailto:${email.toLowerCase()}`,
    );
    expect((await stat(join(secrets, "vapid_private_key"))).mode & 0o077).toBe(0);

    const again = run(flags("second@example.com"), { DINGHY_SECRETS_DIR: secrets });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("already set up");
    expect(await owner.select().from(workspace)).toHaveLength(1);
  }, 30_000);
});

test("the snippet names the server and the key", () => {
  expect(widgetSnippet("https://chat.example.com", "wk_abc")).toBe(
    '<script src="https://chat.example.com/widget/loader.js" data-key="wk_abc" async></script>',
  );
});
