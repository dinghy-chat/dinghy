// The chat button, which the loader draws on every page of the host site and the operator app's
// preview draws too. Plain strings, because the loader must stay small. The drawings need no
// aria-hidden: a button's label is its name, and its content is presentation.
import type { WidgetSettings } from "./shared.ts";

/**
 * The bubble is a circle. The square and the boat take the saved corner radius, as the panel does.
 * The label is a pill with the chat's title, cut short with an ellipsis. The colors are
 * DEFAULT_COLORS from shared.ts, written out, because esbuild would not fold them into the string.
 * A nudge pulses, and with reduced motion shows a still dot instead. The pulse fades a ring in and
 * out, as opacity runs on the compositor, where an animated box-shadow repaints every frame.
 * The boat bobs 3 times and rests, as an animation costs CPU for as long as the page shows.
 */
export const LAUNCHER_CSS =
  ".launcher{all:initial;position:relative;display:grid;place-items:center;width:60px;height:60px;border-radius:50%;background:var(--d-accent,#e5352b);color:var(--d-accent-text,#fff);cursor:pointer;box-shadow:0 8px 24px #0d224042}.launcher:focus-visible{outline:3px solid var(--d-primary,#0b2239);outline-offset:2px}.boat{background:#fff}.boat,.square{border-radius:var(--dinghy-launcher-radius,var(--d-radius,16px))}.label{grid-auto-flow:column;gap:8px;width:auto;max-width:260px;height:48px;padding:0 18px;border-radius:24px;font:600 15px system-ui}.label b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.s{fill:var(--d-accent,#e5352b)}.h{fill:var(--d-primary,#0b2239)}@media (prefers-reduced-motion:no-preference){.boat svg{animation:b 3.2s ease-in-out 3}.nudge:before{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:0 0 0 10px #e5352b40;opacity:0;animation:n 1.6s infinite}.nudge:after{display:none}}@keyframes b{50%{translate:0 -2px}}@keyframes n{50%{opacity:1}}.nudge:after{content:'';position:absolute;top:1px;right:1px;width:12px;height:12px;border-radius:50%;background:var(--d-primary,#0b2239);box-shadow:0 0 0 2px #fff}";

const CHAT_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M3 4h18v13H8l-5 4z"/></svg>';

/**
 * Each launcher's drawing. The label adds the title after the icon, as text. The boat is drawn here
 * and not imported from boat.ts, for the size.
 */
export const LAUNCHER_ICONS = {
  bubble: CHAT_ICON,
  label: CHAT_ICON,
  square: CHAT_ICON,
  boat: '<svg width="38" height="38" viewBox="0 0 52 52"><path class="h" d="M25 2h1.9v38H25zM3 39H49C47.5 45 42 49 36 49H16C10 49 4.5 45 3 39z"/><path class="s" d="M28 6C37 14 43 25 45 36H28z"/><path fill="#ffc917" d="M24 12C18 20 12 28 8 36H24z"/></svg>',
};

/** The text color that reads on a full hex color: dark on a light one, white on a dark one. */
export function textOn(color: string): string {
  const rgb = Number(`0x${color.slice(1)}`);
  return 299 * (rgb >> 16) + 587 * ((rgb >> 8) & 255) + 114 * (rgb & 255) > 150_000
    ? "#0b2239"
    : "#fff";
}

/** A launcher the page or the saved settings can draw. `hidden` draws none. */
export type LauncherKind = keyof typeof LAUNCHER_ICONS;

/**
 * Sets each saved color, and the text that reads on it, in the chat host's style. Null keeps the
 * widget's own. The loader has its own copy, which also checks a page's values, for its size.
 */
export function paintColors(
  style: CSSStyleDeclaration,
  colors: Pick<WidgetSettings, "primary" | "accent">,
): void {
  for (const name of ["primary", "accent"] as const) {
    const color = colors[name];
    if (color === null) {
      style.removeProperty(`--d-${name}`);
      style.removeProperty(`--d-${name}-text`);
    } else {
      style.setProperty(`--d-${name}`, color);
      style.setProperty(`--d-${name}-text`, textOn(color));
    }
  }
}
