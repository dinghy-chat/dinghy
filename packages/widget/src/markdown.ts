// The small Markdown that messages use: **bold**, *italic*, `code`, fenced code, [links](url), bare
// links, lists, > quotes and line breaks. No HTML, images or headings. The parser builds a tree of plain
// values, and each renderer writes text as text, so nothing in a message can become markup.

/** A run of text, or a formatted part of it. Text keeps its line breaks, for `white-space`. */
type Inline =
  | string
  | { tag: "strong" | "em"; children: Inline[] }
  | { tag: "code"; text: string }
  | { tag: "a"; href: string; children: Inline[] };

export type Block =
  | { tag: "p"; children: Inline[] }
  | { tag: "blockquote"; children: Inline[] }
  | { tag: "pre"; text: string }
  | { tag: "ul" | "ol"; items: Inline[][]; start: number };

/** Bold inside italic inside a link is plenty, and a limit stops a stack of markers. */
const MAX_DEPTH = 4;
export const SAFE_LINK = /^(https?:\/\/|mailto:)[^\s]+$/i;
// A bare link stops before trailing punctuation, so "see https://a.example." keeps its period.
const BARE_LINK = /https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]]/iy;
export const FENCE = /^\s*```/;
const LIST_ITEM = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;
const QUOTE = /^\s*> ?(.*)$/;

/** Reads the formatting inside one paragraph or list item. */
function inline(source: string, depth = 0): Inline[] {
  const parts: Inline[] = [];
  let text = "";
  const add = (part: Inline) => {
    if (text !== "") parts.push(text);
    text = "";
    parts.push(part);
  };
  // The next "](" with its ")", and the next "]", found once and kept for every "[" before them,
  // so a message of many brackets takes one pass and not one search per bracket. -2 is not yet
  // searched, and -1 is none left.
  let middle = -2;
  let end = -1;
  let isSafe = false;
  let close = -2;
  for (let at = 0; at < source.length; ) {
    const char = source[at];
    if (char === "`") {
      const end = source.indexOf("`", at + 1);
      if (end > at + 1) {
        add({ tag: "code", text: source.slice(at + 1, end) });
        at = end + 1;
        continue;
      }
    } else if (char === "*" && depth < MAX_DEPTH) {
      const mark = source[at + 1] === "*" ? "**" : "*";
      const from = at + mark.length;
      let end = source.indexOf(mark, from + 1);
      // In `***both***` the bold holds an italic, an odd star inside, so it closes after its star.
      const isItalicOpen = source.slice(from, end).split("*").length % 2 === 0;
      if (mark === "**" && end > 0 && source[end + 2] === "*" && isItalicOpen) end++;
      // Like Markdown, a marker next to a space is a plain star, as in "2 * 3 * 4".
      if (end > 0 && source[from]?.trim() && source[end - 1]?.trim()) {
        add({
          tag: mark === "**" ? "strong" : "em",
          children: inline(source.slice(from, end), depth + 1),
        });
        at = end + mark.length;
        continue;
      }
    } else if (char === "[" && depth < MAX_DEPTH) {
      if (middle !== -1 && middle < at) {
        middle = source.indexOf("](", at);
        end = middle < 0 ? -1 : source.indexOf(")", middle);
        isSafe = end > 0 && SAFE_LINK.test(source.slice(middle + 2, end));
      }
      if (close !== -1 && close <= at) close = source.indexOf("]", at + 1);
      // The label holds no "]" when the first one after this "[" is the one that starts "](".
      if (isSafe && middle > at + 1 && close === middle) {
        const href = source.slice(middle + 2, end);
        add({ tag: "a", href, children: inline(source.slice(at + 1, middle), depth + 1) });
        at = end + 1;
        continue;
      }
    } else if ((char === "h" || char === "H") && !/\w/.test(source[at - 1] ?? "")) {
      BARE_LINK.lastIndex = at;
      const found = BARE_LINK.exec(source)?.[0];
      if (found !== undefined) {
        add({ tag: "a", href: found, children: [found] });
        at += found.length;
        continue;
      }
    }
    text += char;
    at += 1;
  }
  if (text !== "") parts.push(text);
  return parts;
}

/** Whether the parser makes the whole address a link with no brackets around it. */
export function isBareLink(href: string): boolean {
  BARE_LINK.lastIndex = 0;
  return BARE_LINK.exec(href)?.[0] === href;
}

/** Whether a link's words are only its bare address, as the parser makes them. */
export const isBareLinkText = (href: string, children: readonly unknown[]): boolean =>
  children.length === 1 && children[0] === href && isBareLink(href);

/** A quick test before the parse, which most drafts do not need. */
const HAS_WEB_ADDRESS = /https?:\/\//i;

