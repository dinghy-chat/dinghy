import { z } from "@hono/zod-openapi";
import {
  chosenTexts,
  DEFAULT_HELP_DESIGN,
  HELP_CORNERS,
  HELP_FONTS,
  HELP_FOOTER_LINKS_MAX,
  HELP_HEADER_LINKS_MAX,
  HELP_HEADERS,
  HELP_HEADLINE_MAX,
  HELP_LABEL_MAX,
  HELP_LINK_MAX,
  HELP_POPULAR_MAX,
  HELP_SUGGESTIONS_MAX,
  HELP_TEMPLATES,
  HELP_THEMES,
  type HelpDesign,
  NO_HELP_TEXTS,
} from "../../../../packages/widget/src/help-design.ts";
import { HELP_ICON_NAMES } from "../../../../packages/widget/src/help-icons.ts";
import { boundedText, textWithoutNul } from "../inputs.ts";
import { Locale } from "./addresses.ts";
import { CATEGORIES_MAX } from "./center.ts";

/** The languages with words of their own. */
export const LANGUAGES_MAX = 60;

const Link = z.object({
  label: boundedText(HELP_LABEL_MAX),
  url: z
    .url({ protocol: /^(?:https?|mailto)$/, error: "Start the address with https://" })
    .max(HELP_LINK_MAX),
});
const Texts = z.object({
  headline: textWithoutNul.trim().max(HELP_HEADLINE_MAX),
  suggestions: z.array(boundedText(HELP_LABEL_MAX)).max(HELP_SUGGESTIONS_MAX),
  headerLinks: z.array(Link).max(HELP_HEADER_LINKS_MAX),
  button: Link.nullable(),
  footerLinks: z.array(Link).max(HELP_FOOTER_LINKS_MAX),
});

export const Design = z
  .object({
    template: z.enum(HELP_TEMPLATES),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/)
      .nullable()
      .openapi({ description: "Null takes the widget's main color" }),
    theme: z.enum(HELP_THEMES),
    header: z.enum(HELP_HEADERS),
    headerImageId: z.uuid().nullable(),
    font: z.enum(HELP_FONTS),
    corners: z.enum(HELP_CORNERS),
    icons: z
      .record(z.uuid(), z.enum(HELP_ICON_NAMES))
      .refine((icons) => Object.keys(icons).length <= CATEGORIES_MAX)
      .openapi({ description: "The icon of each category, by its `groupId`" }),
    popular: z
      .array(z.uuid())
      .max(HELP_POPULAR_MAX)
      .openapi({ description: "The popular articles in order, by their `groupId`" }),
    texts: z
      .record(Locale, Texts)
      .refine((texts) => Object.keys(texts).length <= LANGUAGES_MAX)
      .openapi({ description: "The team's own words, by language" }),
  })
  .openapi("HelpDesign");

/** What a save or a preview sends: the parts that changed. */
export const DesignChange = Design.partial();

/**
 * The design with a change over it. A language keeps its words until the change has its own, and one
 * whose words are all empty goes.
 */
export const changedDesign = (
  design: HelpDesign,
  change: z.output<typeof DesignChange>,
): HelpDesign =>
  Object.assign({}, design, change, { texts: chosenTexts({ ...design.texts, ...change.texts }) });

/** The saved design, with the first look of a help center where the team chose nothing. */
export const readDesign = (saved: Partial<HelpDesign>): HelpDesign => ({
  ...DEFAULT_HELP_DESIGN,
  ...saved,
});

/** The words of a language. Its links come from the default language until it has its own. */
export function textsIn(design: HelpDesign, locale: string, defaultLocale: string) {
  const own = design.texts[locale] ?? NO_HELP_TEXTS;
  const main = design.texts[defaultLocale] ?? NO_HELP_TEXTS;
  return {
    headline: own.headline,
    suggestions: own.suggestions,
    headerLinks: own.headerLinks.length > 0 ? own.headerLinks : main.headerLinks,
    button: own.button ?? main.button,
    footerLinks: own.footerLinks.length > 0 ? own.footerLinks : main.footerLinks,
  };
}

type Rgb = [number, number, number];
const WHITE = "#ffffff";
export const NAVY = "#0b2239";
const BLACK = "#000000";
/** The lowest contrast of text that WCAG calls readable. */
const READABLE = 4.5;
/** Below this, a button would not show on the page. */
const VISIBLE = 1.25;

const rgbOf = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
};
export const hexOf = (parts: number[]): string =>
  `#${parts.map((one) => Math.min(255, Math.round(one)).toString(16).padStart(2, "0")).join("")}`;
