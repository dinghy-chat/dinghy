// How a team's help center looks. The server draws the pages with it, and the operator app has the
// form. The widget does not use it.
import type { HelpIcon } from "./help-icons.ts";

/**
 * - `spotlight`: a large search over cards, one for each category.
 * - `guide`: the categories beside every page, as documentation has them.
 * - `cover`: a photo behind the search, then articles with their pictures.
 */
export const HELP_TEMPLATES = ["spotlight", "guide", "cover"] as const;
export type HelpTemplate = (typeof HELP_TEMPLATES)[number];
/** `auto` follows the reader's device. */
export const HELP_THEMES = ["light", "dark", "auto"] as const;
export const HELP_HEADERS = ["color", "plain", "image"] as const;
export type HelpHeader = (typeof HELP_HEADERS)[number];
/** `system` is the font of the reader's device. */
export const HELP_FONTS = ["system", "sans", "serif", "rounded"] as const;
export const HELP_CORNERS = ["square", "soft", "round"] as const;

export const HELP_POPULAR_MAX = 6;
export const HELP_SUGGESTIONS_MAX = 4;
export const HELP_HEADER_LINKS_MAX = 5;
export const HELP_FOOTER_LINKS_MAX = 8;
export const HELP_HEADLINE_MAX = 100;
export const HELP_LABEL_MAX = 40;
export const HELP_LINK_MAX = 300;

export interface HelpLink {
  label: string;
  url: string;
}

/** The team's own words on the pages of one language. */
export interface HelpTexts {
  /** Empty for the default one, "How can we help?". */
  headline: string;
  /** Searches to try, under the search field. */
  suggestions: string[];
  headerLinks: HelpLink[];
  /** The one header link that shows as a button. */
  button: HelpLink | null;
  footerLinks: HelpLink[];
}

export interface HelpDesign {
  template: HelpTemplate;
  /** Null takes the widget's main color. */
  color: string | null;
  theme: (typeof HELP_THEMES)[number];
  header: HelpHeader;
  /** The uploaded photo of the `image` header. */
  headerImageId: string | null;
  font: (typeof HELP_FONTS)[number];
  corners: (typeof HELP_CORNERS)[number];
  /** The icon of a category, by the ID that its translations share. */
  icons: Record<string, HelpIcon>;
  /** The popular articles in order, by the ID that their translations share. */
  popular: string[];
  /** By language, such as `en`. */
  texts: Record<string, HelpTexts>;
}

/** The look each template starts with. */
export const TEMPLATE_LOOKS: Record<
  HelpTemplate,
  Pick<HelpDesign, "header" | "font" | "corners">
> = {
  spotlight: { header: "color", font: "sans", corners: "soft" },
  guide: { header: "plain", font: "sans", corners: "soft" },
  cover: { header: "image", font: "serif", corners: "square" },
};

export const NO_HELP_TEXTS: HelpTexts = {
  headline: "",
  suggestions: [],
  headerLinks: [],
  button: null,
  footerLinks: [],
};

/** The words with each language that has none left out. */
export const chosenTexts = (texts: HelpDesign["texts"]): HelpDesign["texts"] =>
  Object.fromEntries(
    Object.entries(texts).filter(
      ([, { headline, suggestions, headerLinks, button, footerLinks }]) =>
        headline !== "" ||
        button !== null ||
        [suggestions, headerLinks, footerLinks].some((list) => list.length > 0),
    ),
  );

export const DEFAULT_HELP_DESIGN: HelpDesign = {
  template: "spotlight",
  color: null,
  theme: "light",
  ...TEMPLATE_LOOKS.spotlight,
  headerImageId: null,
  icons: {},
  popular: [],
  texts: {},
};
