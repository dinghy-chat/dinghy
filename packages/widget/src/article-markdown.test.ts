import { describe, expect, test } from "vitest";
import {
  type ArticleOptions,
  articleExcerpt,
  articleHeadings,
  articleHtml,
  parseArticle,
} from "./article-markdown.ts";

const html = (source: string, options?: ArticleOptions) =>
  articleHtml(parseArticle(source, options));

describe("article Markdown", () => {
  test("headings, lists, tables, code and quotes become elements", () => {
    expect(html("## Get a refund\n\n1. Open **Billing**\n   - Then *Refund*\n2. Done")).toBe(
      '<h2 id="2-get-a-refund">Get a refund</h2><ol><li>Open <strong>Billing</strong><ul><li>Then <em>Refund</em></li></ul></li><li>Done</li></ol>',
    );
    expect(html("| A | B |\n| --- | ---: |\n| 1 | `2` |")).toBe(
      '<div class="table"><table><thead><tr><th>A</th><th class="is-right">B</th></tr></thead><tbody><tr><td>1</td><td class="is-right"><code>2</code></td></tr></tbody></table></div>',
    );
    expect(html("```js\nif (a < b) {}\n```\n\n> Quoted")).toBe(
      '<pre><code data-lang="js">if (a &lt; b) {}</code></pre><blockquote><p>Quoted</p></blockquote>',
    );
  });

  test("the title stays the page's only heading of level 1, and a heading's address its own", () => {
    // Crisp's own address for this heading, with the level the author wrote.
    expect(html("# What is a tree path?\n\n#### Map an ID, then `go`")).toBe(
      '<h2 id="1-what-is-a-tree-path">What is a tree path?</h2><h5 id="4-map-an-id-then-go">Map an ID, then <code>go</code></h5>',
    );
    expect(html("## Same\n\n## Same\n\n## Given {#h_01ABC}")).toBe(
      '<h2 id="2-same">Same</h2><h2 id="2-same-1">Same</h2><h2 id="h_01ABC">Given</h2>',
    );
  });

  test("underline, highlight, strike and callouts", () => {
    expect(html("__under__ ++high++ ~~gone~~, C++ and C++")).toBe(
      "<p><u>under</u> <mark>high</mark> <del>gone</del>, C++ and C++</p>",
    );
    expect(html("| A tip\n\n|| Some **info**\n|| on 2 lines\n\n||| Careful")).toBe(
      '<div class="callout tip"><p>A tip</p></div><div class="callout info"><p>Some <strong>info</strong><br>on 2 lines</p></div><div class="callout warning"><p>Careful</p></div>',
    );
  });

  test("nothing in an article becomes markup", () => {
    expect(html('<script>alert(1)</script>\n\n<img src=x onerror="a()">')).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><p>&lt;img src=x onerror=&quot;a()&quot;&gt;</p>",
    );
    expect(html("[a](javascript:alert(1)) [b](//evil.example) [c](data:text/html,x)")).toBe(
      "<p>a b c</p>",
    );
    expect(html('[a](https://a.example/"onclick="b) &lt;b&gt;')).not.toContain('"onclick="');
  });

  test("an image takes its size from the store, or in proportion from the author", () => {
    const image = () => ({ src: "/i.webp", width: 800, height: 400 });
    expect(html("![A](image:x)", { image })).toBe(
      '<p><img src="/i.webp" alt="A" width="800" height="400" loading="lazy"></p>',
    );
    expect(html('[![A](image:x "=200xauto")](https://a.example)', { image })).toBe(
      '<p><a href="https://a.example"><img src="/i.webp" alt="A" width="200" height="100" loading="lazy"></a></p>',
    );
    expect(html("![Gone](image:x)", { image: () => null })).toBe("<p>Gone</p>");
  });

  test("a video on a line of its own plays in the page, and is a link anywhere else", () => {
    const video = "[Tour](https://www.youtube.com/watch?v=qgPN61LTzZM)";
    expect(html(video, { hasEmbeds: true })).toBe(
      '<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/qgPN61LTzZM" title="Tour" loading="lazy" allow="fullscreen; picture-in-picture"></iframe></div>',
    );
    expect(html(video)).toContain("<a href=");
    expect(html(`See ${video}`, { hasEmbeds: true })).toContain("<a href=");
  });

  test("marks nested many thousands deep still show the words", () => {
    expect(html(`${">".repeat(20_000)} deep`)).toContain("deep");
  });

  test("the outline and the excerpt read the words", () => {
    const nodes = parseArticle("Pay **once**.\n\n## Refunds &amp; credit\n\nWithin 30 days.");
    expect(articleHeadings(nodes)).toEqual([
      { level: 2, id: "2-refunds-credit", text: "Refunds & credit" },
    ]);
    expect(articleExcerpt(nodes, 100)).toBe("Pay once. Within 30 days.");
    expect(articleExcerpt(nodes, 16)).toBe("Pay once…");
  });
});
