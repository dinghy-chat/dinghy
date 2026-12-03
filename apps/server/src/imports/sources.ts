import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import { freshchatSource } from "./freshchat.ts";
import { freshdeskSource } from "./freshdesk.ts";
import { gorgiasSource } from "./gorgias.ts";
import type { ImportSource } from "./source.ts";
import { zendeskSource } from "./zendesk.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = {
  csv: csvSource,
  crisp: crispSource,
  zendesk: zendeskSource,
  freshdesk: freshdeskSource,
  freshchat: freshchatSource,
  gorgias: gorgiasSource,
};

export const SOURCE_IDS = [
  "csv",
  "crisp",
  "zendesk",
  "freshdesk",
  "freshchat",
  "gorgias",
] as const satisfies readonly (keyof typeof SOURCES)[];
type SourceId = (typeof SOURCE_IDS)[number];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id)
    ? (SOURCES[id as SourceId] as ImportSource<unknown>)
    : undefined;
}
