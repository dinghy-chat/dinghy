import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const compose = (version: string, postgres = 18) =>
  `x-image: &image \${DINGHY_IMAGE:-ghcr.io/dinghy-chat/dinghy:${version}}\nPGDATA: /var/lib/postgresql/${postgres}/docker}\n`;

/** A clone at v1.0.0 of a repository with 3 later releases, and a docker that writes down its calls. */
function install() {
  const root = mkdtempSync(join(tmpdir(), "dinghy-upgrade-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const origin = join(root, "origin");
  const folder = join(root, "dinghy");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  mkdirSync(origin);
  mkdirSync(bin);
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd, encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git(origin, "init", "-q");
  copyFileSync(resolve("upgrade.sh"), join(origin, "upgrade.sh"));
  const release = (version: string, changelog: string, postgres?: number) => {
    writeFileSync(join(origin, "compose.yaml"), compose(version, postgres));
    writeFileSync(join(origin, "CHANGELOG.md"), changelog);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", version);
    git(origin, "tag", `v${version}`);
  };
  const first = "## [1.0.0] - 2026-01-01\n\n### Upgrading\n\n- An old step.\n";
  const second = `## [1.9.0] - 2026-01-02\n\n### Upgrading\n\n- Set MAIL_FROM.\n\n### Fixed\n\n- A fix.\n\n${first}`;
  release("1.0.0", first);
  release("1.9.0", second);
  release("1.10.0", `## [1.10.0] - 2026-01-03\n\n### Added\n\n- A thing.\n\n${second}`);
  git(root, "clone", "-q", "-b", "v1.0.0", origin, folder);
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\necho "$*" >> "${calls}"\ncase "$*" in\n*logs*--since*) echo "$BACKUP_LINE" ;;\nesac\ncase "$*" in\n"$FAIL"*) exit 1 ;;\nesac\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(calls, "");
  return {
    folder,
    git,
    release,
    version: () => git(folder, "describe", "--tags"),
    calls: () => readFileSync(calls, "utf8"),
    // In a session of its own, so that a developer's terminal cannot answer a question.
    run: (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, ["-e", RUN_DETACHED, join(folder, "upgrade.sh"), ...args], {
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          FAIL: "none",
          BACKUP_LINE: "The database is up to date.",
          ...env,
        },
      }),
  };
}
const RUN_DETACHED = `
  const child = require("node:child_process").spawn("bash", process.argv.slice(1), {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.on("close", (code) => process.exit(code ?? 1));`;

test("it moves to the newest release by number, and says how to go back", () => {
  const server = install();
  const result = server.run(["--yes"]);
  expect(result.status, result.stderr).toBe(0);
  expect(server.version()).toBe("v1.10.0");
  // What a release between needs, and nothing that this server already has.
  expect(result.stdout).toContain("1.9.0\n- Set MAIL_FROM.");
  expect(result.stdout).not.toMatch(/An old step|A fix|A thing/);
  expect(result.stdout).toContain("Dinghy runs 1.10.0. It ran 1.0.0 before.");
  expect(result.stdout).toContain("git switch --detach v1.0.0\n  docker compose up -d --wait");
  // The image comes before the restart, so the app stays up during the download.
  const calls = server.calls();
  expect(calls.indexOf("pull ghcr.io/dinghy-chat/dinghy:1.10.0")).toBeGreaterThan(-1);
  expect(calls.indexOf("compose up -d --wait")).toBeGreaterThan(calls.indexOf("pull "));
});

test("after a migration, going back restores the backup it took", () => {
  const server = install();
  const file = "/data/backups/dinghy-1.tar";
  const { stdout } = server.run(["--yes"], {
    BACKUP_LINE: `Backed up to ${file} before migrating. To go back, restore this file.`,
  });
  expect(stdout).toMatch(
    new RegExp(`stop app\\n.*switch --detach v1.0.0\\n.*chat restore ${file}\\n.*up -d --wait`),
  );
  expect(stdout).toContain("loses the messages");
});

test("with no terminal, a release that needs something waits for --yes", () => {
  const server = install();
  const result = server.run([]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("Set MAIL_FROM.");
  expect(result.stderr).toContain("Pass --yes");
  expect(server.version()).toBe("v1.0.0");
  expect(server.calls()).not.toMatch(/up|pull/);
});

test("a release with no image yet changes nothing", () => {
  const server = install();
  const result = server.run(["--yes"], { FAIL: "pull" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Nothing changed");
  expect(server.version()).toBe("v1.0.0");
  expect(server.calls()).not.toContain("compose up");
});

test("a release that does not start says so, and how to go back", () => {
  const server = install();
  const result = server.run(["--yes"], { FAIL: "compose up" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("1.10.0 did not start");
  expect(result.stdout).toContain("git switch --detach v1.0.0");
});

test("it takes a named release, and refuses an older one", () => {
  const server = install();
  expect(server.run(["v1.9.0", "--yes"]).status).toBe(0);
  expect(server.version()).toBe("v1.9.0");
  const older = server.run(["1.0.0"]);
  expect(older.status).toBe(1);
  expect(older.stderr).toContain("1.0.0 is older than 1.9.0");
  expect(server.version()).toBe("v1.9.0");
});

test("a changed compose.yaml stops it before Git touches the change", () => {
  const server = install();
  const file = join(server.folder, "compose.yaml");
  const mine = `${compose("1.0.0")}# mine\n`;
  writeFileSync(file, mine);
  const result = server.run(["--yes"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("compose.override.yaml");
  expect(readFileSync(file, "utf8")).toBe(mine);
});

test("a release that moves Postgres points to its own steps", () => {
  const server = install();
  server.release("2.0.0", "## [2.0.0] - 2026-01-04\n", 19);
  const result = server.run(["--yes"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("moves Postgres from 18 to 19");
  expect(server.version()).toBe("v1.0.0");
});
