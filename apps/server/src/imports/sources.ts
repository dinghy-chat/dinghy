import { chatwootSource } from "./chatwoot.ts";
import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import { driftSource } from "./drift.ts";
import { frontSource } from "./front.ts";
import { helpScoutSource } from "./helpscout.ts";
import { intercomSource } from "./intercom.ts";
import { freshchatSource } from "./freshchat.ts";
import { freshdeskSource } from "./freshdesk.ts";
import { gorgiasSource } from "./gorgias.ts";
import type { ImportSource } from "./source.ts";
import { zendeskSource } from "./zendesk.ts";
import { livechatSource } from "./livechat.ts";
import { papercupsSource } from "./papercups.ts";
import type { ImportSource } from "./source.ts";
import { tidioSource } from "./tidio.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = {
  csv: csvSource,
  crisp: crispSource,
  intercom: intercomSource,
  "help-scout": helpScoutSource,
  front: frontSource,
  drift: driftSource,
  zendesk: zendeskSource,
  freshdesk: freshdeskSource,
  freshchat: freshchatSource,
  gorgias: gorgiasSource,
  livechat: livechatSource,
  chatwoot: chatwootSource,
  papercups: papercupsSource,
  tidio: tidioSource,
};
import { olarkSource } from "./olark.ts";
import type { ImportSource } from "./source.ts";
import { tawktoSource } from "./tawkto.ts";

/** The tools Dinghy imports from, by the ID that jobs and routes use. */
const SOURCES = { csv: csvSource, crisp: crispSource, tawkto: tawktoSource, olark: olarkSource };

export const SOURCE_IDS = [
  "csv",
  "crisp",
  "intercom",
  "help-scout",
  "front",
  "drift",
  "zendesk",
  "freshdesk",
  "freshchat",
  "gorgias",
  "livechat",
  "chatwoot",
  "papercups",
  "tidio",
  "tawkto",
  "olark",
] as const satisfies readonly (keyof typeof SOURCES)[];
type SourceId = (typeof SOURCE_IDS)[number];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id)
    ? (SOURCES[id as SourceId] as ImportSource<unknown>)
    : undefined;
}
