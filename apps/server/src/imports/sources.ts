import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import { driftSource } from "./drift.ts";
import { frontSource } from "./front.ts";
import { helpScoutSource } from "./helpscout.ts";
import { intercomSource } from "./intercom.ts";
import type { ImportSource } from "./source.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = {
  csv: csvSource,
  crisp: crispSource,
  intercom: intercomSource,
  "help-scout": helpScoutSource,
  front: frontSource,
  drift: driftSource,
};

export const SOURCE_IDS = [
  "csv",
  "crisp",
  "intercom",
  "help-scout",
  "front",
  "drift",
] as const satisfies readonly (keyof typeof SOURCES)[];
type SourceId = (typeof SOURCE_IDS)[number];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id)
    ? (SOURCES[id as SourceId] as ImportSource<unknown>)
    : undefined;
}