/**
 * The first link that a message writes as its bare address, outside code and quotes, or null. Only
 * this link gets a preview card.
 */
export function firstBareLink(source: string): string | null {
  if (!HAS_WEB_ADDRESS.test(source)) return null;
  const find = (parts: Inline[]): string | null => {
    for (const part of parts) {
      if (typeof part === "string" || part.tag === "code") continue;
      if (part.tag === "a" && isBareLinkText(part.href, part.children)) return part.href;
      const found = part.tag === "a" ? null : find(part.children);
      if (found !== null) return found;
    }
    return null;
  };
  for (const block of parseMarkdown(source)) {
    const items =
      block.tag === "p"
        ? [block.children]
        : block.tag === "ul" || block.tag === "ol"
          ? block.items
          : [];
    for (const item of items) {
      const found = find(item);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Splits a message into paragraphs, code blocks and lists. */
export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ tag: "p", children: inline(paragraph.join("\n")) });
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (FENCE.test(line)) {
      endParagraph();
      const code: string[] = [];
      while (index + 1 < lines.length && !FENCE.test(lines[index + 1] ?? "")) {
        index += 1;
        code.push(lines[index] ?? "");
      }
      index += 1;
      blocks.push({ tag: "pre", text: code.join("\n") });
      continue;
    }
    // Lines that start with > in a row make one quote.
    if (QUOTE.test(line)) {
      endParagraph();
      const quoted: string[] = [];
      for (; QUOTE.test(lines[index] ?? ""); index += 1) {
        quoted.push(QUOTE.exec(lines[index] ?? "")?.[1] ?? "");
      }
      index -= 1;
      blocks.push({ tag: "blockquote", children: inline(quoted.join("\n")) });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      endParagraph();
      const tag = item[1] === undefined ? "ul" : "ol";
      const last = blocks.at(-1);
      const content = inline(item[2] ?? "");
      if (last?.tag === tag) last.items.push(content);
      else blocks.push({ tag, items: [content], start: Number(item[1] ?? 1) });
      continue;
    }
    if (line.trim() === "") endParagraph();
    else paragraph.push(line);
  }
  endParagraph();
  return blocks;
}

/** createElement from Preact or React: a tag, its props and its children. */
export type CreateElement<Node> = (
  tag: string,
  props: Record<string, unknown> | null,
  ...children: (Node | string)[]
) => Node;

const LINK_PROPS = { target: "_blank", rel: "noopener noreferrer" };

/** The message as elements, for the widget and the operator app. Text stays text. */
export function renderMarkdown<Node>(source: string, h: CreateElement<Node>): (Node | string)[] {
  const inlines = (parts: Inline[]): (Node | string)[] =>
    parts.map((part) =>
      typeof part === "string"
        ? part
        : part.tag === "code"
          ? h("code", null, part.text)
          : part.tag === "a"
            ? h("a", { ...LINK_PROPS, href: part.href }, ...inlines(part.children))
            : h(part.tag, null, ...inlines(part.children)),
    );
  return parseMarkdown(source).map((block) =>
    block.tag === "p" || block.tag === "blockquote"
      ? h(block.tag, null, ...inlines(block.children))
      : block.tag === "pre"
        ? h("pre", null, h("code", null, block.text))
        : h(
            block.tag,
            block.tag === "ol" && block.start !== 1 ? { start: block.start } : null,
            ...block.items.map((item) => h("li", null, ...inlines(item))),
          ),
  );
}

/** The message's words without their marks, keeping its line breaks, as a quote shows it. */
export function plainText(source: string): string {
  const h: CreateElement<string> = (tag, _props, ...children) =>
    children.join(tag === "ul" || tag === "ol" ? "\n" : "");
  return renderMarkdown(source, h).join("\n").trim();
}

/** The message's words without their marks, on one line, for a preview. */
export const markdownText = (source: string): string => plainText(source).replace(/\s+/g, " ");

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text for HTML, with every character that could start markup escaped. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? "");

/**
 * The message as HTML, for an email and for the operator's composer. Every character of the
 * message's own text is escaped.
 */
export function markdownHtml(source: string): string {
  type Html = { html: string };
  const text = (part: string | Html) =>
    typeof part === "string" ? escapeHtml(part).replace(/\n/g, "<br>") : part.html;
  const h: CreateElement<Html> = (tag, props, ...children) => {
    const attributes = Object.entries(props ?? {})
      .map(([name, value]) => ` ${name}="${escapeHtml(String(value))}"`)
      .join("");
    return { html: `<${tag}${attributes}>${children.map(text).join("")}</${tag}>` };
  };
  return renderMarkdown(source, h).map(text).join("");
}
