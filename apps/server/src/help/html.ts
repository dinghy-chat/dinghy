import {
  type ChildNode,
  type Document,
  type Element,
  isTag,
  isText,
  type ParentNode,
} from "domhandler";
import { parseDocument } from "htmlparser2";

/** Reads HTML from another tool as a tree. Nothing of it is ever shown as HTML. */
export const readHtml = (html: string): Document => parseDocument(html);

const HIDDEN_TAGS = new Set(["script", "style", "noscript", "template", "svg", "button"]);
const BLOCK_TAGS = new Set(
  "address article aside blockquote center dd details div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr iframe li main nav ol p pre section summary table ul video".split(
    " ",
  ),
);

const isBlock = (node: ChildNode): boolean => isTag(node) && BLOCK_TAGS.has(node.name);

/** Every element under a node, in the page's order. */
export function* elementsIn(node: ParentNode): Generator<Element> {
  for (const child of node.children) {
    if (!isTag(child) || HIDDEN_TAGS.has(child.name)) continue;
    yield child;
    yield* elementsIn(child);
  }
}

export function findElement(
  root: ParentNode,
  matches: (element: Element) => boolean,
): Element | undefined {
  for (const element of elementsIn(root)) if (matches(element)) return element;
  return undefined;
}

export const hasClass = (element: Element, name: string) =>
  (element.attribs.class ?? "").split(/\s+/).includes(name);

/** Each run of text that a reader sees, between 2 tags. */
export function* textsIn(node: ParentNode): Generator<string> {
  for (const child of node.children) {
    if (isText(child)) yield child.data;
    else if (isTag(child) && !HIDDEN_TAGS.has(child.name)) yield* textsIn(child);
  }
}

/** The words a reader sees, with a space between blocks. */
export function textOf(node: ParentNode): string {
  let text = "";
  const add = (parent: ParentNode) => {
    for (const child of parent.children) {
      if (isText(child)) text += child.data;
      else if (isTag(child) && !HIDDEN_TAGS.has(child.name)) {
        const isApart = isBlock(child) || child.name === "br" || /^t[dhr]$/.test(child.name);
        if (isApart) text += " ";
        add(child);
        if (isApart) text += " ";
      }
    }
  };
  add(node);
  return text.replace(/\s+/g, " ").trim();
}

