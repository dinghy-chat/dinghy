import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Token, type Tokens, Marked } from "marked";
import {
  type CodeLanguage,
  type CodeLine,
  highlight,
  isCodeLanguage,
} from "../packages/widget/src/highlight.ts";
import { frontMatter, ILLUSTRATIONS, type Page, PUBLIC, rewriteLink } from "./pages.ts";

export const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** GitHub's heading IDs, so links written for GitHub land on the same section here. */
const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

const CODE_LABELS: Record<CodeLanguage, string> = {
  sh: "Terminal",
  html: "HTML",
  css: "CSS",
  js: "JavaScript",
  ts: "TypeScript",
  json: "JSON",
  nginx: "nginx",
  text: "Text",
};

const PROMPT_CLASS: Record<CodeLine["prompt"], string> = {
  command: "term-line",
  continued: "term-line term-more",
  none: "term-note",
};

function lineHtml(line: CodeLine, language: CodeLanguage): string {
  const html = line.tokens
    .map(({ kind, text }) => (kind ? `<span class="code-${kind}">${escape(text)}</span>` : escape(text)))
    .join("");
  return language === "sh" ? `<span class="${PROMPT_CLASS[line.prompt]}">${html}</span>` : html;
}

/** Fences the highlighter does not name: each is colored as a language it knows, under its own label. */
const ALIASES: Record<string, [CodeLanguage, string]> = {
  jsx: ["js", "JavaScript"],
  tsx: ["ts", "TypeScript"],
  astro: ["html", "Astro"],
  liquid: ["html", "Liquid"],
  php: ["html", "PHP"],
  python: ["text", "Python"],
  go: ["text", "Go"],
  template: ["text", "Template"],
};

function codeBlock(text: string, fence: string, id: string): string {
  const [lang, label] = ALIASES[fence] ?? [fence, undefined];
  if (!isCodeLanguage(lang)) throw new Error(`A code block has no known language: "${fence}".`);
  const lines = highlight(text, lang).filter(
    (line) => lang !== "sh" || line.tokens.some((token) => token.text.trim()),
  );
  const body = lines.map((line) => lineHtml(line, lang));
  // A reply template wraps like prose instead of scrolling sideways.
  const kind = lang === "sh" ? "" : fence === "template" ? " terminal-plain terminal-text" : " terminal-plain";
  return `<div class="terminal doc-code${kind}">
<div class="terminal-bar"><span>${label ?? CODE_LABELS[lang]}</span><button class="copy" type="button" data-copy="${id}"><span data-copy-label>Copy</span></button></div>
<pre class="terminal-code" id="${id}"><code>${body.join("\n")}</code></pre>
</div>\n`;
}

