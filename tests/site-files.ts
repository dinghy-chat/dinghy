import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PUBLIC } from "../site/pages.ts";

export function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

export const readPage = (page: string) => readFileSync(join(PUBLIC, page), "utf8");

/** Maps a site path to the file that serves it, as `auto-trailing-slash` does. */
export function fileForPath(path: string): string | undefined {
  const clean = path.endsWith("/") ? `${path}index.html` : path;
  return [clean, `${clean}.html`]
    .map((candidate) => join(PUBLIC, candidate))
    .find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile());
}
