import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Bundles the operator app into a directory. */
export const buildOperator = (outdir: string): Promise<void> =>
  bundle(outdir, {
    app: here("./src/main.tsx"),
    gull: here("./src/widget-gull.ts"),
    posthog: here("../../ee/operator/posthog.ts"),
  });

/** Bundles the public demo, which is the app with its server in the page. */
export async function buildDemo(outdir: string): Promise<void> {
  await bundle(outdir, { demo: here("./src/demo.ts"), gull: here("./src/widget-gull.ts") });
  const page = await readFile(here("./public/index.html"), "utf8");
  await writeFile(`${outdir}/index.html`, page.replace("/assets/app.js", "/assets/demo.js"));
  await mkdir(`${outdir}/demo`, { recursive: true });
  for (const name of await readdir(here("./demo-files"))) {
    const bytes = await readFile(here(`./demo-files/${name}`));
    await writeFile(`${outdir}/demo/${name}`, bytes);
    // Saving a file reads it as a script, because the demo's page may connect to nothing.
    const type = name.endsWith(".pdf") ? "application/pdf" : "image/webp";
    await writeFile(
      `${outdir}/demo/${name}.js`,
      `export const type = "${type}", base64 = "${bytes.toString("base64")}";\n`,
    );
  }
}

async function bundle(outdir: string, entryPoints: Record<string, string>): Promise<void> {
  await mkdir(outdir, { recursive: true });
  await build({
    entryPoints,
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "react",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
    outdir,
  });
  // Minified, as its comments and spaces were a third of its compressed size.
  await build({
    entryPoints: [here("./public/app.css")],
    bundle: true,
    external: ["/assets/*", "*.svg"],
    minify: true,
    logLevel: "silent",
    outdir,
  });
  await mkdir(`${outdir}/fonts`, { recursive: true });
  for (const file of [
    "index.html",
    "manifest.webmanifest",
    "icon.svg",
    "world.svg",
    "import-tools.svg",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "sw.js",
    "fonts/gabarito-latin-wght-normal.woff2",
    "fonts/hanken-grotesk-latin-wght-normal.woff2",
    "fonts/OFL.txt",
  ]) {
    await copyFile(here(`./public/${file}`), `${outdir}/${file}`);
  }
}
