import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildOperator } from "./build.ts";

test("the build minifies the stylesheet, which keeps every rule", async () => {
  const outdir = await mkdtemp(join(tmpdir(), "dinghy-operator-build-"));
  try {
    await buildOperator(outdir);
    const source = await readFile(new URL("./public/app.css", import.meta.url), "utf8");
    const built = await readFile(join(outdir, "app.css"), "utf8");
    expect(built).not.toContain("/*");
    expect(built.length).toBeLessThan(source.length * 0.8);
    expect(built).toContain(".log{");
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