/** Characters that mean something in Markdown, as the characters they are. */
const escaped = (text: string) => text.replace(/[\\`*_[\]<|~]/g, "\\$&").replace(/\+\+/g, "\\+\\+");
/** The same at the start of a line, where a few more would begin a heading, a list or a quote. */
const escapedStart = (text: string) =>
  text.replace(/^(\s*)([#>+-])(?=\s|$|[#>])/, "$1\\$2").replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2");

/** A link's or an image's address, which a space or a bracket would end early. */
const address = (href: string) =>
  href.trim().replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");

/** Puts marks around words. Markdown wants the spaces outside of them. */
const marked = (text: string, mark: string) => {
  const [, before = "", words = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];
  return words === "" ? text : `${before}${mark}${words}${mark}${after}`;
};

const MARKS: Record<string, string> = {
  strong: "**",
  b: "**",
  em: "*",
  i: "*",
  u: "__",
  ins: "__",
  mark: "++",
  del: "~~",
  s: "~~",
  strike: "~~",
};

const BREAK = "\n";

function image(element: Element): string {
  const src = element.attribs.src ?? element.attribs["data-src"] ?? "";
  if (!/^(?:https?:)?\/\//i.test(src) && !src.startsWith("/")) return "";
  const size = (side: string) => /^(\d{1,4})(?:px)?$/.exec(element.attribs[side] ?? "")?.[1];
  const [width, height] = [size("width"), size("height")];
  const title = width === undefined ? "" : ` "=${width}x${height ?? "auto"}"`;
  const alt = (element.attribs.alt ?? "").replace(/\s+/g, " ").trim();
  return `![${escaped(alt)}](${address(src)}${title})`;
}

function inline(node: ChildNode): string {
  if (isText(node)) return escaped(node.data.replace(/\s+/g, " "));
  if (!isTag(node) || HIDDEN_TAGS.has(node.name)) return "";
  if (node.name === "br") return BREAK;
  if (node.name === "img") return image(node);
  if (node.name === "code" || node.name === "kbd" || node.name === "samp") {
    const text = textOf(node);
    const ticks = text.includes("`") ? "``" : "`";
    return text === "" ? "" : `${ticks}${text}${ticks}`;
  }
  const inside = inlines(node.children);
  if (node.name === "a") {
    const href = node.attribs.href ?? "";
    const words = inside.trim();
    if (words === "" || !/^(?:https?:|mailto:|tel:|\/|#)/i.test(href)) return inside;
    return marked(inside, "\0").replace(/\0([\s\S]*)\0/, (_, text: string) => {
      // A break inside a link's words would end the paragraph's line in its middle.
      return `[${text.replaceAll(BREAK, " ")}](${address(href)})`;
    });
  }
  const mark = MARKS[node.name];
  if (mark === undefined) return inside;
  // A mark cannot go over a line's end.
  return inside
    .split(BREAK)
    .map((line) => marked(line, mark))
    .join(BREAK);
}

const inlines = (nodes: ChildNode[]): string => nodes.map(inline).join("");

/** Inline words as a paragraph, with no space at a line's ends. */
const paragraph = (words: string) =>
  words
    .split(BREAK)
    .map((line) => escapedStart(line.replace(/[^\S\n]+/g, " ").trim()))
    .join(BREAK)
    .replace(/^\n+|\n+$/g, "")
    // Two breaks in a row begin a new paragraph, as the page shows them.
    .replace(/\n{2,}/g, "\n\n");

const indented = (text: string, by: string) =>
  text
    .split("\n")
    .map((line, index) => (index === 0 || line === "" ? line : by + line))
    .join("\n");

function list(element: Element): string {
  const isOrdered = element.name === "ol";
  let number = Number(element.attribs.start ?? 1) || 1;
  const items: string[] = [];
  for (const child of element.children) {
    if (!isTag(child)) continue;
    // Some editors put a nested list beside its item, not in it.
    if ((child.name === "ul" || child.name === "ol") && items.length > 0) {
      items.push(`${items.pop()}\n${isOrdered ? "   " : "  "}${indented(list(child), "  ")}`);
      continue;
    }
    const marker = isOrdered ? `${number}. ` : "- ";
    number += 1;
    const parts = blocks(child.children);
    const isTight = parts.every((part, index) => index === 0 || /^(?:- |\d+\. )/.test(part));
    items.push(marker + indented(parts.join(isTight ? "\n" : "\n\n"), " ".repeat(marker.length)));
  }
  return items.join("\n");
}

function table(element: Element): string[] {
  const rows = [...elementsIn(element)].filter((one) => one.name === "tr");
  const cells = rows.map((row) =>
    row.children
      .filter(isTag)
      .map((cell) => blocks(cell.children).join("\n").trim().replace(/\n+/g, "<br>")),
  );
  const width = Math.max(0, ...cells.map((row) => row.length));
  if (width === 0) return [];
  // One cell is a box around other content, not a table.
  if (width === 1 && cells.length === 1) {
    const only = rows[0]?.children.find(isTag);
    return only === undefined ? [] : blocks(only.children);
  }
  const line = (row: string[]) =>
    `| ${Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ")} |`;
  const [head = [], ...body] = cells;
  return [
    [line(head), line(Array.from({ length: width }, () => "---")), ...body.map(line)].join("\n"),
  ];
}

const CALLOUT_KINDS: [RegExp, string][] = [
  [/warning|danger|caution|important|alert/, "|||"],
  [/callout|note|info/, "||"],
  [/tip|success|hint/, "|"],
];
/** The marks of a colored box, by the names that Zendesk's and Intercom's editors give it. */
const calloutMark = (element: Element) => {
  const names = (element.attribs.class ?? "").toLowerCase().split(/[\s_-]+/);
  return CALLOUT_KINDS.find(([kind]) => names.some((name) => kind.exec(name)?.[0] === name))?.[1];
};

function block(element: Element): string[] {
  const { name, attribs, children } = element;
  const level = /^h([1-6])$/.exec(name)?.[1];
  if (level !== undefined) {
    const words = inlines(children).replaceAll(BREAK, " ").replace(/\s+/g, " ").trim();
    if (words === "") return [];
    // Links to a heading from this page and others hold the ID the old tool gave it.
    const id = /^[\w:.-]{1,200}$/.test(attribs.id ?? "") ? ` {#${attribs.id}}` : "";
    return [`${"#".repeat(Number(level))} ${words}${id}`];
  }
  switch (name) {
    case "hr":
      return ["---"];
    case "ul":
    case "ol": {
      const items = list(element);
      return items === "" ? [] : [items];
    }
    case "table":
      return table(element);
    case "pre": {
      let text = "";
      const add = (node: ParentNode) => {
        for (const child of node.children) {
          if (isText(child)) text += child.data;
          else if (isTag(child)) {
            if (child.name === "br") text += "\n";
            add(child);
          }
        }
      };
      add(element);
      const fence = text.includes("```") ? "~~~~" : "```";
      return text.trim() === "" ? [] : [`${fence}\n${text.replace(/^\n|\s+$/g, "")}\n${fence}`];
    }
    case "blockquote":
      return [
        blocks(children)
          .join("\n\n")
          .split("\n")
          .map((line) => `> ${line}`.trimEnd())
          .join("\n"),
      ];
    case "iframe":
    case "video": {
      const source =
        attribs.src ?? findElement(element, (one) => one.name === "source")?.attribs.src;
      const src = source?.replace(/^\/\//, "https://");
      if (src === undefined || !/^https?:\/\//i.test(src)) return [];
      return [`[${escaped(attribs.title?.trim() || "Video")}](${address(src)})`];
    }
    case "summary":
      return [marked(inlines(children).replaceAll(BREAK, " ").trim(), "**")];
    default: {
      const parts = blocks(children);
      const mark = parts.length === 0 ? undefined : calloutMark(element);
      if (mark === undefined) return parts;
      // A box holds lines of text. One with a list or a table in it stays a quote.
      const holdsOnlyText = parts.every((part) => !/^(?:#|- |\d+\. |\||>|```|~~~)/.test(part));
      return [
        parts
          .join(holdsOnlyText ? "\n" : "\n\n")
          .split("\n")
          .map((line) => (holdsOnlyText ? `${mark} ${line}` : `> ${line}`.trimEnd()))
          .join("\n"),
      ];
    }
  }
}

/** A node's content as blocks of Markdown. Words between two blocks are a paragraph. */
function blocks(nodes: ChildNode[]): string[] {
  const out: string[] = [];
  let words: ChildNode[] = [];
  const flush = () => {
    const text = paragraph(inlines(words));
    if (text !== "") out.push(text);
    words = [];
  };
  for (const node of nodes) {
    if (isTag(node) && (isBlock(node) || holdsBlock(node))) {
      flush();
      out.push(...(isBlock(node) ? block(node) : blocks(node.children)));
    } else words.push(node);
  }
  flush();
  return out;
}

/** A `span` or a link around whole blocks, which some editors write. */
const holdsBlock = (element: Element): boolean =>
  element.children.some((child) => isBlock(child) || (isTag(child) && holdsBlock(child)));

/**
 * HTML from another tool's editor as the Markdown of a help article. An image or a file with no
 * domain gets the one of `origin`.
 */
export function markdownOf(html: string, origin?: string): string {
  const root = readHtml(html);
  if (origin !== undefined) {
    for (const { name, attribs } of elementsIn(root)) {
      const { src, href } = attribs;
      if (name === "img" && src?.startsWith("/") && URL.canParse(src, origin)) {
        attribs.src = new URL(src, origin).href;
      }
      if (href?.startsWith("/") && href.includes("/article_attachments/")) {
        attribs.href = origin + href;
      }
    }
  }
  return blocks(root.children).join("\n\n");
}

/** The words of a text, with no case and no marks between them. */
export const words = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export const sameWords = (one: string, other: string) =>
  words(one).join(" ") === words(other).join(" ");

/** How many words of `wanted` are not in `text`. A word that comes twice must be there twice. */
export function missingWords(wanted: string, text: string): { missing: number; total: number } {
  const left = new Map<string, number>();
  for (const word of words(text)) left.set(word, (left.get(word) ?? 0) + 1);
  const all = words(wanted);
  let missing = 0;
  for (const word of all) {
    const count = left.get(word) ?? 0;
    if (count === 0) missing += 1;
    else left.set(word, count - 1);
  }
  return { missing, total: all.length };
}
