import { readFileSync, readdirSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { UPDATES } from "../apps/operator/src/updates.ts";

export const REPO = "https://github.com/dinghy-chat/dinghy";
export const SITE = "https://dinghy.chat";
export const PUBLIC = "site/public";
/** Illustrations show with no frame. Each has a smaller copy in cards/ for the cards that link to its page. */
export const ILLUSTRATIONS = "/img/illustrations/";
const CONTENT = "site/content";
/** The folders this script owns. It empties them before it writes. */
export const OWNED_DIRS = ["docs", "for", "compare", "tools", "templates", "guides", "switch", "blog", "changelog"].map((dir) => join(PUBLIC, dir));

export interface Page {
  kind: "docs" | "content";
  /** The Markdown file, from the repository root. */
  file: string;
  /** The page's address on the site. */
  path: string;
  nav: string;
  group: string;
  /** The page's summary, under its title. Without it, the doc's first paragraph moves there. */
  description?: string | undefined;
  /** The browser title of a content page. A docs page's comes from its nav label. */
  title?: string | undefined;
  /** Content dates as YYYY-MM-DD. */
  date?: string | undefined;
  updated?: string | undefined;
  priceChecked?: string | undefined;
  topic?: string | undefined;
  related?: string[] | undefined;
  /** For content pages: the short line and the optional chip on the cards that link here. */
  card?: string | undefined;
  stat?: string | undefined;
  /** For a page that compares Dinghy with one tool: its name, the answer in short, and its price for each team size. */
  versus?: { name: string; verdict: string; prices: { size: string; price: string }[] } | undefined;
  /** For content pages: a logo in site/public/img/logos, by file name without .svg. */
  logo?: string | undefined;
  /** For content pages: an illustration in site/public/img/illustrations/cards, by file name without .webp. */
  image?: string | undefined;
  /** For content pages: the headline on the share image, when the page's heading is too long for it. */
  share?: string | undefined;
  order: number;
}

interface DocEntry {
  source: string;
  slug: string;
  nav: string;
  group: string;
  description?: string;
}

/** The docs pages in sidebar order. An empty slug is the docs home, at /docs/. */
const DOCS: DocEntry[] = [
  { source: "README.md", slug: "", nav: "Overview", group: "" },
  {
    source: "self-hosting.md",
    slug: "self-hosting",
    nav: "Self-hosting",
    group: "Get started",
    description:
      "Run Dinghy on one small Linux server. One install script, no third-party account and no API key.",
  },
  {
    source: "add-to-your-site.md",
    slug: "add-to-your-site",
    nav: "Add the chat to your site",
    group: "Get started",
    description:
      "Put the Dinghy chat on your website with one tag. Set its colors, open it from your own button and show who is chatting.",
  },
  {
    source: "operator-guide.md",
    slug: "operator-guide",
    nav: "Operator guide",
    group: "Use it",
    description:
      "Sign in, answer chats, send images and files, use saved replies, notes and labels, and get alerts on your phone.",
  },
  {
    source: "agents.md",
    slug: "agents",
    nav: "AI agents",
    group: "Use it",
    description:
      "Connect Claude Code or your own bot with OAuth or an API key, install the chat, answer chats with drafts first, and hand off to people.",
  },
  {
    source: "outbound-messages.md",
    slug: "outbound-messages",
    nav: "Outbound messages",
    group: "Use it",
    description:
      "Send a visitor a message from your server, an AI agent or the operator app, before any chat: once, later, unless a condition matches, with buttons.",
  },
  {
    source: "campaigns.md",
    slug: "campaigns",
    nav: "Campaigns",
    group: "Use it",
    description:
      "Send outbound messages by a rule: who, when, what and how often, from the operator app or your code, with results per day and A/B variant.",
  },
  {
    source: "troubleshooting.md",
    slug: "troubleshooting",
    nav: "Troubleshooting",
    group: "Help",
    description:
      "What to check when the install, the chat widget, alerts, sign-in or backups do not work.",
  },
  {
    source: "runbooks.md",
    slug: "runbooks",
    nav: "Runbooks",
    group: "Help",
    description:
      "What to do when the disk is full, Postgres or Valkey is down, mail fails, a release breaks or backups fail.",
  },
  {
    source: "deploy-coolify-dokploy.md",
    slug: "deploy-coolify-dokploy",
    nav: "Deploy on Coolify or Dokploy",
    group: "Help",
    description: "How Dinghy's Compose file fits Coolify and Dokploy, behind the platform's own proxy.",
  },
  {
    source: "architecture.md",
    slug: "architecture",
    nav: "Architecture",
    group: "Develop",
    description:
      "How Dinghy's processes, tenant isolation, messages and events, live signals and background jobs fit together.",
  },
  {
    source: "api.md",
    slug: "api",
    nav: "API",
    group: "Develop",
    description:
      "Dinghy's HTTP API: versioning, sign-in, errors, live streams with cursors, and the OpenAPI document.",
  },
  {
    source: "mcp.md",
    slug: "mcp",
    nav: "MCP server",
    group: "Develop",
    description:
      "Dinghy's MCP server for AI agents: its address, tools and prompts, the OAuth routes, and the HTTP routes for bots.",
  },
  {
    source: "webhooks.md",
    slug: "webhooks",
    nav: "Webhooks",
    group: "Develop",
    description:
      "The chat and campaign events Dinghy sends to your server, how to check their signature, retries, and the event stream for bots.",
  },
  {
    source: "measurements.md",
    slug: "measurements",
    nav: "Measurements",
    group: "Develop",
    description:
      "Load tests of the full install on one Hetzner CX23: open streams, message rates, uploads and memory, with what they did not measure.",
  },
];

export const DOCS_PAGES: Page[] = DOCS.map((entry, index) => ({
  kind: "docs",
  file: `docs/${entry.source}`,
  path: entry.slug ? `/docs/${entry.slug}` : "/docs/",
  nav: entry.nav,
  group: entry.group,
  description: entry.description,
  order: index,
}));

/** The content folders, in sidebar order, with the heading each gets. */
export const GROUPS: [string, string][] = [
  ["", "Why Dinghy"],
  ["compare", "Compare"],
  ["tools", "Free tools"],
  ["templates", "Templates"],
  ["for", "Use cases"],
  ["guides", "Install guides"],
  ["switch", "Switch to Dinghy"],
  ["blog", "Blog"],
  ["changelog", "Changelog"],
];

/** Splits the `key: value` lines between two `---` lines from the Markdown under them. */
export function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { meta, body: text.slice(match[0].length) };
}