/** `share` of one color over another. */
export const mixed = (color: string, other: string, share: number): string => {
  const [a, b] = [rgbOf(color), rgbOf(other)];
  return hexOf(a.map((one, index) => one * share + (b[index] ?? 0) * (1 - share)));
};
export const luminance = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map((part) => {
    const share = part / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** From 1, the same color, to 21, black on white. */
export const contrast = (one: string, other: string): number => {
  const [low = 0, high = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
};
/** The color, moved toward `end` only as far as its text needs to read on `ground`. */
function readable(color: string, ground: string, end: string): string {
  for (let share = 1; share > 0; share -= 0.05) {
    const found = mixed(color, end, share);
    if (contrast(found, ground) >= READABLE) return found;
  }
  return end;
}

/**
 * A color to put text on, and the text. A few middle ones, such as a gray, read with neither white
 * nor navy, so they get a little darker.
 */
function ground(color: string): { color: string; text: string } {
  const text = [WHITE, NAVY].find((one) => contrast(one, color) >= READABLE);
  return text === undefined
    ? { color: readable(color, WHITE, BLACK), text: WHITE }
    : { color, text };
}

const PAPER = {
  light: {
    end: BLACK,
    bg: WHITE,
    ink: "#14201f",
    muted: "#5d6968",
    line: "#e2e7e6",
    card: WHITE,
    tip: ["#ecf8f2", "#1d8a5b"],
    info: ["#edf4fd", "#2468c4"],
    warning: ["#fdf0ef", "#c92f29"],
  },
  dark: {
    end: WHITE,
    bg: "#101514",
    ink: "#e9efed",
    muted: "#9ba8a4",
    line: "#29332f",
    card: "#171e1c",
    tip: ["#12281f", "#5fd3a0"],
    info: ["#14243a", "#7fb2f5"],
    warning: ["#331917", "#f58d86"],
  },
} as const;

/** The colors of one theme, each readable on what it stands on, whatever color the team chose. */
export function palette(brand: string, theme: "light" | "dark"): Record<string, string> {
  const { end, bg, ink, muted, line, card, tip, info, warning } = PAPER[theme];
  // A dark color would not show as a tint of a dark page.
  const shade = theme === "dark" ? readable(brand, bg, end) : brand;
  const tint = mixed(shade, bg, theme === "dark" ? 0.18 : 0.11);
  const head = ground(brand);
  const fill = ground(contrast(brand, bg) >= VISIBLE ? brand : ink);
  // The header is a little brighter at one side and darker at the other, while its text reads.
  const lit = (most: number) => {
    for (let light = most; Math.abs(light - 1) > 0.05; light += light > 1 ? -0.1 : 0.1) {
      const found = hexOf(rgbOf(head.color).map((part) => part * light));
      if (contrast(head.text, found) >= READABLE) return found;
    }
    return head.color;
  };
  // A suggestion stands out from the header toward its text, or away from it where that reads badly.
  const lift = mixed(head.text, head.color, 0.13);
  const chip =
    contrast(head.text, lift) >= READABLE
      ? lift
      : mixed(head.text === WHITE ? BLACK : WHITE, head.color, 0.13);
  return {
    brand: head.color,
    "on-brand": head.text,
    chip,
    glow: lit(1.6),
    shade: lit(0.8),
    fill: fill.color,
    "on-fill": fill.text,
    link: readable(brand, tint, end),
    tint,
    soft: mixed(shade, bg, theme === "dark" ? 0.09 : 0.05),
    bg,
    card,
    ink,
    muted,
    line,
    tip: tip[0],
    "on-tip": tip[1],
    info: info[0],
    "on-info": info[1],
    warning: warning[0],
    "on-warning": warning[1],
  };
}

const SYSTEM = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
/** The files of each font, for the letters of most languages. The rest take the device's font. */
export const FONTS: Record<
  HelpDesign["font"],
  { body: string; head: string; weight: number; files: string[] }
> = {
  system: { body: SYSTEM, head: SYSTEM, weight: 700, files: [] },
  sans: {
    body: `"Hanken Grotesk",${SYSTEM}`,
    head: `"Hanken Grotesk",${SYSTEM}`,
    weight: 750,
    files: ["hanken-grotesk-latin"],
  },
  serif: {
    body: `"Hanken Grotesk",${SYSTEM}`,
    head: "Newsreader,Georgia,serif",
    weight: 500,
    files: ["hanken-grotesk-latin", "newsreader-latin"],
  },
  rounded: {
    body: `Nunito,${SYSTEM}`,
    head: `Nunito,${SYSTEM}`,
    weight: 800,
    files: ["nunito-latin"],
  },
};
const RADIUS_PX: Record<HelpDesign["corners"], number> = { square: 4, soft: 14, round: 22 };

/** The design as CSS variables. It holds no text of the team, so it is safe inside a page. */
export function designCss(design: HelpDesign, widgetColor: string | null): string {
  const brand = design.color ?? widgetColor ?? NAVY;
  const colors = (theme: "light" | "dark") =>
    Object.entries(palette(brand, theme))
      .map(([name, value]) => `--${name}:${value}`)
      .join(";");
  const font = FONTS[design.font];
  const look = `--r:${RADIUS_PX[design.corners]}px;--body:${font.body};--head:${font.head};--weight:${font.weight}`;
  const scheme = design.theme === "auto" ? "light dark" : design.theme;
  const first = colors(design.theme === "dark" ? "dark" : "light");
  const night =
    design.theme === "auto" ? `@media (prefers-color-scheme:dark){:root{${colors("dark")}}}` : "";
  return `:root{color-scheme:${scheme};${look};${first}}${night}`;
}