/** Reads a PNG's or WebP's size from its header, so the page saves the image's room before it loads. */
function imageSize(file: string): [number, number] {
  const header = readFileSync(file);
  if (header.toString("ascii", 0, 4) !== "RIFF") return [header.readUInt32BE(16), header.readUInt32BE(20)];
  // WebP stores the size by chunk type: https://developers.google.com/speed/webp/docs/riff_container
  const chunk = header.toString("ascii", 12, 16);
  if (chunk === "VP8X") return [header.readUIntLE(24, 3) + 1, header.readUIntLE(27, 3) + 1];
  if (chunk === "VP8L") {
    const bits = header.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  return [header.readUInt16LE(26) & 0x3fff, header.readUInt16LE(28) & 0x3fff];
}

export interface Rendered {
  title: string;
  lede: string;
  html: string;
  sections: { id: string; text: string }[];
  images: string[];
  /** The questions under a "FAQ" or "Questions…" heading, each from its heading or summary and the text under it. */
  faqs: { question: string; answer: string }[];
}

/** A quote under a bold "Before" or "After" line shows as a chat reply, with the line as its label. */
function chatQuotes(html: string): string {
  let index = 0;
  return html.replace(/<p><strong>(Before|After)<\/strong><\/p>\n<blockquote>/g, (_match, label: string) => {
    const kind = `is-${label.toLowerCase()}`;
    if (label === "Before") return `<p class="chat-label ${kind}">${label}</p>\n<blockquote class="${kind}">`;
    const id = `reply-${++index}`;
    return `<p class="chat-label ${kind}">${label}</p><button class="copy-reply" type="button" data-copy="${id}"><span data-copy-label>Copy reply</span></button>\n<blockquote id="${id}" class="${kind}">`;
  });
}

export function render(page: Page): Rendered {
  const liftLede = !page.description || page.path === "/pricing";
  const sections: { id: string; text: string }[] = [];
  const images: string[] = [];
  const seen = new Map<string, number>();
  let blocks = 0;
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const base = slugify(plain(inner));
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        if (depth === 2) sections.push({ id, text: plain(inner) });
        return `<h${depth} id="${id}"><a class="heading-link" href="#${id}">${inner}</a></h${depth}>\n`;
      },
      code({ text, lang }) {
        blocks += 1;
        return codeBlock(text, (lang ?? "").split(/\s/)[0] ?? "", `code-${blocks}`);
      },
      link({ href, tokens }) {
        const target = rewriteLink(href, page);
        const inner = this.parser.parseInline(tokens);
        return `<a href="${escape(target)}">${inner}</a>`;
      },
      image({ href, text }) {
        const target = rewriteLink(href, page);
        // An illustration already lives in site/public. Any other image is copied there.
        const isPublic = target.startsWith("/img/");
        if (!isPublic) images.push(target.slice(1));
        const [width, height] = imageSize(isPublic ? join(PUBLIC, target) : target.slice(1));
        const cls = target.startsWith(ILLUSTRATIONS) ? ' class="illustration"' : "";
        return `<img${cls} src="${escape(target)}" width="${width}" height="${height}" alt="${escape(text)}" loading="lazy">`;
      },
      codespan({ text }) {
        // A short name never breaks across lines. A long value, such as a URL, may.
        const long = text.length > 32 ? ' class="code-long"' : "";
        return `<code${long}>${escape(text)}</code>`;
      },
      table(token: Tokens.Table) {
        const inline = (item: Tokens.TableCell) => this.parser.parseInline(item.tokens);
        const labels = token.header.map((item) => escape(plain(inline(item))));
        // A column or a row about Dinghy stands out, and a cell that starts with a price reads as one.
        const ours = (text: string) => /^Dinghy\b/.test(text);
        const column = labels.findIndex((label, index) => index > 0 && ours(label));
        const cls = (...names: (string | false)[]) => {
          const list = names.filter(Boolean).join(" ");
          return list ? ` class="${list}"` : "";
        };
        const head = token.header
          .map(
            (item, index) =>
              `<th scope="col"${cls(index === column && "is-us", (labels[index] ?? "").length <= 12 && "nowrap")}>${inline(item) || "Feature"}</th>`,
          )
          .join("");
        // On a phone, each row stacks, and each cell after the first shows its column's name.
        const rows = token.rows
          .map((row) => {
            const mine = column < 0 && ours(plain(inline(row[0] as Tokens.TableCell)));
            const cells = row
              .map((item, index) => {
                const html = inline(item);
                const text = plain(html);
                const price = index > 0 && /^\$\d/.test(text) && text.length <= 45 && !text.includes(". ");
                const short = price && text.length <= 14;
                return `<td${cls(index === column && "is-us", price && "cell-price", short && "nowrap")} data-label="${labels[index]}">${html}</td>`;
              })
              .join("");
            return `<tr${cls(mine && "is-us")}>${cells}</tr>`;
          })
          .join("\n");
        return `<div class="doc-table"><table>\n<thead><tr>${head}</tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table></div>\n`;
      },
    },
  });
  const { body: source } = frontMatter(readFileSync(page.file, "utf8"));
  const tokens: Token[] = marked.lexer(source);
  const titleAt = tokens.findIndex((token) => token.type === "heading" && token.depth === 1);
  const title = tokens[titleAt]?.type === "heading" ? (tokens[titleAt] as Tokens.Heading).text : "";
  const next = tokens.slice(titleAt + 1).findIndex((token) => token.type !== "space");
  const ledeAt = titleAt + 1 + next;
  const ledeToken = tokens[ledeAt];
  const isLede =
    liftLede &&
    ledeToken?.type === "paragraph" &&
    !(ledeToken as Tokens.Paragraph).tokens.some((token) => token.type === "image");
  const lede = isLede ? marked.parseInline((ledeToken as Tokens.Paragraph).text) : "";
  const body = tokens.filter((_, index) => index !== titleAt && (!lede || index !== ledeAt));
  const html = chatQuotes(marked.parser(body));
  return { title, lede: typeof lede === "string" ? lede : "", html, sections, images, faqs: faqsOf(body) };
}

/** The headings that start a page's FAQ section. */
const FAQ_HEADINGS = new Set(["FAQ", "Questions", "Questions people ask"]);

/** A renderer with no page state, for the structured data: the page's own one numbers code blocks and
 * collects sections and images. */
const PLAIN_MARKED = new Marked({ gfm: true });

/** The FAQ section's questions, each from its heading or summary and the text under it. */
function faqsOf(tokens: Token[]): Rendered["faqs"] {
  const start = tokens.findIndex(
    (token) => token.type === "heading" && token.depth === 2 && FAQ_HEADINGS.has(token.text),
  );
  if (start < 0) return [];
  const faqs: { question: Token; answer: Token[] }[] = [];
  for (const token of tokens.slice(start + 1)) {
    if (token.type === "heading" && token.depth <= 2) break;
    const heading = token.type === "heading" && token.depth === 3;
    const summary = token.type === "html" && token.text.includes("<summary>");
    if (heading || summary) {
      faqs.push({ question: token, answer: [] });
    } else faqs.at(-1)?.answer.push(token);
  }
  const text = (tokens: Token[]) => plain(PLAIN_MARKED.parser(tokens)).replace(/\s+/g, " ").trim();
  return faqs
    .map(({ question, answer }) => ({ question: text([question]), answer: text(answer) }))
    .filter((faq) => faq.answer);
}
