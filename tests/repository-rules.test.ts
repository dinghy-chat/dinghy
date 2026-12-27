import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const tracked = (...patterns: string[]) =>
  execFileSync("git", ["ls-files", "-z", "--", ...patterns], { encoding: "utf8" })
    .split("\0")
    .filter((file) => file !== "" && existsSync(file));

/** Each line that matches, as `path:line: text`, or as `path:line` when `quote` is false. */
const matches = (files: string[], pattern: RegExp, quote = true) =>
  files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        pattern.test(line) ? [`${file}:${index + 1}${quote ? `: ${line.trim()}` : ""}`] : [],
      ),
  );

const SOURCE = ["*.ts", "*.tsx", "*.js", "*.mjs"];
const SERVER = ["apps/server", "ee", "packages"];
const MANIFESTS = tracked("package.json", "*/package.json");

test("Bun is the only package manager, with one lockfile", () => {
  expect(tracked("bun.lock", "*/bun.lock")).toEqual(["bun.lock"]);
  expect(tracked("*package-lock.json", "*yarn.lock", "*pnpm-lock.yaml", "*bun.lockb")).toEqual([]);
  expect(JSON.parse(readFileSync("package.json", "utf8")).packageManager).toMatch(/^bun@/);
});

test("live events go through Valkey and the event table, never LISTEN/NOTIFY", () => {
  const notification = /\b(?:(?:un)?listen|notify)\s+["\w*]|\bpg_notify\s*\(/i;
  const files = tracked(
    ...SERVER.flatMap((dir) => [...SOURCE, "*.sql"].map((ext) => `${dir}/*${ext}`)),
  );
  const offenders = files.filter((file) => {
    const source = readFileSync(file, "utf8");
    // Ordinary JS names and prose can also say "listen" or "notify".
    if (file.endsWith(".sql")) return notification.test(source);
    return [...source.matchAll(/\bsql(?:<[^>`]+>)?\s*`[^`]*`/g)].some(([sql]) =>
      notification.test(sql),
    );
  });
  expect(offenders).toEqual([]);
});

test("the server saves data in Postgres only, so instances can share it", () => {
  const sqlite = /sqlite/i;
  const serverManifests = MANIFESTS.filter((file) => !file.startsWith("apps/mobile/"));
  expect(matches(serverManifests, sqlite)).toEqual([]);
  expect(
    matches(tracked(...SERVER.flatMap((dir) => SOURCE.map((ext) => `${dir}/*${ext}`))), sqlite),
  ).toEqual([]);
});

test("tests run against the real Postgres and Valkey: only the mobile app mocks modules", () => {
  const tests = tracked(
    "*.test.ts",
    "*.test.tsx",
    "*.spec.ts",
    "*.spec.tsx",
    ...SOURCE.flatMap((ext) => [`tests/${ext}`, `*/test/${ext}`, `*/tests/${ext}`]),
  ).filter((file) => !file.startsWith("apps/mobile/"));
  expect(matches(tests, /\bvi\.(?:mock|doMock)\(/)).toEqual([]);
});

test("a TODO or FIXME names its issue, such as TODO(#123)", () => {
  const files = tracked(...SOURCE, "*.css", "*.sh", "*.yml", "*.yaml").filter(
    (file) => file !== "tests/repository-rules.test.ts",
  );
  expect(matches(files, /\b(?:TODO|FIXME|XXX)\b(?!\(#\d+\))/)).toEqual([]);
});

test("no secret has a default or an example value", () => {
  const name = "[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY|API_KEY)[A-Z0-9_]*";
  const credentials = "[\"']?[a-z][a-z0-9+.-]*://[^/?#@\\s$]+@";
  const example = new RegExp(`^(?:# *)?(?:${name}=.|[A-Z0-9_]+=${credentials})`);
  expect(matches(["settings.example"], example, false)).toEqual([]);
  const defaulted = new RegExp(`\\$\\{(?:${name}:?-[^}]|[A-Z0-9_]+:?-${credentials})`);
  expect(matches(tracked("compose.yaml", "Dockerfile", "install.sh"), defaulted, false)).toEqual(
    [],
  );
});

test("the widget has no runtime dependency", () => {
  const widget = JSON.parse(readFileSync("packages/widget/package.json", "utf8"));
  expect(widget.dependencies ?? {}).toEqual({});
});

test("the maintainers' private notes stay out of this repository", () => {
  expect(tracked("CLAUDE.local.md", "docs/plans", "ops")).toEqual([]);
});
