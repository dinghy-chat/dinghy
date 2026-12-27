import { readFileSync } from "node:fs";

// Keep the cascade in this order and serve one stylesheet without a chain of CSS imports.
const styles = [
  "base.css",
  "hero-water.css",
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
  "demo.css",
  "header-chat.css",
];

// The homepage's mockups, in a stylesheet that no other page loads.
const homeStyles = ["home/parts.css", "home/dashboard.css", "home/panels.css", "home/sections.css"];

const join = (files: string[]) =>
  files.map((file) => readFileSync(`site/styles/${file}`, "utf8").trimEnd()).join("\n\n") + "\n";

export const stylesheet = () => join(styles);
export const homeStylesheet = () => join(homeStyles);
