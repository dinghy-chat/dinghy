import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, test, vi } from "vitest";
import { startE2EServer } from "./e2e-server.ts";
import { DATABASE_URL } from "./env.ts";

test("failed server setup drops its database and removes the bundles", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "dinghy-setup-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  vi.stubEnv("TMPDIR", directory);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  let name: string | undefined;
  await expect(
    startE2EServer(
      {},
      {
        async cloud({ owner }) {
          const result = await owner.$client.query<{ name: string }>(
            "select current_database() as name",
          );
          name = result.rows[0]?.name;
          throw new Error("Cannot configure the test server");
        },
      },
    ),
  ).rejects.toThrow("Cannot configure the test server");
  expect(name).toMatch(/^dinghy_test_/);
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  onTestFinished(() => admin.end());
  expect((await admin.query("select 1 from pg_database where datname = $1", [name])).rows).toEqual(
    [],
  );
  expect(await readdir(directory)).toEqual([]);
}, 30_000);
