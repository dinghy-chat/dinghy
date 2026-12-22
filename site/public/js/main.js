import "./nav.js";
import { startCopyButtons } from "./copy.js";
import { startDashboard } from "./dashboard.js";
import { startFooter } from "./footer.js";
import { watchVisibility } from "./motion.js";
import { startPanels } from "./panels.js";
import { startScene } from "./scene.js";
import { CREAM, FAR, MIDDLE, NEAR } from "./water.js";

startScene(document.querySelector("[data-hero-water]"), {
  layers: [
    { level: 0.34, swell: 3, ...FAR },
    { level: 0.55, swell: 4, ...MIDDLE },
    { level: 0.8, swell: 4.5, ...NEAR },
  ],
  frontFrom: 2,
  shore: true,
  boats: [
    { size: [44, 62], layer: 0, at: 0.62, speed: 9, colors: { main: CREAM, jib: CREAM } },
    { size: [104, 138], layer: 1, at: 0.12, speed: 26 },
  ],
});
startCopyButtons();
startDashboard();
startPanels();
startFooter();

// CSS animations in these sections also rest while they are off screen.
for (const section of document.querySelectorAll("[data-pause-offscreen]")) {
  watchVisibility(section, (visible) => section.classList.toggle("is-paused", !visible));
}
