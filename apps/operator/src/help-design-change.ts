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
/** The words without their empty rows, which the server refuses. */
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

const byKey = (_: string, value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;
/** Whether 2 parts hold the same, whatever the order of their keys. The database has its own. */
const isSame = (one: unknown, other: unknown) =>
  JSON.stringify(one, byKey) === JSON.stringify(other, byKey);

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

/** The part of a change that the page of one language shows. Its links can be the main language's. */
export function shownChange(
  { texts = {}, ...look }: Partial<HelpDesign>,
  locale: string,
  main: string,
): Partial<HelpDesign> {
  const words = Object.entries(texts).filter(([one]) => one === locale || one === main);
  return words.length > 0 ? { ...look, texts: Object.fromEntries(words) } : look;
}

/** An address typed without its start, such as `acme.com` or `hi@acme.com`, with it. */
export function wholeAddress(typed: string): string {
  const url = typed.trim();
  if (url === "" || /^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return /^[^/\s]+@[^/\s]+$/.test(url) ? `mailto:${url}` : `https://${url}`;
}

/** Text small enough for an address, which has a limit: raw DEFLATE in base64url. */
export async function packed(text: string): Promise<string> {
  const small = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(small).arrayBuffer());
  const base64 = btoa(Array.from(bytes, (one) => String.fromCharCode(one)).join(""));
  return base64.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
