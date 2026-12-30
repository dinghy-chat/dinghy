import type {
  ArticleOptions,
  ShownImage,
} from "../../../../packages/widget/src/article-markdown.ts";
import type { ArticlePage } from "./content.ts";

/** What an article's links and images become on a page. `at` is where its own pages are. */
export const articleOptions = (
  at: (path: string) => string | null,
  images: Map<string, ShownImage>,
): ArticleOptions => ({
  link: (href) => (href.startsWith("/") ? at(href) : href),
  image: (src) => images.get(src) ?? (/^https?:\/\//i.test(src) ? { src } : null),
});

/** An article's Markdown with addresses that work anywhere. */
export function portableMarkdown(
  body: string,
  base: string,
  images: Map<string, ShownImage>,
): string {
  return body
    .replace(/image:[0-9a-f-]{36}/g, (id) => images.get(id)?.src ?? id)
    .replace(
      /(\]\()(\/(?!\/)[^)\s]*)/g,
      (_, open: string, path: string) => `${open}${base}${path}`,
    );
}

/** An article as agents read it: its words, with its address, language and date. */
export function articleMarkdown(
  page: ArticlePage,
  base: string,
  images: Map<string, ShownImage>,
): string {
  const about = page.description === "" ? "" : `${page.description}\n\n`;
  return `# ${page.title}\n\n${about}Source: ${base}${page.path}\nLanguage: ${page.locale}\nUpdated: ${page.updatedAt.toISOString().slice(0, 10)}\n\n${portableMarkdown(page.body, base, images)}\n`;
}
