import { Boat } from "./boat.js";
import { animateWhileVisible, reducedMotion } from "./motion.js";
import { drawSunPath, FAR, MIDDLE, NEAR, STILL_MOMENT, Water } from "./water.js";

const LAYERS = [
  { level: 0.42, swell: 3, ...FAR },
  { level: 0.6, swell: 4, ...MIDDLE },
  { level: 0.78, swell: 4.5, ...NEAR },
  { level: 0.93, swell: 3, fill: "#0b2239" },
];
const BOAT_LAYER = 1;

// Draw in the anchor's coordinates. The current bows the line into the gutter beside the links.
function moor(line, x, y, t) {
  const bend = 62 + Math.sin(t * 0.55) * 6;
  line.setAttribute("d", `M26 3 C${bend} -58 ${bend} ${y + 230} ${bend} ${y + 140} S${x + 24} ${y + 40} ${x} ${y}`);
}

export function startFooter() {
  const host = document.querySelector("[data-footer-water]");
  const anchor = document.querySelector(".anchor");
  const line = anchor.querySelector(".chain");
  const water = new Water(host, { layers: LAYERS, phase: 1 });
  const boatSize = () => (innerWidth <= 820 ? 84 : 104);
  const boat = new Boat(host.querySelector("[data-boats]"), boatSize());
  let bounds;
  let time = STILL_MOMENT;

  const draw = (t, step) => {
    time = t;
    water.clear();
    water.driftWavelets(step);
    water.drawLayer(water.back, 0, t);
    drawSunPath(water, water.width * 0.16, t);
    water.drawLayer(water.back, 1, t);
    const x = water.width * 0.95 - boat.size / 2 + Math.sin(t * 0.35) * 14;
    const { surface, bob } = water.float(boat, x, BOAT_LAYER, t);
    water.drawLayer(water.front, 2, t);
    water.drawLayer(water.front, 3, t);
    if (bounds?.width) moor(line, x - bounds.left, surface + boat.size * 0.04 + bob - bounds.top, t);
  };

  const resize = new ResizeObserver(() => {
    if (water.width !== host.clientWidth || water.height !== host.clientHeight) {
      water.resize();
      boat.setSize(boatSize());
    }
    const { left, top, width } = anchor.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    bounds = { left: left - origin.left, top: top - origin.top, width };
    if (reducedMotion || water.hasDrawn) draw(time, 0);
  });
  resize.observe(host.closest(".site-footer"));
  if (!reducedMotion) animateWhileVisible(host, draw);
}
