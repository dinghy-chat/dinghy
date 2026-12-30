import {
  type HelpDesign,
  type HelpLink,
  type HelpTemplate,
  type HelpTexts,
  NO_HELP_TEXTS,
  TEMPLATE_LOOKS,
} from "../../../packages/widget/src/help-design.ts";

/**
 * The design with another template. The header, font and corners take the new template's, unless
 * the team chose its own.
 */
export function withTemplate(design: HelpDesign, template: HelpTemplate): HelpDesign {
  const from = TEMPLATE_LOOKS[design.template];
  const to = TEMPLATE_LOOKS[template];
  const header = design.header === from.header ? to.header : design.header;
  return {
    ...design,
    template,
    // This template shows no photo.
    header: template === "guide" && header === "image" ? "color" : header,
    font: design.font === from.font ? to.font : design.font,
    corners: design.corners === from.corners ? to.corners : design.corners,
  };
}

/** A link with a text and an address that a page can have. */
export const isWhole = (link: HelpLink) =>
  link.label.trim() !== "" && /^(?:https?|mailto):/.test(link.url) && URL.canParse(link.url);
const isBlank = (link: HelpLink) => link.label.trim() === "" && link.url.trim() === "";

const everyLink = () => true;
/**
 * The words without their empty rows, which the server refuses. The keys come in one order, as the
 * database gives them in its own.
 */
function wordsOf(texts: HelpTexts, keep: (link: HelpLink) => boolean): HelpTexts {
  const kept = (links: HelpLink[]) =>
    links.filter(keep).map(({ label, url }) => ({ label: label.trim(), url: url.trim() }));
  return {
    headline: texts.headline.trim(),
    suggestions: texts.suggestions.map((one) => one.trim()).filter((one) => one !== ""),
    headerLinks: kept(texts.headerLinks),
    button: kept(texts.button === null ? [] : [texts.button])[0] ?? null,
    footerLinks: kept(texts.footerLinks),
  };
}

const isSame = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

/** The parts of `design` that differ from the saved one, with the words of the changed languages. */
export function designChange(
  saved: HelpDesign,
  design: HelpDesign,
  keep: (link: HelpLink) => boolean = (link) => !isBlank(link),
): Partial<HelpDesign> {
  const { texts, ...look } = design;
  const change: Partial<HelpDesign> = Object.fromEntries(
    Object.entries(look).filter(([key, value]) => !isSame(saved[key as keyof HelpDesign], value)),
  );
  const words = Object.entries(texts)
    .map(([locale, own]) => [locale, wordsOf(own, keep)] as const)
    .filter(
      ([locale, own]) => !isSame(wordsOf(saved.texts[locale] ?? NO_HELP_TEXTS, everyLink), own),
    );
  return words.length > 0 ? { ...change, texts: Object.fromEntries(words) } : change;
}

/** An address typed without its start, such as `acme.com` or `hi@acme.com`, with it. */
export function wholeAddress(typed: string): string {
  const url = typed.trim();
  if (url === "" || /^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return /^[^/\s]+@[^/\s]+$/.test(url) ? `mailto:${url}` : `https://${url}`;
}
