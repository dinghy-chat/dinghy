import { join } from "node:path";
import { LOCALES } from "../../../packages/widget/src/shared.ts";
import type { App } from "./app.ts";
import { sendStatic, staticFile, VERSIONED_CACHE } from "./static-files.ts";

const BUNDLES = ["loader.js", "page.js", "widget.js", "gull.js"];
// English is in the chat bundle. The chat fetches another language's texts from the host page, so
// they answer every origin, as the appearance does.
const TEXTS = LOCALES.filter((locale) => locale !== "en").map((locale) => `${locale}.json`);
const JAVASCRIPT = "text/javascript; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";

/** Serves the widget's files from a fixed list, so a request can never name another file. */
export function registerWidgetFiles(app: App, directory: string, operatorDirectory?: string): void {
  // The operator build supplies the optional artwork, which keeps its own license.
  const path = (file: string) => {
    const from = file === "gull.js" ? operatorDirectory : directory;
    return from === undefined ? undefined : join(from, file);
  };
  const type = (file: string) => (TEXTS.includes(file) ? JSON_TYPE : JAVASCRIPT);
  // Read and compressed at start, so the first visitor does not wait for it.
  for (const file of [...BUNDLES, ...TEXTS]) {
    const at = path(file);
    if (at !== undefined) void staticFile(at, type(file));
  }
  app.get("/widget/:file", async (c) => {
    const file = c.req.param("file");
    const isTexts = TEXTS.includes(file);
    if (!isTexts && !BUNDLES.includes(file)) return c.notFound();
    const at = path(file);
    if (at === undefined) return c.notFound();
    const contents = await staticFile(at, type(file));
    if (contents === null) return c.notFound();
    // The URLs stay the same in every site's script tag, so a browser checks back with the ETag.
    // The loader names the chat with its hash, which a browser keeps until a release changes it.
    // A loader cached from before the release names an old hash, which gets the short cache.
    const isVersioned = file === "widget.js" && c.req.query("v") === contents.hash;
    return sendStatic(c, contents, {
      "content-type": type(file),
      ...((isTexts || file === "gull.js") && { "access-control-allow-origin": "*" }),
      "cache-control": isVersioned ? VERSIONED_CACHE : "public, max-age=300",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
    });
  });
}
