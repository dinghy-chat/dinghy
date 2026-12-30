// The Markdown of a help article: headings, tables, nested lists, images, callouts and videos, on top
// of what a message has. The server and the operator app use it, and the widget gets its result, so
// the widget's bundle holds none of it. The result is a tree of plain values. Text stays text, and
// only the tags below come out, so nothing in an article can become markup or a script.
import { Marked, type Token, type Tokens } from "marked";

/** One element: its tag, its attributes and what it holds. */
export type ArticleElement = [
  tag: string,
  props: Record<string, string | number> | null,
  ...children: ArticleNode[],
];
export type ArticleNode = string | ArticleElement;

/** An image as the page shows it. Without a size, the page moves once it loads. */
export interface ShownImage {
  src: string;
  width?: number;
  height?: number;
}

export interface ArticleOptions {
  /** The address a link goes to, or null to leave out the link and keep its words. */
  link?: (href: string) => string | null;
  /** The image at this address, or null to show its description instead. */
  image?: (src: string) => ShownImage | null;
  /** Shows a video in the page. Without it, a video is a link. */
  hasEmbeds?: boolean;
}

/** How an article names an image it uploaded: `![A button](image:6a1f0c3e-...)`. */
export const ARTICLE_IMAGE = /^image:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** A link that is safe to open: a web page, an address, a page of the same site or a heading. */
const SAFE_HREF = /^(?:https?:\/\/|mailto:|tel:|\/(?!\/)|#)[^\s]*$/i;
/** The size after an image's address, such as `"=600x400"` or `"=600xauto"`. */
const IMAGE_SIZE = /^=(\d{1,4}|auto)x(\d{1,4}|auto)$/;
/** An ID that the author, or an import, gave a heading: `## Refunds {#refunds}`. */
const HEADING_ID = /\s*\{#([\w:.-]{1,200})\}\s*$/;
const HEADING_LEVEL_MAX = 6;

/** The marks of a callout's kind: a tip, some information or a warning. */
const CALLOUTS = ["tip", "info", "warning"] as const;
const CALLOUT = /^(\|{1,3}) (.+)(?:\n|$)/;
/** The row under a table's header, which says that a line of bars is a table and not a callout. */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\||$)/;

const VIDEOS: { page: RegExp; embed: (id: string) => string }[] = [
  {
    page: /^https:\/\/(?:(?:www\.|m\.)?youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,20})(?:[?&#]\S*)?$/,
    embed: (id) => `https://www.youtube-nocookie.com/embed/${id}`,
  },
  {
    page: /^https:\/\/(?:www\.|player\.)?vimeo\.com\/(?:video\/)?(\d{4,15})(?:[?#/]\S*)?$/,
    embed: (id) => `https://player.vimeo.com/video/${id}`,
  },
  {
    page: /^https:\/\/(?:www\.)?(?:dailymotion\.com\/(?:embed\/)?video|dai\.ly)\/(\w{4,20})(?:[?#]\S*)?$/,
    embed: (id) => `https://geo.dailymotion.com/player.html?video=${id}`,
  },
  {
    page: /^https:\/\/(?:www\.)?loom\.com\/(?:share|embed)\/([0-9a-f]{32})(?:[?#]\S*)?$/,
    embed: (id) => `https://www.loom.com/embed/${id}`,
  },
];
/** Where a page with videos lets its frames come from. */
export const VIDEO_ORIGINS = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://geo.dailymotion.com",
  "https://www.loom.com",
];

const videoOf = (href: string): string | null => {
  for (const { page, embed } of VIDEOS) {
    const id = page.exec(href)?.[1];
    if (id !== undefined) return embed(id);
  }
  return null;
};

/** An inline mark that Markdown itself does not have, or gives another meaning. */
const mark = (name: string, pattern: RegExp, sign: string) => ({
  name,
  level: "inline" as const,
  start: (source: string) => {
    const at = source.indexOf(sign);
    return at < 0 ? undefined : at;
  },
  tokenizer(this: { lexer: { inlineTokens(source: string): Token[] } }, source: string) {
    const found = pattern.exec(source);
    if (found?.[1] === undefined) return;
    return { type: name, raw: found[0], tokens: this.lexer.inlineTokens(found[1]) };
  },
});

const marked = new Marked({
  gfm: true,
  // A line break stays one, as in a message.
  breaks: true,
  extensions: [
    mark("underline", /^__(?=\S)([^\n]*?\S)__(?!_)/, "__"),
    mark("highlight", /^\+\+(?=[\p{L}\p{N}*_`[("'])([^\n]*?\S)\+\+/u, "++"),
    {
      name: "callout",
      level: "block",
      start: (source) => /(?:^|\n)\|{1,3} /.exec(source)?.index,
      tokenizer(source) {
        const first = CALLOUT.exec(source);
        if (first?.[1] === undefined) return;
        const bars = first[1];
        const lines: string[] = [];
        let raw = "";
        for (;;) {
          const line = CALLOUT.exec(source.slice(raw.length));
          if (line?.[1] !== bars || line[2] === undefined) break;
          const after = source.slice(raw.length + line[0].length).split("\n", 1)[0] ?? "";
          if (TABLE_RULE.test(after) && after.includes("-")) break;
          lines.push(line[2]);
          raw += line[0];
        }
        if (lines.length === 0) return;
        const tokens: Token[] = [];
        this.lexer.inline(lines.join("\n"), tokens);
        return { type: "callout", raw, kind: CALLOUTS[bars.length - 1], tokens };
      },
    },
  ],
});

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  rarr: "→",
  larr: "←",
  times: "×",
  euro: "€",
};
/** The characters that `&amp;`, `&#39;` and the like stand for. An unknown one stays as written. */
export const decodeEntities = (text: string): string =>
  text.includes("&")
    ? text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec, hex, name) => {
        if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
        const code = dec === undefined ? Number.parseInt(hex, 16) : Number(dec);
        return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
          ? String.fromCodePoint(code)
          : "";
      })
    : text;

/** The words of a node, with no marks. */
export const nodeText = (node: ArticleNode): string => {
  if (typeof node === "string") return node;
  const [tag, props, ...children] = node;
  if (tag === "br") return "\n";
  if (tag === "img") return String(props?.alt ?? "");
  return children.map(nodeText).join("");
};

/**
 * A heading's address in the page: its level and its words, such as `2-get-a-refund`. Crisp writes
 * them so, and a link to a heading of an imported article keeps working.
 */
export const headingId = (level: number, text: string): string => {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
  return `${level}-${words}`;
};

/** A heading of level 1, which the page's own title already is. */
const isTopHeading = (token: Token) => token.type === "heading" && token.depth === 1;

function builder({ link, image, hasEmbeds = false }: ArticleOptions, hasTopHeading: boolean) {
  const ids = new Map<string, number>();
  const uniqueId = (wanted: string) => {
    const seen = ids.get(wanted) ?? 0;
    ids.set(wanted, seen + 1);
    return seen === 0 ? wanted : `${wanted}-${seen}`;
  };
  const hrefOf = (raw: string) => {
    const href = decodeEntities(raw.trim());
    if (!SAFE_HREF.test(href)) return null;
    return link === undefined || href.startsWith("#") ? href : link(href);
  };
  const imageNode = (token: Tokens.Image): ArticleNode => {
    const alt = decodeEntities(token.text);
    const src = decodeEntities(token.href);
    const shown =
      image === undefined ? (/^https?:\/\//i.test(src) ? { src } : null) : (image(src) ?? null);
    if (shown === null) return alt;
    const [, wide, high] = IMAGE_SIZE.exec(token.title ?? "") ?? [];
    let { width, height } = shown;
    // A size the author chose, with the other side in proportion.
    const asked = { width: Number(wide), height: Number(high) };
    const ratio = width !== undefined && height !== undefined ? height / width : null;
    if (asked.width > 0) {
      height = asked.height > 0 ? asked.height : ratio === null ? undefined : asked.width * ratio;
      width = asked.width;
    } else if (asked.height > 0) {
      width = ratio === null ? undefined : asked.height / ratio;
      height = asked.height;
    }
    return [
      "img",
      {
        src: shown.src,
        alt,
        ...(width !== undefined && { width: Math.round(width) }),
        ...(height !== undefined && { height: Math.round(height) }),
        loading: "lazy",
      },
    ];
  };

  const inlines = (tokens: Token[] | undefined): ArticleNode[] =>
    joined((tokens ?? []).flatMap(inline));

  function inline(token: Token): ArticleNode[] {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
        return [[token.type, null, ...inlines(token.tokens)]];
      case "underline":
        return [["u", null, ...inlines(token.tokens)]];
      case "highlight":
        return [["mark", null, ...inlines(token.tokens)]];
      case "codespan":
        return [["code", null, token.text]];
      case "br":
        return [["br", null]];
      case "checkbox":
        return [token.checked ? "☑ " : "☐ "];
      case "image":
        return [imageNode(token as Tokens.Image)];
      case "link": {
        const children = inlines(token.tokens);
        const href = hrefOf(token.href);
        return href === null ? children : [["a", { href }, ...children]];
      }
      case "html":
        return htmlNodes(token.text);
      default:
        // A list item's text holds tokens of its own.
        return "tokens" in token && token.tokens !== undefined
          ? inlines(token.tokens)
          : [decodeEntities("text" in token ? String(token.text) : token.raw)];
    }
  }

  /** The video of a paragraph that holds only a link to one. */
  const videoIn = (tokens: Token[]): ArticleNode | null => {
    const [only, ...rest] = tokens.filter((one) => one.raw.trim() !== "");
    if (only?.type !== "link" || rest.length > 0) return null;
    const src = videoOf(decodeEntities(only.href));
    if (src === null) return null;
    const label = inlines(only.tokens).map(nodeText).join("");
    const title = label === only.href ? "Video" : label;
    return [
      "div",
      { class: "video" },
      ["iframe", { src, title, loading: "lazy", allow: "fullscreen; picture-in-picture" }],
    ];
  };

  function block(token: Token): ArticleNode[] {
    switch (token.type) {
      case "space":
      case "def":
        return [];
      case "heading": {
        const { depth, tokens } = token as Tokens.Heading;
        const children = inlines(tokens);
        const last = children.at(-1);
        const given = typeof last === "string" ? HEADING_ID.exec(last) : null;
        if (given !== null && typeof last === "string") {
          children[children.length - 1] = last.slice(0, given.index);
        }
        const text = children.map(nodeText).join("");
        // The page's own title is its one heading of level 1.
        const level = Math.min(depth + (hasTopHeading ? 1 : 0), HEADING_LEVEL_MAX);
        const id = given?.[1] ?? uniqueId(headingId(depth, text));
        return [[`h${Math.max(level, 2)}`, { id }, ...children]];
      }
      case "paragraph": {
        const { tokens } = token as Tokens.Paragraph;
        const video = hasEmbeds ? videoIn(tokens) : null;
        return [video ?? ["p", null, ...inlines(tokens)]];
      }
      case "callout":
        return [["div", { class: `callout ${token.kind}` }, ["p", null, ...inlines(token.tokens)]]];
      case "blockquote":
        return [["blockquote", null, ...blocks(token.tokens)]];
      case "code": {
        const lang = /^[\w+#.-]{1,20}/.exec(token.lang ?? "")?.[0];
        return [["pre", null, ["code", lang ? { "data-lang": lang } : null, token.text]]];
      }
      case "hr":
        return [["hr", null]];
      case "list": {
        const { ordered, start, items } = token as Tokens.List;
        const props = ordered && start !== "" && start !== 1 ? { start } : null;
        return [
          [
            ordered ? "ol" : "ul",
            props,
            ...items.map((item): ArticleElement => ["li", null, ...blocks(item.tokens)]),
          ],
        ];
      }
      case "table": {
        const { header, rows } = token as Tokens.Table;
        const cells = (tag: string, row: Tokens.TableCell[]): ArticleElement => [
          "tr",
          null,
          ...row.map(
            (cell): ArticleElement => [
              tag,
              cell.align === null ? null : { class: `is-${cell.align}` },
              ...inlines(cell.tokens),
            ],
          ),
        ];
        return [
          [
            "div",
            { class: "table" },
            [
              "table",
              null,
              ["thead", null, cells("th", header)],
              ["tbody", null, ...rows.map((row) => cells("td", row))],
            ],
          ],
        ];
      }
      case "html": {
        const shown = htmlNodes(token.text.trimEnd());
        return shown.length === 0 ? [] : [["p", null, ...shown]];
      }
      case "text":
        return "tokens" in token && token.tokens !== undefined
          ? inlines(token.tokens)
          : [decodeEntities(token.text)];
      default:
        return inline(token);
    }
  }

  const blocks = (tokens: Token[] | undefined): ArticleNode[] =>
    joined((tokens ?? []).flatMap(block));
  return blocks;
}

/** HTML in an article shows as the text it is, but for a line break and a comment. */
const htmlNodes = (html: string): ArticleNode[] =>
  /^\s*<br\s*\/?>\s*$/i.test(html)
    ? [["br", null]]
    : /^\s*<!--[\s\S]*-->\s*$/.test(html)
      ? []
      : [html];

/** Neighbouring texts as one, so the tree stays small. */
const joined = (nodes: ArticleNode[]): ArticleNode[] => {
  const out: ArticleNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (typeof node === "string" && typeof last === "string") out[out.length - 1] = last + node;
    else if (node !== "") out.push(node);
  }
  return out;
};

/** The article as a tree. */
export function parseArticle(source: string, options: ArticleOptions = {}): ArticleNode[] {
  try {
    const tokens = marked.lexer(source.replace(/\r\n?/g, "\n"));
    return builder(options, tokens.some(isTopHeading))(tokens);
  } catch (error) {
    // Marks nested many thousands deep. The words still show.
    if (error instanceof RangeError) return [["pre", null, source]];
    throw error;
  }
}

const VOID_TAGS = new Set(["br", "hr", "img"]);
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ESCAPES[char] ?? char);

/** The tree as HTML, with every character of its own text escaped. */
export function articleHtml(nodes: ArticleNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node === "string") return escapeHtml(node);
      const [tag, props, ...children] = node;
      const attributes = Object.entries(props ?? {})
        .map(([name, value]) => ` ${name}="${escapeHtml(String(value))}"`)
        .join("");
      return VOID_TAGS.has(tag)
        ? `<${tag}${attributes}>`
        : `<${tag}${attributes}>${articleHtml(children)}</${tag}>`;
    })
    .join("");
}

/** The tree as elements of Preact or React. */
export function articleElements<Node>(
  nodes: ArticleNode[],
  h: (tag: string, props: Record<string, unknown> | null, ...children: (Node | string)[]) => Node,
): (Node | string)[] {
  return nodes.map((node) => {
    if (typeof node === "string") return node;
    const [tag, props, ...children] = node;
    return h(tag, props, ...articleElements(children, h));
  });
}

export interface ArticleHeading {
  level: number;
  id: string;
  text: string;
}

/** The article's headings in order, for its table of contents. */
export const articleHeadings = (nodes: ArticleNode[]): ArticleHeading[] =>
  nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    const level = /^h([2-6])$/.exec(node[0])?.[1];
    if (level === undefined) return [];
    return [{ level: Number(level), id: String(node[1]?.id ?? ""), text: nodeText(node).trim() }];
  });

const BLOCK_TAGS = /^(?:p|h[1-6]|li|pre|tr|blockquote|div|ul|ol|table)$/;
/** The article's words on one line, up to `max` characters, for a description or a search result. */
export function articleExcerpt(nodes: ArticleNode[], max: number): string {
  let text = "";
  const add = (node: ArticleNode) => {
    if (text.length > max * 2) return;
    if (typeof node === "string") text += node;
    else if (node[0] === "br") text += " ";
    else if (node[0] !== "img" && node[0] !== "iframe") {
      for (const child of node.slice(2) as ArticleNode[]) add(child);
      if (BLOCK_TAGS.test(node[0])) text += " ";
    }
  };
  // The headings say what comes after them, which a description needs less than the first words.
  for (const node of nodes) if (typeof node === "string" || !/^h[1-6]$/.test(node[0])) add(node);
  const words = text.replace(/\s+/g, " ").trim();
  if (words.length <= max) return words;
  const cut = words.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}
