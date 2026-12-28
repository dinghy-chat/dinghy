import { escape, plain, type Rendered } from "./markdown.ts";
import { isIndex, type Page, SITE } from "./pages.ts";

/** Dinghy's own chat, on every page of the site, from Dinghy Cloud. The CSP in _headers allows it. */
const WIDGET =
  '<script src="https://app.dinghy.chat/widget/loader.js" data-key="wk_f2dce993672e6c0e4e08e116323ffe7e" async></script>';
/** Analytics and session replay for Dinghy's PostHog project, on every page. The CSP in _headers allows it. */
const ANALYTICS = '<script src="/js/analytics.js" async></script>';

/** The size of every share image. */
export const OG_SIZE = [1200, 630] as const;

/** The name of a content page's share image and of its scene in site/share-art, such as compare-crisp. */
export const shareName = (page: Page) => page.path.slice(1).replace(/\/$/, "").replaceAll("/", "-");

/** The headline on a page's share image, short enough to read in a feed. */
export const shareHeadline = (page: Page, heading: string) =>
  page.share ?? (page.versus ? `Dinghy vs ${page.versus.name}` : heading);

const listItem = (position: number, name: string, path: string) => ({
  "@type": "ListItem",
  position,
  name,
  item: SITE + path,
});

/** Home, then the page's section when it has one, then the page. */
function breadcrumbs(page: Page): { "@type": string; itemListElement: ReturnType<typeof listItem>[] } {
  const trail: [string, string][] = [["Dinghy", "/"]];
  const docs = page.kind === "docs";
  const section = docs ? "/docs/" : page.path.replace(/[^/]*$/, "");
  const name = docs ? "Docs" : page.group;
  if (section === page.path) trail.push([name, section]);
  else {
    if (section !== "/") trail.push([name, section]);
    trail.push([page.nav, page.path]);
  }
  return { "@type": "BreadcrumbList", itemListElement: trail.map(([name, path], index) => listItem(index + 1, name, path)) };
}

function pageType(page: Page) {
  if (page.kind === "docs") return page.path === "/docs/" ? "CollectionPage" : "TechArticle";
  if (isIndex(page)) return "CollectionPage";
  if (page.group === "Free tools") return "WebApplication";
  if (page.group === "Blog") return "BlogPosting";
  return page.group === "Why Dinghy" ? "WebPage" : "Article";
}

function structuredData(page: Page, doc: Rendered, description: string, image: string): string {
  const type = pageType(page);
  const headline = plain(doc.title);
  const { faqs } = doc;
  const graph: object[] = [
    breadcrumbs(page),
    {
      "@type": type,
      url: SITE + page.path,
      ...(type === "WebApplication" && {
        applicationCategory: "BusinessApplication",
        operatingSystem: "Any",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      }),
      name: headline,
      headline,
      description,
      datePublished: page.date,
      dateModified: page.updated,
      mainEntityOfPage: SITE + page.path,
      image,
      author: page.topic
        ? { "@type": "Person", name: "Julien Coulaud", url: "https://x.com/JulienCoulaud" }
        : { "@type": "Organization", name: "Dinghy", url: `${SITE}/` },
      publisher: { "@type": "Organization", name: "Dinghy", url: `${SITE}/` },
    },
  ];
  if (faqs.length)
    graph.push({
      "@type": "FAQPage",
      mainEntity: faqs.map(({ question, answer }) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: { "@type": "Answer", text: answer },
      })),
    });
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
  return `\n  <script type="application/ld+json">${json}</script>`;
}

const SITE_IMAGE = `${SITE}/img/og/site.png`;
const SITE_ALT = "Dinghy. Live chat for your website, $9 a month for up to 5 people or free on your server.";

function metadata(fullTitle: string, description: string, url: string, image: string, alt: string, article: boolean) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(fullTitle)}</title>
  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${url}">
  <meta name="theme-color" content="#ffc917">
  <meta property="og:type" content="${article ? "article" : "website"}">
  <meta property="og:site_name" content="Dinghy">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${escape(fullTitle)}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="${OG_SIZE[0]}">
  <meta property="og:image:height" content="${OG_SIZE[1]}">
  <meta property="og:image:alt" content="${escape(alt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escape(fullTitle)}">
  <meta name="twitter:description" content="${escape(description)}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${escape(alt)}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="preload" href="/fonts/gabarito-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/hanken-grotesk-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/site.css">`;
}

export function staticHead(path: string, title: string, description: string): string {
  const missing = path === "/404";
  const script = missing ? "lost" : path === "/demo" ? "nav" : "docs";
  const url = SITE + (missing ? "/" : path);
  const robots = missing ? '\n  <meta name="robots" content="noindex">' : "";
  const image = path === "/about" ? `${SITE}/img/og/about.png` : SITE_IMAGE;
  const alt = path === "/about" ? "About Dinghy, beside a cartoon of a gull taking a photo of Dinghy's sailor on her boat." : SITE_ALT;
  return `${metadata(title, description, url, image, alt, false)}${robots}
  <script type="module" src="/js/${script}.js"></script>
  ${ANALYTICS}${path === "/demo" ? "" : `\n  ${WIDGET}`}
</head>`;
}

export function head(page: Page, doc: Rendered, description: string): string {
  const heading = plain(doc.title);
  const url = SITE + page.path;
  const docs = page.kind === "docs";
  const fullTitle = docs ? (page.path === "/docs/" ? "Dinghy docs" : `${page.nav}: Dinghy docs`) : (page.title ?? heading);
  const image = docs ? SITE_IMAGE : `${SITE}/img/og/${shareName(page)}.png`;
  const data = structuredData(page, doc, description, image);
  const alt = docs
    ? SITE_ALT
    : `${shareHeadline(page, heading)}, beside a cartoon of Dinghy's sailor at sea.`;
  const type = pageType(page);
  const article = ["BlogPosting", "Article", "TechArticle"].includes(type);
  const scripts = [docs ? "docs" : "page"];
  if (type === "WebApplication") scripts.push("tools");
  if (page.path === "/compare/") scripts.push("compare");
  return `${metadata(fullTitle, description, url, image, alt, article)}
  <link rel="alternate" type="application/rss+xml" href="/blog/feed.xml" title="The Dinghy blog">
  <link rel="modulepreload" href="/js/scene.js">${docs ? "" : '\n  <link rel="modulepreload" href="/js/docs.js">'}
  ${scripts.map((script) => `<script type="module" src="/js/${script}.js"></script>`).join("\n  ")}${data}
  ${ANALYTICS}
  ${WIDGET}
</head>`;
}
