import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildOperator } from "./build.ts";

test("the build minifies the stylesheet and keeps log and notification summary rules", async () => {
  const outdir = await mkdtemp(join(tmpdir(), "dinghy-operator-build-"));
  try {
    await buildOperator(join(outdir, "assets"));
    const entry = new URL("./public/app.css", import.meta.url);
    const source = await readFile(entry, "utf8");
    // The bundle includes the page styles that app.css imports.
    const imports = await Promise.all(
      Array.from(source.matchAll(/^@import "([^"]+)";/gm), ([, path = ""]) =>
        readFile(new URL(path, entry), "utf8"),
      ),
    );
    const sourceLength = source.length + imports.join("").length;
    const built = await readFile(join(outdir, "assets", "app.css"), "utf8");
    expect(built).not.toContain("/*");
    expect(built.length).toBeLessThan(sourceLength * 0.8);
    expect(built).toContain(".log{");
    expect(built).toContain(".notification-summary{");
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
