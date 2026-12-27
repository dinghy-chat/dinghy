import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { contentHash } from "../../../packages/widget/content-hash.ts";
import { staticFile, writeCompressed } from "./static-files.ts";

const JAVASCRIPT = "text/javascript; charset=utf-8";
const APP = "window.dinghy = window.dinghy || [];\n".repeat(50);

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "dinghy-static-files-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

test("a build's written forms are the ones the server would make, and it reads them", async () => {
  // Two names, because the server reads each path once.
  await writeFile(join(directory, "written.js"), APP);
  await writeCompressed(directory);
  await writeFile(join(directory, "plain.js"), APP);
  const written = await staticFile(join(directory, "written.js"), JAVASCRIPT);
  const plain = await staticFile(join(directory, "plain.js"), JAVASCRIPT);
  expect(plain).not.toBeNull();
  expect(written).toEqual(plain);
  const built = join(directory, `written.js.${contentHash(Buffer.from(APP))}`);
  expect(plain?.br).toEqual(new Uint8Array(await readFile(`${built}.br`)));
  expect(plain?.gzip).toEqual(new Uint8Array(await readFile(`${built}.gz`)));

  // Marked, to see that the server reads the form and does not make it again.
  const marked = new TextEncoder().encode("from the build");
  await writeFile(join(directory, "marked.js"), APP);
  await writeFile(join(directory, `marked.js.${contentHash(Buffer.from(APP))}.br`), marked);
  expect((await staticFile(join(directory, "marked.js"), JAVASCRIPT))?.br).toEqual(marked);
});

test("a file that changed after the build does not get the older forms", async () => {
  await writeFile(join(directory, "app.js"), "old\n".repeat(100));
  await writeCompressed(directory);
  await writeFile(join(directory, "app.js"), APP);
  await writeFile(join(directory, "new.js"), APP);
  expect(await staticFile(join(directory, "app.js"), JAVASCRIPT)).toEqual(
    await staticFile(join(directory, "new.js"), JAVASCRIPT),
  );
});

test("a form that does not save bytes is not sent, and an image gets none", async () => {
  await writeFile(join(directory, "tiny.svg"), "<svg/>");
  await writeFile(join(directory, "icon.png"), Buffer.alloc(1024));
  await writeCompressed(directory);
  const tiny = await staticFile(join(directory, "tiny.svg"), "image/svg+xml");
  expect(tiny).toMatchObject({ br: null, gzip: null });
  expect(await staticFile(join(directory, "icon.png"), "image/png")).toMatchObject({
    br: null,
    gzip: null,
  });
  expect((await readdir(directory)).filter((name) => name.startsWith("icon"))).toEqual([
    "icon.png",
  ]);
});
