import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { App } from "./app.ts";
import { sendStatic, staticFile } from "./static-files.ts";

const SHORT_CACHE = "public, max-age=300";
// A browser keeps a font for a year, so a changed font needs a new file name.
const LONG_CACHE = "public, max-age=31536000";
// The page names these with their hash in the query, so a new release changes the URL.
const VERSIONED_CACHE = "public, max-age=31536000, immutable";
const VERSIONED = ["app.js", "app.css"];

const ASSETS: Record<string, { type: string; cache: string }> = {
  "app.js": { type: "text/javascript; charset=utf-8", cache: SHORT_CACHE },
  "app.css": { type: "text/css; charset=utf-8", cache: SHORT_CACHE },
  "manifest.webmanifest": { type: "application/manifest+json", cache: SHORT_CACHE },
  "icon.svg": { type: "image/svg+xml", cache: SHORT_CACHE },
  // The Visitors page's map, drawn once from Natural Earth.
  "world.svg": { type: "image/svg+xml", cache: SHORT_CACHE },
  "icon-180.png": { type: "image/png", cache: SHORT_CACHE },
  "icon-192.png": { type: "image/png", cache: SHORT_CACHE },
  "icon-512.png": { type: "image/png", cache: SHORT_CACHE },
  "icon-maskable-512.png": { type: "image/png", cache: SHORT_CACHE },
  "fonts/gabarito-latin-wght-normal.woff2": { type: "font/woff2", cache: LONG_CACHE },
  "fonts/hanken-grotesk-latin-wght-normal.woff2": { type: "font/woff2", cache: LONG_CACHE },
};

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** Serves the operator app from a fixed list, so a request can never name another file. */
export function registerOperatorApp(
  app: App,
  directory: string,
  {
    billing = false,
    signup = false,
    uploadsOrigin,
    analyticsHost,
  }: {
    billing?: boolean;
    signup?: boolean;
    uploadsOrigin?: string | undefined;
    /** Dinghy Cloud's PostHog address. The app then loads PostHog's scripts and sends to it. */
    analyticsHost?: string | undefined;
  } = {},
): void {
  const images = uploadsOrigin === undefined ? "" : ` ${uploadsOrigin}`;
  // PostHog serves its scripts from a host next to the one that takes events.
  const assets =
    analyticsHost === undefined
      ? ""
      : ` ${new URL(analyticsHost.replace(".i.posthog.com", "-assets.i.posthog.com")).origin}`;
  const analytics = analyticsHost === undefined ? "" : ` ${new URL(analyticsHost).origin}${assets}`;
  // Replay's recorder compresses in a worker that it makes from a blob.
  const workers = analyticsHost === undefined ? "" : " blob:";
  const asset = (file: string) => {
    const type = ASSETS[file]?.type;
    return type === undefined ? Promise.resolve(null) : staticFile(join(directory, file), type);
  };
  // Read and compressed at start, so the first operator does not wait for it.
  for (const file of Object.keys(ASSETS)) void asset(file);
  // The page is never cached, so it carries each bundle's hash, and the bundles can be kept a year.
  const html = async () => {
    const page = await readFile(join(directory, "index.html"), "utf8").catch(() => null);
    if (page === null) return null;
    let versioned = page;
    for (const file of VERSIONED) {
      const hash = (await asset(file))?.hash;
      if (hash !== undefined)
        versioned = versioned.replace(`"/assets/${file}"`, `"/assets/${file}?v=${hash}"`);
    }
    return versioned;
  };
  let pageHtml: Promise<string | null> | undefined;
  const page = async () => {
    pageHtml ??= html();
    const contents = await pageHtml;
    if (contents === null) {
      // Looked for again on the next request, as a missing asset is.
      pageHtml = undefined;
      return null;
    }
    return new Response(contents, {
      headers: {
        ...SECURITY,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "content-security-policy": `default-src 'none'; script-src 'self'${assets}; style-src 'self'; font-src 'self'; img-src 'self' data:${images}; connect-src 'self'${images}${analytics}; manifest-src 'self'; worker-src 'self'${workers}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    });
  };
  // Signup and the payment's return page exist only on the cloud plan.
  const paths = [
    "/",
    "/invite",
    // The consent page an OAuth client sends the operator to.
    "/oauth/authorize",
    // The native app opens this page. The operator confirms before it gets a one-time code.
    "/operator/native-sign-in",
    // Every emailed link opens this page, whose button uses the link.
    "/link",
    // Settings and each of its pages. The app shows its first page for a name it does not know.
    "/settings",
    "/settings/:page",
    // The other views, one contact and one campaign, so a reload stays on the screen.
    "/contacts",
    "/contacts/:contact",
    "/visitors",
    "/analytics",
    "/campaigns",
    "/campaigns/:campaign",
    ...(signup ? ["/signup"] : []),
    ...(billing ? ["/billing/return"] : []),
  ];
  for (const path of paths) {
    app.get(path, async (c) => (await page()) ?? c.notFound());
  }
  // At the root, because a service worker controls only the paths below its own.
  app.get("/sw.js", async (c) => {
    const contents = await readFile(join(directory, "sw.js"), "utf8").catch(() => null);
    if (contents === null) return c.notFound();
    return c.body(contents, 200, {
      ...SECURITY,
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
    });
  });
  app.get("/assets/*", async (c) => {
    const file = c.req.path.slice("/assets/".length);
    const known = ASSETS[file];
    if (known === undefined) return c.notFound();
    const contents = await asset(file);
    if (contents === null) return c.notFound();
    // A stale hash gets the short cache, so a page from the last release cannot pin today's bundle.
    const isVersioned = VERSIONED.includes(file) && c.req.query("v") === contents.hash;
    return sendStatic(c, contents, {
      ...SECURITY,
      "content-type": known.type,
      "cache-control": isVersioned ? VERSIONED_CACHE : known.cache,
    });
  });
}
