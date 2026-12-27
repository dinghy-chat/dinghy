import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("@playwright/test", () => ({}));
const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  vi.doUnmock("node:child_process");
  vi.resetModules();
});

test.each(["ios", "android"])(
  "a failed %s install clears the screenshot status bar",
  async (platform) => {
    const run = vi.fn((_command: string, args: string[]) => {
      if (args.includes("install")) throw new Error("install failed");
      if (args.includes("list"))
        return JSON.stringify({ devices: { ios: [{ name: "phone", udid: "id" }] } });
      return "";
    });
    vi.doMock("node:child_process", () => ({ execFileSync: run }));
    process.argv = [
      "node",
      "screenshots",
      "capture",
      "--platform",
      platform,
      "--device",
      "phone",
      "--app",
      "app",
      "--apk",
      "apk",
      "--code",
      "test",
    ];
    await expect(import("./scripts/store-screenshots.ts")).rejects.toThrow("install failed");
    const calls = run.mock.calls.map(([, args]) => args);
    expect(calls.some((args) => args.includes(platform === "ios" ? "override" : "enter"))).toBe(
      true,
    );
    expect(calls.at(-1)?.slice(-2)).toEqual(
      platform === "ios" ? ["id", "clear"] : ["command", "exit"],
    );
  },
);

test("the artwork renderer writes a PNG when the checkout path contains spaces", () => {
  const root = mkdtempSync(join(tmpdir(), "Dinghy art "));
  try {
    for (const file of [
      "mobile/scripts/render-analytics-leap.ts",
      "mobile/src/analytics-leap.ts",
      "operator/src/pixel.ts",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(join(import.meta.dirname, "..", file), join(root, file));
    }
    mkdirSync(join(root, "mobile/assets"));
    execFileSync(process.execPath, [join(root, "mobile/scripts/render-analytics-leap.ts")]);
    const dimensions = (path: string) => readFileSync(path).subarray(0, 24);
    expect(dimensions(join(root, "mobile/assets/analytics-leap.png"))).toEqual(
      dimensions(join(import.meta.dirname, "assets/analytics-leap.png")),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
