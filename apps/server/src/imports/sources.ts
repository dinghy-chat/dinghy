import { chatwootSource } from "./chatwoot.ts";
import { crispSource } from "./crisp.ts";
import { csvSource } from "./csv.ts";
import { driftSource } from "./drift.ts";
import { freshchatSource } from "./freshchat.ts";
import { freshdeskSource } from "./freshdesk.ts";
import { frontSource } from "./front.ts";
import { gorgiasSource } from "./gorgias.ts";
import { helpScoutSource } from "./helpscout.ts";
import { intercomSource } from "./intercom.ts";
import { livechatSource } from "./livechat.ts";
import { olarkSource } from "./olark.ts";
import { papercupsSource } from "./papercups.ts";
import type { ImportSource } from "./source.ts";
import { tawktoSource } from "./tawkto.ts";
import { tidioSource } from "./tidio.ts";
import { zendeskSource } from "./zendesk.ts";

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
  tawkto: tawktoSource,
  olark: olarkSource,
};

type SourceId = keyof typeof SOURCES;
export const SOURCE_IDS = Object.keys(SOURCES) as SourceId[];

export const sourceFor = (id: SourceId): ImportSource<unknown> => SOURCES[id];

/** The adapter for a stored job's source, or undefined for one this version does not know. */
export function sourceOf(id: string): ImportSource<unknown> | undefined {
  return Object.hasOwn(SOURCES, id) ? sourceFor(id as SourceId) : undefined;
}
