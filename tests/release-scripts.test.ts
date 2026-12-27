import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

test("the upgrade check fails when Git cannot list releases", () => {
  const result = spawnSync("bash", ["scripts/previous-releases.sh"], {
    env: { ...process.env, GIT_DIR: resolve("package.json") },
    encoding: "utf8",
  });
  expect(result.status).toBe(128);
  expect(result.stdout).toBe("");
});

test.each(["01.2.3", "0.09.0", "1.0.00"])(
  "release preparation rejects %s before editing the changelog",
  (version) => {
    const cwd = mkdtempSync(join(tmpdir(), "dinghy-release-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "package.json"), '{"version":"0.8.0"}');
    const changelog = "## [Unreleased]\n\n### Fixed\n\n- A fix.\n";
    writeFileSync(join(cwd, "CHANGELOG.md"), changelog);

    const result = spawnSync("bash", [resolve("scripts/release-prepare.sh"), version], {
      cwd,
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(`${version} is not a version`);
    expect(readFileSync(join(cwd, "CHANGELOG.md"), "utf8")).toBe(changelog);
  },
);
