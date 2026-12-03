import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import type { ImportSource } from "./source.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = { csv: csvSource, crisp: crispSource };

export const SOURCE_IDS = ["csv", "crisp"] as const satisfies readonly (keyof typeof SOURCES)[];
type SourceId = (typeof SOURCE_IDS)[number];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id)
    ? (SOURCES[id as SourceId] as ImportSource<unknown>)
    : undefined;
}