/** Reads `prices: 1 person = $29 | 3 people = $87`. A tool with no public price has no such line. */
function versusOf({ versus, verdict = "", prices }: Record<string, string>): Page["versus"] {
  if (!versus) return;
  const rows = (prices?.split(" | ") ?? []).map((row) => {
    const [size = "", price = ""] = row.split(" = ");
    return { size, price };
  });
  return { name: versus, verdict, prices: rows };
}

function contentPages(): Page[] {
  return readdirSync(CONTENT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      const { meta } = frontMatter(readFileSync(file, "utf8"));
      const folder = relative(CONTENT, entry.parentPath);
      const name = entry.name.slice(0, -3);
      const group = GROUPS.find(([dir]) => dir === folder);
      if (!group) throw new Error(`${file}: put content pages in one of ${GROUPS.map(([dir]) => dir || "the root")}`);
      for (const key of ["title", "nav", "description", "date"])
        if (!meta[key]) throw new Error(`${file} needs "${key}" in its front matter`);
      const base = folder ? `/${folder}/` : "/";
      return {
        kind: "content" as const,
        file,
        path: name === "index" ? base : `${base}${name}`,
        nav: meta.nav ?? name,
        group: group[1],
        description: meta.description,
        title: meta.title,
        date: meta.date,
        // The changelog changes with its newest update.
        updated: folder === "changelog" ? UPDATES[0]?.date : (meta.updated ?? meta.date),
        priceChecked: meta.priceChecked,
        topic: meta.topic,
        related: meta.related?.split(/,\s*/),
        card: meta.card,
        stat: meta.stat,
        versus: versusOf(meta),
        logo: meta.logo,
        image: meta.image,
        share: meta.share,
        order: Number(meta.order ?? 50),
      };
    })
    .sort(
      (a, b) =>
        GROUPS.findIndex(([, name]) => name === a.group) -
          GROUPS.findIndex(([, name]) => name === b.group) ||
        a.order - b.order ||
        a.nav.localeCompare(b.nav),
    );
}

export const CONTENT_PAGES = contentPages();
export const ALL_PAGES = [...DOCS_PAGES, ...CONTENT_PAGES];

export const isIndex = (page: Page) => page.path.endsWith("/");

/** A link from a page, rewritten to its page on this site or to the file on GitHub. */
export function rewriteLink(href: string, from: Page): string {
  if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
  const [path = "", hash] = href.split("#");
  const target = posix.normalize(posix.join(posix.dirname(from.file), path));
  const suffix = hash ? `#${hash}` : "";
  const page = ALL_PAGES.find((candidate) => candidate.file === target);
  if (page) return page.path + suffix;
  if (target.startsWith("docs/media/")) return `/${target}`;
  return `${REPO}/blob/main/${target}${suffix}`;
}
