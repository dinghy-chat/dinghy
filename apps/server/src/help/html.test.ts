import { expect, test } from "vitest";
import { articleHtml, parseArticle } from "../../../../packages/widget/src/article-markdown.ts";
import { markdownOf } from "./html.ts";

const shown = (html: string) => articleHtml(parseArticle(markdownOf(html), { hasEmbeds: true }));

test.each([
  [
    "<p>Within <b>30 days </b>of <em>buying</em>.</p>",
    "<p>Within <strong>30 days</strong> of <em>buying</em>.</p>",
  ],
  ['<h2 id="h_01">When</h2><p>Now</p>', '<h2 id="h_01">When</h2><p>Now</p>'],
  [
    '<ol><li>Open <a href="https://a.test/x (1)">this</a></li><li>Then<ul><li>that</li></ul></li></ol>',
    '<ol><li>Open <a href="https://a.test/x%20%281%29">this</a></li><li>Then<ul><li>that</li></ul></li></ol>',
  ],
  [
    "<table><tbody><tr><td>Plan</td><td>Price</td></tr><tr><td>A | B</td><td><p>5</p><p>6</p></td></tr></tbody></table>",
    '<div class="table"><table><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td>A | B</td><td>5<br>6</td></tr></tbody></table></div>',
  ],
  [
    '<figure><img src="https://a.test/i.png" alt="A [b]" width="600"></figure>',
    '<p><img src="https://a.test/i.png" alt="A [b]" width="600" loading="lazy"></p>',
  ],
  ["<pre><code>a\n  *b*</code></pre>", "<pre><code>a\n  *b*</code></pre>"],
  [
    '<div class="callout-warning"><p>Careful</p></div>',
    '<div class="callout warning"><p>Careful</p></div>',
  ],
  ["one<br>two", "<p>one<br>two</p>"],
  ["<div><span><p>In</p></span>out</div>", "<p>In</p><p>out</p>"],
  // Characters that mean something in Markdown stay characters.
  [
    "<p># 1. *not* a_b_ &lt;b&gt; [x](y) ++z++ ~~q~~</p>",
    "<p># 1. *not* a_b_ &lt;b&gt; [x](y) ++z++ ~~q~~</p>",
  ],
  ["<p>1. One</p><p>- Two</p>", "<p>1. One</p><p>- Two</p>"],
  // What could run is gone.
  ['<script>alert(1)</script><a href="javascript:x()">y</a><img src=x onerror=z()>', "<p>y</p>"],
])("%s", (html, expected) => {
  expect(shown(html)).toBe(expected);
});

test("a video's frame becomes the video", () => {
  expect(shown('<iframe src="//www.youtube.com/embed/abcdefghijk"></iframe>')).toContain(
    'src="https://www.youtube-nocookie.com/embed/abcdefghijk"',
  );
});
