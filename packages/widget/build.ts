import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BuildOptions, build, type Plugin, transform } from "esbuild";
import { contentHash } from "./content-hash.ts";
import type { Locale } from "./src/shared.ts";
import type { Texts } from "./src/text.ts";
import { de } from "./src/texts/de.ts";
import { es } from "./src/texts/es.ts";
import { fr } from "./src/texts/fr.ts";
import { pt } from "./src/texts/pt.ts";

const source = (file: string) => fileURLToPath(new URL(`./src/${file}`, import.meta.url));

// The loader's floor: adoptedStyleSheets and a constructable CSSStyleSheet. Older browsers never
// run the chat, so lowering syntax below these versions only adds bytes.
const target = ["chrome111", "safari16.4", "firefox111"];

const options: BuildOptions = {
  bundle: true,
  minify: true,
  format: "iife",
  target,
  logLevel: "silent",
};

/** The panel's CSS is in a template string, which esbuild leaves as it is. This minifies it. */
const minifyPanelCss: Plugin = {
  name: "minify-panel-css",
  setup({ onLoad }) {
    onLoad({ filter: /panel\.tsx$/ }, async ({ path }) => {
      const code = await readFile(path, "utf8");
      const css = code.match(/(?<=CSS = `)[^`]+/)?.[0];
      if (css === undefined) throw new Error("panel.tsx has no CSS template");
      // The CSS parser keeps a word it does not know, so a word holds the place of each value.
      const words = css.replace(/\$\{(\w+)\}/g, "_$1_");
      const small = await transform(words, {
        loader: "css",
        minify: true,
        target,
        logLevel: "silent",
      });
      const values = small.code.replace(/_([A-Z]+)_/g, (_, name) => `$\{${name}}`);
      return { loader: "tsx", contents: code.replace(css, () => values) };
    });
  },
};

// Calls to h() take fewer bytes than the calls to the JSX runtime that tsconfig.json asks for.
const tsconfigRaw = {
  compilerOptions: { jsx: "react", jsxFactory: "h", jsxFragmentFactory: "Fragment" },
} as const;

// The chat bundles Preact, whose MIT license asks for its notice in every copy. Preact's files carry
// no legal comment for esbuild to keep. The loader bundles no library, and it has no bytes to spare.
const NOTICE =
  "/*! Dinghy widget, MIT. Includes Preact, MIT, (c) Jason Miller: https://github.com/preactjs/preact/blob/main/LICENSE */";

/** Each language but English, which the chat bundle holds, as the file the chat loads. */
const TEXTS: Record<Exclude<Locale, "en">, Texts> = { fr, es, de, pt };

/**
 * Bundles the loader and the chat, and writes each language's texts as JSON. With no directory, it
 * returns the files in memory. The chat comes first: the loader names it by its hash.
 */
export async function buildWidget(outdir?: string): Promise<Record<string, Uint8Array>> {
  const inMemory = { write: false, outdir: "out" };
  const chat = await build({
    ...options,
    ...inMemory,
    tsconfigRaw,
    inject: [source("jsx.ts")],
    plugins: [minifyPanelCss],
    entryPoints: { widget: source("chat.tsx") },
    banner: { js: NOTICE },
  });
  const chatBytes = chat.outputFiles?.[0]?.contents ?? new Uint8Array();
  const loaders = await build({
    ...options,
    ...inMemory,
    entryPoints: { loader: source("loader.ts"), page: source("page.ts") },
    define: { WIDGET_HASH: JSON.stringify(contentHash(chatBytes)) },
  });
  const files: Record<string, Uint8Array> = Object.fromEntries([
    ...[...(chat.outputFiles ?? []), ...(loaders.outputFiles ?? [])].map(
      (file) => [file.path.split("/").at(-1) ?? "", file.contents] as const,
    ),
    ...Object.entries(TEXTS).map(
      ([locale, words]) =>
        [`${locale}.json`, new TextEncoder().encode(JSON.stringify(words))] as const,
    ),
  ]);
  if (outdir !== undefined) {
    await mkdir(outdir, { recursive: true });
    await Promise.all(
      Object.entries(files).map(([name, bytes]) => writeFile(join(outdir, name), bytes)),
    );
  }
  return files;
}
