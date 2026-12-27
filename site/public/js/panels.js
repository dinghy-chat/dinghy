import { reducedMotion } from "./motion.js";
import { typeInto } from "./typing.js";

const VISIBLE_SHARE = 0.35;
const LETTER_MS = 38;
const COUNT_AFTER_MS = 700;
const COUNT_STEP_MS = 110;

/** Types the text of `data-type` boxes and counts up in `data-count` boxes. CSS moves the rest. */
function play(panel) {
  const timers = [];
  for (const box of panel.querySelectorAll("[data-type]")) {
    const { show, length } = typeInto(box);
    for (let i = 1; i <= length; i++)
      timers.push(setTimeout(show, Number(box.dataset.type) + i * LETTER_MS, i));
  }
  for (const box of panel.querySelectorAll("[data-count]")) {
    box.textContent = "0";
    for (let i = 1; i <= Number(box.dataset.count); i++)
      timers.push(setTimeout(() => { box.textContent = String(i); }, COUNT_AFTER_MS + i * COUNT_STEP_MS));
  }
  panel.classList.add("is-playing");
  return timers;
}

/**
 * Plays each mockup when it comes into view, and again after it has left the screen.
 * Without this script, or with reduced motion, every mockup shows its last frame.
 */
export function startPanels() {
  if (reducedMotion) return;
  document.body.classList.add("is-animated");
  const playing = new Map();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting, intersectionRatio, boundingClientRect, rootBounds } of entries) {
        const timers = playing.get(target);
        // On a short screen this much of a tall panel can never fit. Play it on entry.
        const tooTall = boundingClientRect.height * VISIBLE_SHARE >= (rootBounds?.height ?? innerHeight);
        if (!timers && isIntersecting && (tooTall || intersectionRatio >= VISIBLE_SHARE)) playing.set(target, play(target));
        else if (timers && !isIntersecting) {
          timers.forEach(clearTimeout);
          playing.delete(target);
          target.classList.remove("is-playing");
        }
      }
    },
    { threshold: [0, VISIBLE_SHARE] },
  );
  for (const panel of document.querySelectorAll(".panel, [data-play]")) observer.observe(panel);
}
