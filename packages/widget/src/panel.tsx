/** @jsxImportSource preact */
// The chat's panel, as pieces that hold no state of their own. The chat puts them together, and so
// does the operator app's preview of the Widget tab, so both show the same widget.
import { type ComponentChildren, Fragment, h, type RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { BOAT_CSS, boatSvg } from "./boat.ts";
import type { Attachment, LinkCard } from "./client.ts";
import {
  acceptedFiles,
  enterSends,
  fileSize,
  isComposing,
  isImage,
  saveWithRefresh,
  urlWaiter,
} from "./compose.ts";
import { EMOJIS, insertEmoji, SMILEY_ICON } from "./emoji.ts";
import { renderMarkdown } from "./markdown.ts";
import { type Quote, quoteStandIn } from "./quote.ts";
import { FAR, MIDDLE, NEAR, type SeaOptions, startSea } from "./sea.ts";
import {
  DEFAULT_COLORS,
  MESSAGE_MAX,
  type OutboundButton,
  type SavedAppearance,
  type TeamFace,
  type WidgetSettings,
} from "./shared.ts";
import { language, type TextId, t } from "./text.ts";

/**
 * The panel's colors at night, for a dark theme and for auto on a dark device. A site's own main
 * color stays, and the default one turns lighter, so the visitor's messages stand out.
 */
const DARK =
  "color-scheme:dark;--primary:var(--d-primary,#24456e);--paper:#14263b;--ink:#e8eef5;--fog:#1d3350;--sand:#0e1d2f;--line:#253a55;--mute:#9db0c6;--bad:#ff8077;--focus:#8cb7ff;--choice:var(--ink)";

const { primary: PRIMARY, accent: ACCENT } = DEFAULT_COLORS;

// The panel paints the head color behind its top 40px, under the head, so the rounded corners show
// no white edge where the browser blends the panel with the head it clips.
export const CSS = `
*{box-sizing:border-box;scrollbar-width:thin}
.panel,.preview{--primary:var(--d-primary,${PRIMARY});--paper:#fff;--ink:#0b2239;--fog:#f1f3f6;--sand:#faf8f2;--line:#e6e8ec;--mute:#5f6e80;--bad:#c62a21;--choice:var(--primary);--focus:#1b60bd;color:var(--ink);scrollbar-color:color-mix(in srgb,var(--primary) 60%,var(--line)) transparent;font:14.5px/21px var(--dinghy-font,system-ui,-apple-system,Segoe UI,Roboto,sans-serif)}
.panel{position:absolute;right:0;bottom:0;display:flex;flex-direction:column;width:370px;max-width:calc(100vw - var(--d-x,16px) - 16px);height:560px;max-height:calc(100vh - var(--d-y,16px) - 16px);background:linear-gradient(var(--primary) 0 40px,var(--paper) 40px);border-radius:var(--dinghy-radius,var(--d-radius,16px));overflow:hidden;box-shadow:0 2px 6px rgb(13 34 64/.08),0 24px 56px rgb(13 34 64/.22)}
.head{display:flex;align-items:center;gap:8px;padding:10px 8px 10px 14px;background:var(--primary);color:var(--d-primary-text,#fff)}
.scene{flex:1;min-width:0;display:flex;align-items:center;gap:10px}
.scene>div{min-width:0}
.scene b,.scene small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.scene b{font-size:15px;font-weight:650;line-height:20px}
.scene small{font-size:12.5px;line-height:17px;opacity:.8}
.scene small::before{content:"";display:inline-block;width:7px;height:7px;margin-right:6px;border-radius:50%;background:currentColor;opacity:.55;vertical-align:1px}
.on small::before{background:#2fd08a;opacity:1}
.scene small+small::before{content:none}
.sea,.port{position:relative;flex:none;width:36px;height:36px;overflow:hidden;background:#ffc917;border-radius:50%}
.logo{flex:none;width:36px;height:36px;border-radius:10px;object-fit:contain;background:#fff}
.sea canvas,.port canvas{position:absolute;left:0;top:0;width:100%;height:100%}
.float{position:absolute;left:0;top:0;z-index:1;transform-origin:50% 88%}
.sea-front{z-index:2}
.ship,.hull{display:block;animation:bob 3.4s ease-in-out infinite}
.ship svg,.hull svg{display:block}
.moon{position:absolute;right:7px;top:6px;width:9px;height:9px;border-radius:50%;background:#fff8df}
.away .ship,.empty-state .ship{animation-duration:4.8s}
@keyframes bob{50%{transform:translateY(-2px) rotate(-2deg)}}
@media (prefers-reduced-motion:reduce){.ship,.hull{animation:none}}
.log{flex:1;display:flex;flex-direction:column;gap:7px;padding:16px;overflow-y:auto;background:var(--sand)}
.history,.entry{display:flex;flex-direction:column;gap:7px;flex:none}.history{min-height:100%}.jump{align-self:center;background:var(--primary);color:var(--d-primary-text,#fff);border:0;border-radius:20px;padding:7px 14px;font:inherit;cursor:pointer}
.empty{margin:auto 0;display:grid;justify-items:center;gap:12px;color:var(--mute);text-align:center}
.empty p{margin:0}
.port{width:150px;height:100px;border-radius:26px}
.sun{position:absolute;left:calc(78% - 12px);top:34px;width:24px;height:24px;border-radius:50%;background:#fff8df;box-shadow:0 0 0 5px rgb(255 248 223/.4)}
.msg{align-self:flex-start;max-width:84%;padding:9px 13px;border-radius:18px 18px 18px 5px;background:var(--paper);box-shadow:0 1px 2px rgb(13 34 64/.08);overflow-wrap:anywhere;white-space:pre-wrap}
.msg :where(p,ul,ol,pre,blockquote){margin:0}.msg blockquote{padding:6px 10px;border-radius:10px;background:rgb(127 127 127/.14)}.msg>*+*{margin-top:10px}.msg ul,.msg ol{padding-left:20px}
.msg pre,.msg code{font:13px/1.4 ui-monospace,monospace}.msg code{padding:0 3px;border-radius:4px;background:rgb(127 127 127/.18)}.msg pre code{display:block;padding:6px 8px;overflow-x:auto}.msg a{color:inherit}
.doc{display:flex;align-items:center;gap:8px;text-decoration:none}.doc>*+*{margin-top:0}.doc span{min-width:0}.doc small{flex:none;opacity:.7}
.mine{align-self:flex-end;border-radius:18px 18px 5px 18px;background:var(--primary);color:var(--d-primary-text,#fff);box-shadow:none}
.note{align-self:center;margin:6px 0;font-size:12px;line-height:16px;color:var(--mute);text-align:center}
.state{font-size:12.5px;line-height:16px;color:var(--mute);align-self:flex-end}
.bad{color:var(--bad)}
.action{display:grid;place-items:center;font:inherit;font-weight:600;flex:none;min-height:44px;min-width:44px;padding:0 14px;border:0;border-radius:22px;cursor:pointer;background:var(--d-accent,${ACCENT});color:var(--d-accent-text,#fff)}
.action:hover{filter:brightness(.92)}
.duo{fill:var(--d-accent,${ACCENT});opacity:.3}
.x{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer;opacity:.85}
.x:hover{opacity:1;background:rgb(255 255 255/.16)}
.retry{font:inherit;border:0;padding:0;background:transparent;cursor:pointer;color:var(--bad);font-size:12.5px;line-height:16px;text-decoration:underline;align-self:flex-end}
button:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
input:focus-visible{outline:2px solid #1f6bff;outline-offset:-1px}
.head button:focus-visible{outline-color:currentColor}
form{display:flex;align-items:flex-end;gap:10px;padding:10px 12px 12px;border-top:1px solid var(--line)}
input{flex:1;min-width:0;font:inherit;color:inherit;background:var(--fog);border:1px solid transparent;border-radius:22px;padding:11px 16px}
.compose{display:block;padding:8px 12px;border:0}
.box{display:flex;align-items:flex-end;gap:4px;padding:5px;border:1px solid var(--line);border-radius:14px;background:var(--paper);box-shadow:0 1px 2px rgb(13 34 64/.05)}
.box:focus-within{border-color:var(--focus);box-shadow:0 0 0 2px var(--focus)}
textarea{flex:1;min-width:0;max-height:117px;margin:0 2px;padding:5px 0;font:inherit;color:inherit;background:none;border:0;outline:0;resize:none}
.tool{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;border:0;border-radius:9px;background:none;color:var(--mute);cursor:pointer}
.tool:hover{background:var(--fog);color:var(--ink)}
.tool .duo{fill:currentColor;opacity:.2}
.send:enabled{background:var(--d-accent,${ACCENT});color:var(--d-accent-text,#fff)}
.send:enabled:hover{filter:brightness(.92)}
.msg{position:relative}
.re{position:absolute;left:100%;top:50%;margin:-16px 0 0 2px;opacity:0}
.msg:hover .re,.re:focus-visible{opacity:1}
@media (hover:none){.re{opacity:.7}}
.quote{display:block;margin:0 0 6px;padding:5px 9px;border-radius:10px;background:var(--fog);font-size:13px;white-space:pre-line}
.mine .quote{background:rgb(255 255 255/.18)}
.panel ::selection{background:var(--primary);color:var(--d-primary-text,#fff)}
.mine::selection,.mine ::selection{background:var(--d-primary-text,#fff);color:var(--primary)}
.quote b{display:block;font-size:12px}
.lp{display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 10px 6px 6px;border-radius:10px;background:var(--fog);text-decoration:none;white-space:normal}
.lp img{flex:none;width:44px;height:44px;border-radius:8px;object-fit:cover}
.lp span{display:grid;min-width:0;font-size:13px;line-height:18px}
.lp b,.lp small{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.lp small{direction:rtl;text-align:left;color:var(--mute);font-size:12.5px}
.chip{display:flex;align-items:center;gap:4px;margin-bottom:6px}
.chip .quote{flex:1;margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.shot{flex:none;max-width:84%;padding:0;border:0;border-radius:18px;overflow:hidden;background:var(--paper);align-self:flex-start;cursor:zoom-in}
.shot.mine{align-self:flex-end}
.shot img{display:block;max-width:100%;height:auto}
dialog{max-width:none;max-height:none;padding:0;border:0;background:transparent;overflow:hidden}
dialog::backdrop{background:rgb(11 34 57/.85)}
dialog img{display:block;max-width:95vw;max-height:95svh}
.panel.page{inset:0;margin:auto;width:100%;max-width:720px;height:auto;max-height:none;border-radius:0}
@media (max-width:480px){.panel.page{height:var(--viewport-height,100dvh);top:var(--viewport-top,0px);bottom:auto}.box .tool,.head .x{width:44px;height:44px}.box .emoji{display:none}.box{align-items:center}.panel:not(.page){position:fixed;inset:0;width:100%;max-width:none;height:100%;height:var(--viewport-height,100dvh);top:var(--viewport-top,0px);max-height:none;border-radius:0}textarea,input{font-size:16px}.panel:not(.page) .head{padding-top:max(10px,env(safe-area-inset-top))}.panel:not(.page)>:last-child{padding-bottom:max(12px,env(safe-area-inset-bottom))}}
.panel:focus{outline:none}
:host([data-side=left]) .panel{right:auto;left:0}
.opened{display:none!important}
.badge{position:absolute;top:-3px;right:-3px;min-width:22px;height:22px;padding:0 4px;box-sizing:border-box;border-radius:11px;background:#e5352b;color:#fff;box-shadow:0 0 0 2px #fff;font:700 12px/22px system-ui,sans-serif;text-align:center}
.panel.drop{outline:3px dashed var(--d-accent,${ACCENT});outline-offset:-6px}
.compose{position:relative}.tray{max-height:min(140px,25vh);overflow:auto}.staged{display:flex;align-items:center;gap:8px;padding:4px 6px;background:var(--fog);border-radius:8px;margin-bottom:4px}.staged>div{flex:1;min-width:0;overflow-wrap:anywhere}.staged small{display:block}.staged canvas{width:36px;height:36px}.tool:disabled{opacity:.55;cursor:default}
.emojis{position:absolute;left:8px;right:8px;bottom:100%;margin:0;min-width:0;display:grid;grid-template-columns:repeat(8,1fr);gap:2px;padding:6px;background:var(--paper);border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 24px rgb(13 34 64/.18)}
.emojis button{height:36px;padding:0;border:0;border-radius:8px;background:none;font-size:20px;cursor:pointer}
.emojis button:hover{background:var(--fog)}
.card{display:block;align-self:stretch;margin:6px 0;padding:12px 14px;border:0;border-radius:16px;background:color-mix(in srgb,var(--primary) 7%,var(--paper));box-shadow:0 1px 2px rgb(13 34 64/.08)}
.card .who{margin:0;color:var(--ink);font-weight:600}
.card p{margin:4px 0 0;font-size:13px;line-height:18px;color:var(--mute)}
.card .bad{color:var(--bad)}
.card .face svg{width:18px;height:auto}
.row{display:flex;gap:8px;margin-top:10px}
.card input{padding:9px 14px;background:var(--paper);border-color:var(--line)}
.notice{padding:7px 16px;font-size:12.5px;line-height:16px;color:var(--mute);border-top:1px solid var(--line)}
.notice.bad{color:var(--bad)}
.who{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12.5px;line-height:16px;color:var(--mute)}
.face{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;object-fit:cover;background:var(--fog);color:var(--mute);font-size:11px;font-weight:700}
.faces{display:flex;flex:none;padding-left:6px}
.faces .face{width:26px;height:26px;margin-left:-6px;box-shadow:0 0 0 2px var(--primary)}
.faces>span{position:relative;display:flex}
.faces i{position:absolute;z-index:1;right:-1px;bottom:-1px;width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 2px var(--primary)}
.brand{display:block;padding:0 12px 8px;font-size:11px;line-height:14px;color:var(--mute);text-align:center;text-decoration:none}
.brand:hover{text-decoration:underline}
:host([data-theme=dark]) :is(.panel,.preview){${DARK}}
@media (prefers-color-scheme:dark){:host([data-theme=auto]) :is(.panel,.preview){${DARK}}}
.preview{position:absolute;right:0;bottom:76px;display:flex;flex-direction:column;gap:6px;width:300px;max-width:calc(100vw - var(--d-x,16px) - 16px);padding:14px 16px;border-radius:16px;background:var(--paper);box-shadow:0 2px 6px rgb(13 34 64/.08),0 16px 40px rgb(13 34 64/.2)}
.launcher[style*=none]~div .preview{bottom:0}
:host([data-side=left]) .preview{right:auto;left:0}
.preview .x{position:absolute;top:6px;right:6px;width:28px;height:28px;color:var(--mute)}
.peek{display:flex;flex-direction:column;gap:6px;padding-right:24px;cursor:pointer}
.preview .who{margin:0}
.peek:focus-visible{outline:2px solid var(--choice);outline-offset:4px;border-radius:6px}
.preview .msg{max-width:100%;margin:0;padding:0;border-radius:0;background:none;box-shadow:none;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.choices{display:flex;flex-wrap:wrap;gap:6px}
.choices button{padding:6px 12px;border:1px solid var(--choice);border-radius:16px;background:var(--paper);color:var(--choice);font:inherit;font-size:13.5px;cursor:pointer}
.choices button:hover{background:var(--fog)}
@media (prefers-reduced-motion:no-preference){.preview{animation:rise .2s ease-out}}
@keyframes rise{from{transform:translateY(8px);opacity:0}}
${BOAT_CSS}
`;

/** A Phosphor Icons (MIT) duotone path pair: the light layer, then the main one. */
type Paths = [string, string];

/** A duotone icon. The CSS colors the light layer. */
function Icon({ paths: [light, main], size = 20 }: { paths: Paths; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <path class="duo" d={light} />
      <path d={main} />
    </svg>
  );
}

/** The light layer of the round icons. */
const CIRCLE = "M224,128a96,96,0,1,1-96-96A96,96,0,0,1,224,128Z";

// Drawn for the widget, as the Phosphor path costs several times its bytes.
const DOWNLOAD_ICON: Paths = [
  "M56 160h144v40H56z",
  "M120 32h16v108l40-40 11 11-59 59-59-59 11-11 40 40zM40 160h16v40h144v-40h16v56H40z",
];

const ATTACH_ICON: Paths = [
  "M181,105,204,128l-82,82a48,48,0,0,1-68-68L153,41a32,32,0,0,1,45,45Z",
  "M210,122a8,8,0,0,1,0,11l-82,82a56,56,0,0,1-79-79L148,36a40,40,0,1,1,57,57L105,193A24,24,0,1,1,71,159L154,74A8,8,0,1,1,166,86L82,170a8,8,0,1,0,11,11L193,81A24,24,0,1,0,159,47L60,148a40,40,0,1,0,57,57l82-82A8,8,0,0,1,210,122Z",
];
/** A robot, for a reply from an API key. Drawn for this widget. */
const BOT_ICON =
  "M11 2h2v3h5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5zM9 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM1 10h2v5H1zm20 0h2v5h-2z";
/** A curved arrow back, for Reply. Drawn for this widget. */
const REPLY_ICON: Paths = ["", "M112 56 24 128l88 72v-48c56 0 96 16 120 56-8-72-48-120-120-128z"];
const SEND_ICON: Paths = [
  "M228,135,60,231a8,8,0,0,1-11-10L80,128,48,35a8,8,0,0,1,11-10l168,96A8,8,0,0,1,228,135Z",
  "M232,114l-168-96A16,16,0,0,0,41,37L72,128,41,219A16,16,0,0,0,56,240a16,16,0,0,0,8-2l168-96a16,16,0,0,0,0-28ZM56,224a1,1,0,0,0,0,0L86,136H144a8,8,0,0,0,0-16H86L56,32A0,0,0,0,0,56,32l168,96Z",
];

/** Who sent a reply, as the widget shows it. Its ID is the server's hash of the author's. */
interface Author extends TeamFace {
  bot: boolean;
}

export interface Line {
  id: string;
  /** Null until the server confirms it. Confirmed lines sort by this, and pending ones go last. */
  seq: bigint | null;
  body: string;
  attachment: Attachment | null;
  fromVisitor: boolean;
  /** Null for the visitor's own message. */
  author: Author | null;
  /** A status line: the conversation was closed, or reopened by the team or by a message. */
  note?: "closed" | "reopened";
  status: "sent" | "sending" | "failed";
  quote?: Quote | null;
  link?: LinkCard | null;
  /** Deleted by the team: its body is the placeholder, and it cannot be quoted. */
  gone?: boolean;
  read?: boolean;
  /** The visitor's answer with an outbound message's button, kept for a retry. */
  button?: { outboundMessageId: string; index: number };
  /** The outbound message with buttons that this reply came from. */
  outbound?: { id: string; buttons: OutboundButton[] };
}

export type SceneState = "waiting" | "away" | "empty";

// The landing page's three swells, in the header's round window and in the empty chat.
const HEAD_SEA: SeaOptions = {
  layers: [
    { level: 0.6, swell: 1, ...FAR },
    { level: 0.75, swell: 1.2, ...MIDDLE },
    { level: 0.9, swell: 1.2, ...NEAR },
  ],
  boatLayer: 1,
  boatAt: 0.5,
  drift: 2,
};
const PORT_SEA: SeaOptions = {
  layers: [
    { level: 0.56, swell: 1.8, ...FAR },
    { level: 0.72, swell: 2, ...MIDDLE },
    { level: 0.88, swell: 2, ...NEAR },
  ],
  boatLayer: 1,
  boatAt: 0.42,
  drift: 6,
  sunAt: 0.78,
};

/** A boat on moving swell. The text beside it says the same. */
function Sea(props: {
  class: string;
  options: SeaOptions;
  boat: string;
  boatClass: string;
  children?: ComponentChildren;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(
    () => (host.current ? startSea(host.current, props.options) : undefined),
    [props.options],
  );
  return (
    <div class={props.class} ref={host} aria-hidden="true">
      {props.children}
      <canvas class="sea-back" />
      <span class="float">
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed string from boat.ts. */}
        <span class={props.boatClass} dangerouslySetInnerHTML={{ __html: props.boat }} />
      </span>
      <canvas class="sea-front" />
    </div>
  );
}

/** The workspace's own words where it set them, and Dinghy's text everywhere else. */
type Say = (id: TextId) => string;

const OWN_TEXTS: Partial<Record<TextId, "title" | "greeting" | "away">> = {
  title: "title",
  empty: "greeting",
  teamAway: "away",
};

/** The texts of a workspace's saved settings. */
export const sayer =
  (saved: SavedAppearance): Say =>
  (id) => {
    const own = OWN_TEXTS[id];
    return own === undefined ? t(id) : (saved[own] ?? t(id));
  };

/** Whether this line is a reply that follows the visitor or another author, so it names who. */
export function startsRun(lines: Line[], index: number): boolean {
  const author = lines[index]?.author ?? null;
  const before = lines[index - 1]?.author ?? null;
  return author !== null && author.id !== before?.id;
}

/** Whether the panel shows the email form and the message box. */
export interface EmailLayout {
  form: boolean;
  composer: boolean;
}

/**
 * The email rule that the chat and the preview share. `mayAsk` is false once the email is saved,
 * for a visitor the site signed in, and on a server that sends no email. `known` is false while
 * the server has not said whether it holds the visitor's email.
 */
export function emailLayout(
  ask: WidgetSettings["emailAsk"],
  { mayAsk, chatted, known }: { mayAsk: boolean; chatted: boolean; known: boolean },
): EmailLayout {
  if (!mayAsk) return { form: false, composer: true };
  if (ask === "before_first") {
    // A visitor who chatted before the setting changed is not stopped now.
    if (chatted) return { form: false, composer: true };
    // Neither shows until the server answers, so nobody writes before giving an email.
    return { form: known, composer: false };
  }
  // After the first message, so it takes no space from someone who is only looking.
  return { form: ask === "after_first" && chatted, composer: true };
}

/** A cross that closes what it sits on: the chat, or a message's card. */
export function CloseButton({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button type="button" class="x" aria-label={label} onClick={onClick}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M18 6 6 18M6 6l12 12"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
      </svg>
    </button>
  );
}

/** A person's picture, a bot's icon, or an initial. */
function Face({ name, pictureUrl, bot = false }: TeamFace & { bot?: boolean }) {
  if (pictureUrl !== null) return <img class="face" src={pictureUrl} alt="" />;
  return (
    <span class="face">
      {bot ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={BOT_ICON} />
        </svg>
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

/**
 * The header's faces as the owner chose them. Online now shows the members online, in order, and
 * the latest repliers when nobody is. Every other mode shows its candidates.
 */
export function headerFaces(saved: SavedAppearance, members: string[]): TeamFace[] {
  const { headerFaces: mode, faces } = saved;
  const here = faces.filter((face) => members.includes(face.id));
  const shown = mode !== "online" ? faces : here.length > 0 ? here : saved.team;
  return shown.slice(0, saved.headerFaceCount);
}

/** "Usually replies in 2 min", or in hours from an hour. */
function replyTime(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes < 60
    ? t("replyMinutes").replace("{n}", `${minutes}`)
    : t("replyHours").replace("{n}", `${Math.round(minutes / 60)}`);
}

/**
 * Beyond this, a weekday alone could mean two dates, so the line adds the date. A reopening on
 * today's weekday but not today is always further.
 */
const WEEKDAY_ONLY_MS = 6 * 86_400_000;

/**
 * "We're back Monday at 9:00 AM", or "Monday, November 23" further ahead, on the visitor's own
 * clock, in the chat's language.
 */
export function backLine(at: Date, now: Date): string {
  const time = at.toLocaleTimeString(language(), { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return t("backToday").replace("{time}", time);
  const day = at.toLocaleDateString(language(), {
    weekday: "long",
    ...(+at - +now > WEEKDAY_ONLY_MS && { month: "long", day: "numeric" }),
  });
  return t("backAt").replace("{day}", day).replace("{time}", time);
}

/**
 * The panel's title bar: the workspace's logo or the boat's scene, what the scene means in words,
 * the team's faces and the close button.
 */
export function ChatHead({
  scene,
  online,
  members,
  replySeconds,
  mascot,
  saved,
  say,
  back,
  onClose,
}: {
  scene: SceneState;
  online: boolean | null;
  /** The members online now, by the hash on their faces. */
  members: string[];
  /** The usual first reply time, from the presence answer. */
  replySeconds: number | null;
  mascot: boolean;
  saved: SavedAppearance;
  say: Say;
  /** Outside business hours, when the team is back, under the away text. */
  back?: string | undefined;
  /** Missing on the full-page chat, which has nothing to close. */
  onClose?: () => void;
}) {
  const { logoUrl } = saved;
  const isOnline = scene === "waiting" && online === true;
  const status =
    isOnline && saved.headerStatus === "reply_time" && replySeconds !== null
      ? replyTime(replySeconds)
      : say(isOnline ? "teamOnline" : scene === "away" ? "teamAway" : "waiting");
  const faces = headerFaces(saved, members);
  return (
    <div class="head">
      <div class={`scene ${scene === "empty" ? "empty-state" : scene}${isOnline ? " on" : ""}`}>
        {/* The title beside it names the company, so the logo needs no text of its own. */}
        {logoUrl !== null ? (
          <img class="logo" src={logoUrl} alt="" />
        ) : (
          mascot && (
            <Sea class="sea" options={HEAD_SEA} boat={boatSvg("sail", 26)} boatClass="ship">
              {scene === "away" && <i class="moon" />}
            </Sea>
          )
        )}
        <div>
          <b>{say("title")}</b>
          {/* An owner's own away text can be long, so the whole of it is in the title. */}
          <small role="status" title={status}>
            {status}
          </small>
          {back !== undefined && <small>{back}</small>}
        </div>
      </div>
      {/* The status line says whether anyone is online, so the faces and dots have no text. */}
      {faces.length > 0 && (
        <span class="faces" aria-hidden="true">
          {faces.map((face) => (
            <span key={face.id}>
              <Face {...face} />
              {saved.headerDot && members.includes(face.id) && <i />}
            </span>
          ))}
        </span>
      )}
      {onClose !== undefined && <CloseButton label={t("close")} onClick={onClose} />}
    </div>
  );
}

/**
 * A link's card: a thumbnail, the page's title and the link's own hostname, which a long name loses
 * from its start, so the part that names the site stays.
 */
function LinkPreview({ link, onImageError }: { link: LinkCard; onImageError(): void }) {
  return (
    <a class="lp" href={link.url} target="_blank" rel="noopener noreferrer">
      {link.image && <img src={link.image.url} alt="" loading="lazy" onError={onImageError} />}
      <span>
        <b>{link.title}</b>
        <small>
          <bdi>{new URL(link.url).hostname}</bdi>
        </small>
      </span>
    </a>
  );
}

/** A quoted message: who wrote it, and its whole text. */
function Quoted({ quote }: { quote: Quote }) {
  const standIn = quoteStandIn(quote);
  return (
    <span class="quote">
      <b>{quote.fromVisitor ? t("you") : quote.authorName}</b>
      {standIn ? t(standIn) : quote.text}
    </span>
  );
}

/**
 * A file's link, which saves the file and never leaves the page. After an expired URL, the line's
 * next one comes with the new URLs that onExpired asks for.
 */
function FileLink({
  download,
  mine,
  onExpired,
}: {
  download: Extract<Attachment, { type: "file" }>;
  mine: boolean;
  onExpired(): void;
}) {
  const [urls] = useState(() => urlWaiter(download.url));
  useEffect(() => urls.offer(download.url), [urls, download.url]);
  return (
    <a
      class={mine ? "msg mine doc" : "msg doc"}
      href={download.url}
      onClick={(event) => {
        event.preventDefault();
        // This render's props, so a later render's new URL does not change what expired.
        void saveWithRefresh(download.url, download.name, () => urls.wait(download.url, onExpired));
      }}
    >
      <Icon paths={DOWNLOAD_ICON} />
      <span>{download.name}</span>
      <small>{fileSize(download.size, language())}</small>
    </a>
  );
}

/**
 * One message in the log, with its sending state or a retry button. The first reply of a run shows
 * who sent it.
 */
export function ChatLine({
  line,
  showAuthor,
  onView,
  onUploadError,
  onRetry,
  onReply,
}: {
  line: Line;
  showAuthor: boolean;
  onView(): void;
  onUploadError(): void;
  onRetry(): void;
  /** Only on the team's messages: quotes this one in the next message. */
  onReply?: (() => void) | undefined;
}) {
  if (line.note !== undefined) return <p class="note">{t(line.note)}</p>;
  return (
    <Fragment>
      {showAuthor && line.author !== null && (
        <div class="who">
          <Face {...line.author} />
          {line.author.name}
        </div>
      )}
      {line.attachment?.type === "image" ? (
        <button
          type="button"
          class={line.fromVisitor ? "shot mine" : "shot"}
          aria-label={t("imageView")}
          onClick={onView}
        >
          <img
            src={line.attachment.url}
            width={line.attachment.width}
            height={line.attachment.height}
            alt={t("imageAlt")}
            loading="lazy"
            onError={onUploadError}
          />
        </button>
      ) : line.attachment ? (
        <FileLink download={line.attachment} mine={line.fromVisitor} onExpired={onUploadError} />
      ) : (
        <div class={line.fromVisitor ? "msg mine" : "msg"}>
          {line.quote && <Quoted quote={line.quote} />}
          {renderMarkdown(line.body, h)}
          {line.link && <LinkPreview link={line.link} onImageError={onUploadError} />}
          {onReply && (
            <button type="button" class="tool re" aria-label={t("reply")} onClick={onReply}>
              <Icon paths={REPLY_ICON} size={16} />
            </button>
          )}
        </div>
      )}
      {line.status === "sending" && <div class="state">{t("sending")}</div>}
      {line.status === "failed" && (
        <button type="button" class="retry" onClick={onRetry}>
          {t("failed")}
        </button>
      )}
    </Fragment>
  );
}

/** An empty chat: the boat in port, and the greeting. */
export function EmptyLog({ mascot, greeting }: { mascot: boolean; greeting: string }) {
  return (
    <div class="empty">
      {mascot && (
        <Sea class="port" options={PORT_SEA} boat={boatSvg("sail", 64)} boatClass="hull">
          <i class="sun" />
        </Sea>
      )}
      <p>{greeting}</p>
    </div>
  );
}

/**
 * Asks a signed-out visitor for an email, so a reply can reach them after they leave. A card from
 * the team, never a second message box: in the conversation after the first message, or alone
 * before it.
 */
export function EmailCard({
  face,
  lead,
  email,
  bad,
  onInput,
  onSubmit,
}: {
  /** The team member the card comes from, or null for the boat. */
  face: TeamFace | null;
  lead: TextId;
  email: string;
  /** Why the last save failed, or null. */
  bad: TextId | null;
  onInput(email: string): void;
  onSubmit(event: Event): void;
}) {
  return (
    <form class="card" aria-label={t("emailTitle")} onSubmit={onSubmit}>
      <b class="who">
        {face === null ? (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed string from boat.ts.
          <span class="face" dangerouslySetInnerHTML={{ __html: boatSvg("sail", 18) }} />
        ) : (
          <Face {...face} />
        )}
        {t("emailTitle")}
      </b>
      <p>{t(lead)}</p>
      <div class="row">
        <input
          type="email"
          autocomplete="email"
          aria-label={t("emailLabel")}
          placeholder={t("emailPlaceholder")}
          required
          value={email}
          onInput={(event) => onInput(event.currentTarget.value)}
        />
        <button type="submit" class="action">
          {t("emailSave")}
        </button>
      </div>
      {bad !== null && (
        <p class="bad" role="alert">
          {t(bad)}
        </p>
      )}
    </form>
  );
}

/** Where the email card stood once the email is saved: one quiet line with the address. */
export function EmailSaved({ email }: { email: string }) {
  const [before, after] = t("emailSavedTo").split("{email}");
  return (
    <p class="note" role="status">
      {before}
      <b>{email}</b>
      {after}
    </p>
  );
}

export interface StagedFile {
  id: string;
  file: File;
  error: string | null;
  refused: boolean;
}

function Thumbnail({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = canvas.current;
    let active = true;
    if (typeof createImageBitmap !== "function") return;
    void createImageBitmap(file)
      .then((bitmap) => {
        if (target && active) {
          const scale = Math.min(target.width / bitmap.width, target.height / bitmap.height);
          const w = bitmap.width * scale;
          const h = bitmap.height * scale;
          target
            .getContext("2d")
            ?.drawImage(bitmap, (target.width - w) / 2, (target.height - h) / 2, w, h);
        }
        bitmap.close();
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [file]);
  return <canvas ref={canvas} width={64} height={64} />;
}

/** The message box, with its file picker and its send button. */
export function Composer({
  draft,
  inputRef,
  onDraft,
  onSubmit,
  onFiles,
  filesAllowed,
  files = [],
  uploading = null,
  onRemove,
  quoting,
  onUnquote,
}: {
  draft: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onDraft(draft: string): void;
  onSubmit(event: Event): void;
  onFiles(files: Iterable<File>): void;
  /** The visitor may send files as well as images. */
  filesAllowed: boolean;
  files?: StagedFile[];
  uploading?: string | null;
  onRemove?(id: string): void;
  /** The quote of the team's message that the next one quotes. */
  quoting?: Quote | null;
  onUnquote?: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [emojis, setEmojis] = useState(false);
  const attachLabel = t(filesAllowed ? "attachFile" : "attachImage");
  // The box grows with the text, up to its CSS max-height, and shrinks again after a send.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new draft asks for a new height.
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (field === null) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [draft, inputRef]);
  return (
    <form class="compose" onSubmit={onSubmit}>
      {files.length > 0 && (
        <div class="tray">
          {files.map((item) => (
            <div class="staged" key={item.id}>
              {isImage(item.file) && !item.refused && <Thumbnail file={item.file} />}
              <div>
                <span>{item.file.name}</span>
                {item.error && (
                  <small class="bad" role="alert">
                    {item.error}
                  </small>
                )}
                {uploading === item.id && <small role="status">{t("sending")}</small>}
              </div>
              <button
                type="button"
                class="tool"
                disabled={uploading !== null}
                aria-label={t("removeFile").replace("{name}", item.file.name)}
                onClick={() => onRemove?.(item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {emojis && (
        <fieldset
          class="emojis"
          aria-label={t("emoji")}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setEmojis(false);
              inputRef.current?.focus();
            }
          }}
        >
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => {
                const field = inputRef.current;
                if (field !== null) onDraft(insertEmoji(field, emoji));
                setEmojis(false);
              }}
            >
              {emoji}
            </button>
          ))}
        </fieldset>
      )}
      <input
        ref={picker}
        hidden
        type="file"
        multiple
        accept={acceptedFiles(filesAllowed)}
        aria-label={attachLabel}
        onChange={(event) => {
          onFiles(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
        }}
      />
      {quoting && (
        <div class="chip">
          <Quoted quote={quoting} />
          <button
            type="button"
            class="tool"
            disabled={uploading !== null}
            aria-label={t("cancelReply")}
            onClick={onUnquote}
          >
            ×
          </button>
        </div>
      )}
      <div class="box">
        <button
          type="button"
          class="tool"
          disabled={uploading !== null}
          aria-label={attachLabel}
          onClick={() => picker.current?.click()}
        >
          <Icon paths={ATTACH_ICON} />
        </button>
        <button
          type="button"
          class="tool emoji"
          aria-label={t("emoji")}
          disabled={uploading !== null}
          aria-expanded={emojis}
          onClick={() => setEmojis(!emojis)}
        >
          <Icon paths={[CIRCLE, SMILEY_ICON]} />
        </button>
        <textarea
          readOnly={uploading !== null}
          rows={1}
          onPaste={(event) => {
            // A copy from Word or Excel holds its text and a picture of it. The text is what is meant.
            const data = event.clipboardData;
            if (data === null || data.files.length === 0 || data.getData("text/plain") !== "")
              return;
            event.preventDefault();
            onFiles(data.files);
          }}
          ref={inputRef}
          aria-label={t("inputLabel")}
          placeholder={t("inputPlaceholder")}
          maxLength={MESSAGE_MAX}
          value={draft}
          onInput={(event) => onDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !isComposing(event) && enterSends())
              onSubmit(event);
            // The first Escape drops the quote, and the next one closes the chat.
            if (event.key === "Escape" && quoting) {
              event.stopPropagation();
              onUnquote?.();
            }
          }}
        />
        <button
          type="submit"
          class="tool send"
          disabled={uploading !== null || (!draft.trim() && !files.some((one) => !one.refused))}
          aria-label={t("send")}
        >
          <Icon paths={SEND_ICON} size={18} />
        </button>
      </div>
    </form>
  );
}

/** The muted line under the chat, a plain link with no tracking. */
export function Branding() {
  return (
    <a class="brand" href="https://dinghy.chat" target="_blank" rel="noopener">
      {t("brand")}
    </a>
  );
}
