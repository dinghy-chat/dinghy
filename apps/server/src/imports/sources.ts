import { chatwootSource } from "./chatwoot.ts";
import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import { livechatSource } from "./livechat.ts";
import { papercupsSource } from "./papercups.ts";
import type { ImportSource } from "./source.ts";
import { tidioSource } from "./tidio.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = {
  csv: csvSource,
  crisp: crispSource,
  livechat: livechatSource,
  chatwoot: chatwootSource,
  papercups: papercupsSource,
  tidio: tidioSource,
};

export const SOURCE_IDS = [
  "csv",
  "crisp",
  "livechat",
  "chatwoot",
  "papercups",
  "tidio",
] as const satisfies readonly (keyof typeof SOURCES)[];
type SourceId = (typeof SOURCE_IDS)[number];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id)
    ? (SOURCES[id as SourceId] as ImportSource<unknown>)
    : undefined;
}
