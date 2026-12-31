// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import type { Meta } from "../../apps/operator/src/api.ts";
import { fixedTexts } from "../../apps/operator/src/text.ts";
import type { PostHog } from "./posthog.ts";

/**
 * PostHog for Dinghy Cloud's app: page views, signup steps and session replay. Only the cloud's server
 * names a project, so a self-hosted app loads nothing. PostHog's cookie is shared with dinghy.chat, so
 * a visit to the website and the signup that follows belong to one person.
 *
 * The workspace's screens show customers' chats, so replay records them with the app's own words
 * readable, every other letter replaced by "*", and their images left out. Attributes that can hold
 * text or an address are starred the same way, and the app's `private` elements, such as two-factor
 * keys, are left out everywhere. Clicks carry no text or attributes, typed text is masked, and addresses
 * lose their query, which can hold a sign-in token.
 */

/**
 * The tab's title, which names the workspace, the sidebar, the content area, the sign-in pages, and
 * the dialogs, toasts and tooltips.
 */
const CUSTOMER_DATA = "title, .side, .stage, .signin, dialog, .toasts, .tooltip";
/** A chat message, starred even where its words match the app's. */
const MESSAGE = ".msg";
/** What's new, which Dinghy writes. */
const APP_COPY = ".updates";
/** Attributes that only draw the page. Every other one can hold a customer's words or an address. */
const LAYOUT_ATTRIBUTE =
  /^(rr_.+|class|style|role|type|tabindex|disabled|hidden|open|checked|selected|readonly|multiple|rows|cols|dir|width|height|viewBox|d|fill|fill-rule|clip-rule|stroke(-.+)?|cx|cy|r|rx|ry|x|y|x1|x2|y1|y2|points|transform|opacity|xmlns|focusable|aria-(hidden|expanded|selected|pressed|checked|current|disabled|modal|live|busy|haspopup|invalid|orientation)|data-(shortcut|index|folded|color))$/;
/**
 * Left out whole: the chat with Dinghy's team, the app's secrets, such as two-factor keys, the file
 * pickers, whose value is a file name, the live map, whose dots and zoom place visitors, and images:
 * a customer's photo or one sent in a chat.
 */
const LEFT_OUT =
  "dinghy-chat, .private, input[type=file], .live-map, .side img, .stage img, .signin img, dialog img, .toasts img, .tooltip img";

/** Keeps the app's own words, such as a heading or a button, and stars every other letter. */
export function maskCustomerText(text: string, element?: Element): string {
  const ours =
    element?.closest(APP_COPY) != null ||
    (fixedTexts.has(text.trim()) && element?.closest(MESSAGE) == null);
  return ours ? text : text.replace(/\S/g, "*");
}

/** Stars an attribute that can hold text or an address in the places that show customer data. */
function maskCustomerAttribute(name: string, value: string, element?: Element): string {
  if (LAYOUT_ATTRIBUTE.test(name) || element?.closest(CUSTOMER_DATA) == null) return value;
  return maskCustomerText(value, element);
}

/**
 * PostHog gets the operator's ID and no name or email. The link opens Dinghy Cloud's Admin page,
 * which shows who that is to the one operator who runs it.
 */
const identify = (ready: PostHog, id: string) =>
  ready.identify(id, { admin_page: `${location.origin}/cloud/${id}` });

let operatorId: string | null = null;

/** PostHog once its script ran, null when this app has none, and before that the calls that wait. */
let posthog: PostHog | ((ready: PostHog) => void)[] | null = null;

function withPostHog(call: (ready: PostHog) => void): void {
  if (Array.isArray(posthog)) posthog.push(call);
  else if (posthog !== null) call(posthog);
}

/**
 * Drops the page's title, which names the workspace, and the query from every address of this app in
 * an event, wherever PostHog put it: properties, person properties, heatmap keys, web vitals and the
 * replay. The match stops before a quote or a backslash, so the JSON stays valid.
 */
export function stripPrivate<T extends { properties: Record<string, unknown> }>(
  event: T | null,
): T | null {
  if (event === null) return null;
  const origin = location.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withQuery = new RegExp(`(${origin}[^"\\\\?#\\s]*)[?#][^"\\\\\\s]*`, "g");
  const stripped: T = JSON.parse(JSON.stringify(event).replace(withQuery, "$1"));
  delete stripped.properties.title;
  return stripped;
}

/** Loads PostHog with the project the server names, or nothing with none. */
export function startAnalytics(analytics: Meta["analytics"]): void {
  if (analytics === null || posthog !== null) return;
  const calls: ((ready: PostHog) => void)[] = [
    (ready) =>
      ready.init(analytics.key, {
        api_host: analytics.host,
        person_profiles: "identified_only",
        capture_pageview: "history_change",
        // Surveys add inline styles, which the app's CSP blocks.
        disable_surveys: true,
        // Replay blocks the screens a heatmap would show, and their buckets are keyed by full address.
        enable_heatmaps: false,
        // A click's text and attributes can be a customer's.
        mask_all_text: true,
        mask_all_element_attributes: true,
        // PostHog's own requests, which skip before_send, mask these query parameters.
        mask_personal_data_properties: true,
        custom_personal_data_properties: ["token", "for", "workspace"],
        before_send: stripPrivate,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: CUSTOMER_DATA,
          maskTextFn: maskCustomerText,
          maskAttributeFn: maskCustomerAttribute,
          blockSelector: LEFT_OUT,
          // Network timings would list the addresses of customers' images.
          maskCapturedNetworkRequestFn: () => null,
        },
      }),
  ];
  posthog = calls;
  // The account may have loaded before the server's settings did.
  const known = operatorId;
  if (known !== null) calls.push((ready) => identify(ready, known));
  const script = document.createElement("script");
  script.src = "/assets/posthog.js";
  script.type = "module";
  script.onload = () => {
    const ready = (window as unknown as { posthog: PostHog }).posthog;
    posthog = ready;
    for (const call of calls) call(ready);
  };
  document.head.append(script);
}

/** Ties the visit to the operator once they sign in, and starts a new visitor at sign-out. */
export function identifyOperator(id: string | null): void {
  if (id === operatorId) return;
  withPostHog((ready) => (id === null ? ready.reset() : identify(ready, id)));
  operatorId = id;
}

/** A signup step, such as "workspace created". */
export function trackEvent(event: string, properties?: Record<string, unknown>): void {
  withPostHog((ready) => ready.capture(event, properties));
}
