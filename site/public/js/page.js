// Blog posts, comparisons, use cases and guides: the docs' band and code buttons, and the home page's footer.
import "./docs.js";
import { startFooter } from "./footer.js";

startFooter();

const topics = document.querySelector(".blog-topics");
if (topics) {
  const posts = document.querySelectorAll(".blog-index .card[data-topic]");
  const count = document.querySelector("[data-post-count]");
  topics.hidden = false;
  topics.addEventListener("click", (event) => {
    const filter = event.target.closest("button");
    if (!filter) return;
    for (const button of topics.children) button.setAttribute("aria-pressed", String(button === filter));
    let visible = 0;
    for (const post of posts) {
      post.hidden = filter !== topics.firstElementChild && post.dataset.topic !== filter.textContent;
      if (!post.hidden) visible++;
    }
    count.textContent = visible === 1 ? "1 post" : `${visible} posts`;
  });
}
