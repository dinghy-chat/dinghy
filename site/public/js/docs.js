import "./nav.js";
import { startCopyButtons } from "./copy.js";
import { startScene } from "./scene.js";
import { FAR, MIDDLE, NEAR } from "./water.js";

const LAYERS = [
  { level: 0.3, swell: 3, ...FAR },
  { level: 0.54, swell: 4, ...MIDDLE },
  { level: 0.8, swell: 4.5, ...NEAR },
];

/** Marks the section the reader is in, in the "On this page" list. */
function followSections() {
  const links = new Map(
    [...document.querySelectorAll(".docs-toc a")].map((link) => [link.hash.slice(1), link]),
  );
  const headings = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean);
  if (!headings.length) return;
  const mark = () => {
    const line = innerHeight * 0.3;
    let current = headings[0];
    for (const heading of headings) if (heading.getBoundingClientRect().top < line) current = heading;
    for (const [id, link] of links) link.classList.toggle("is-current", id === current.id);
  };
  addEventListener("scroll", mark, { passive: true });
  mark();
}

startCopyButtons();
const scene = document.querySelector("[data-scene]");
startScene(scene, {
  layers: LAYERS,
  shore: true,
  boats: [{ size: [44, 58], layer: 1, at: 0.62, speed: 10 }],
});
followSections();
