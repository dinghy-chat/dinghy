import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { migrationsBefore } from "../test/migrations.ts";
import { pgDumpWorks } from "../test/pg-dump.ts";
import { runCli } from "../test/run-cli.ts";

// Needs a pg_dump that can dump the test server, which CI's runner does not have.
const dumpTest = test.skipIf(!pgDumpWorks);

let database: TestDatabase;
let server: http.Server;
let heartbeat: string;
let directory: string;
const pings: string[] = [];

async function chat(
  command: string,
  env: Record<string, string>,
  target = database,
  ...args: string[]
) {
  const { code, stdout, stderr } = await runCli([command, ...args], {
    ADMIN_DATABASE_URL: target.adminUrl(),
    STORAGE_DIR: join(directory, "images"),
    ...env,
  });
  return { code, out: stdout + stderr };
}

beforeAll(async () => {
  database = await createTestDatabase();
  directory = await mkdtemp(join(tmpdir(), "dinghy-backup-command-"));
  server = http.createServer((request, response) => {
    pings.push(`${request.method} ${request.url}`);
    response.end("OK");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  heartbeat = `http://127.0.0.1:${port}/heartbeat/backup/a-secret-token`;
}, 30_000);

afterAll(async () => {
  server.close();
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

dumpTest("a backup that succeeds pings the heartbeat, without printing its address", async () => {
  pings.length = 0;
  const { code, out } = await chat("backup", {
    BACKUP_DIR: join(directory, "ok"),
    BACKUP_HEARTBEAT_URL: heartbeat,
  });
  expect(code).toBe(0);
  expect(pings).toEqual(["POST /heartbeat/backup/a-secret-token"]);
  expect(out).toContain("Pinged the backup heartbeat.");
  expect(out).not.toContain("a-secret-token");
  expect((await readdir(join(directory, "ok"))).some((name) => name.endsWith(".tar"))).toBe(true);
});

test("a backup that fails does not ping, so the heartbeat's silence raises the alert", async () => {
  pings.length = 0;
  // No pg_dump on the path, so the dump fails.
  const { code, out } = await chat("backup", {
    BACKUP_DIR: join(directory, "failed"),
    BACKUP_HEARTBEAT_URL: heartbeat,
    PATH: "/nonexistent",
  });
  expect(code).toBe(1);
  expect(out).toContain("spawn pg_dump ENOENT");
  expect(pings).toEqual([]);
});

dumpTest(
  "a heartbeat that does not answer leaves the backup a success, with a warning",
  async () => {
    const { code, out } = await chat("backup", {
      BACKUP_DIR: join(directory, "unreachable"),
      // Nothing listens on port 1.
      BACKUP_HEARTBEAT_URL: "http://127.0.0.1:1/heartbeat",
    });
    expect(code).toBe(0);
    expect(out).toContain("The backup heartbeat did not answer");
  },
);

dumpTest("with no heartbeat set, a backup pings nothing", async () => {
  pings.length = 0;
  const { code } = await chat("backup", { BACKUP_DIR: join(directory, "none") });
  expect(code).toBe(0);
  expect(pings).toEqual([]);
});

dumpTest(
  "a failed image replacement puts the original secrets back",
  async () => {
    const root = join(directory, "restore");
    const secrets = join(root, "secrets");
    const images = join(root, "images");
    const env = { BACKUP_DIR: root, APP_SECRETS_DIR: secrets, STORAGE_DIR: images };
    await mkdir(secrets, { recursive: true });
    await mkdir(images);
    await writeFile(join(secrets, "auth_secret"), "backup");
    await writeFile(join(secrets, "vapid_subject"), "new");
    await writeFile(join(images, "blocked"), "backup image");
    const backup = await chat("backup", env);
    expect(backup.code, backup.out).toBe(0);
    const archive = (await readdir(root)).find((name) => name.endsWith(".tar"));
    if (!archive) throw new Error("Missing backup");
    await writeFile(join(secrets, "auth_secret"), "original");
    await rm(join(secrets, "vapid_subject"));
    await rm(join(images, "blocked"));
    await mkdir(join(images, "blocked"));
    const result = await chat("restore", env, database, join(root, archive));
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain("blocked");
    expect(await readdir(secrets)).toEqual(["auth_secret"]);
    expect(await readFile(join(secrets, "auth_secret"), "utf8")).toBe("original");
    expect(await readdir(images)).toEqual(["blocked"]);
  },
  30_000,
);

dumpTest(
  "chat migrate names the backup it takes, which is the way back to the previous release",
  async () => {
    const upgraded = await createTestDatabase({ empty: true });
    try {
      const first = await chat("migrate", { MIGRATIONS_DIR: await migrationsBefore() }, upgraded);
      expect(first.code).toBe(0);
      const { code, out } = await chat(
        "migrate",
        { BACKUP_DIR: join(directory, "upgrade") },
        upgraded,
      );
      expect(code).toBe(0);
      const named = /Backed up to (\S+) before migrating/.exec(out)?.[1];
      expect(await readdir(join(directory, "upgrade"))).toContain(named?.split("/").at(-1));
      expect(out).toContain('"Going back" in docs/self-hosting.md');
    } finally {
      await upgraded.drop();
    }
  },
  // Two CLI runs, every migration and a pg_dump take longer than the default under a full run.
  30_000,
);
