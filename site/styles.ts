import { readFileSync } from "node:fs";

// Keep the cascade in this order and serve one stylesheet without a chain of CSS imports.
const styles = [
  "base.css",
  "hero-water.css",
  "features-inbox.css",
  "alerts-appearance-agent.css",
  "messages-visitors.css",
  "install-plans.css",
  "footer.css",
  "docs.css",
  "responsive.css",
  "articles.css",
  "pricing.css",
  "calculators.css",
  "charts-generators.css",
  "widget-blog.css",
  "tool-results.css",
  "templates-compare.css",
  "header-chat.css",
];

export function stylesheet(): string {
  return styles.map((file) => readFileSync(`site/styles/${file}`, "utf8").trimEnd()).join("\n\n") + "\n";
}
