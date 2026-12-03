/*! Dinghy gull, AGPL-3.0. Source: https://github.com/dinghy-chat/dinghy/tree/main/apps/operator/src */
import { createFlights } from "./flight.ts";
import { createPerch } from "./perch.ts";
import { isLessMotion } from "./pixel.ts";

const SCALE = 2;
const FRAME_MS = 1000 / 30;

/** Mounts the inbox gull in a visitor's empty chat. All input stays inside the widget. */
export function drawGull(button: HTMLButtonElement, canvas: HTMLCanvasElement) {
  const panel = button.closest(".panel") ?? button;
  const gull = createPerch(canvas, "big", SCALE, { activity: panel, frameMs: FRAME_MS });
  const flights = createFlights(SCALE, button);
  gull.onLoop = () => {
    if (!isLessMotion()) flights.loop(gull);
  };
  gull.onSecondLeap = (fish, take) => {
    if (!isLessMotion()) flights.snatch(gull, fish, take);
  };
  const activate = (event: MouseEvent) => {
    if (event.detail === 0) gull.poke();
  };
  let typed = "";
  const key = (event: KeyboardEvent) => {
    if (event.key.length !== 1 || event.altKey || event.ctrlKey || event.metaKey) return;
    typed = (typed + event.key.toLowerCase()).slice(-4);
    if (typed === "ahoy") gull.toggleHat();
  };
  button.addEventListener("click", activate);
  button.addEventListener("keydown", key);
  return () => {
    button.removeEventListener("click", activate);
    button.removeEventListener("keydown", key);
    flights.stop();
    gull.stop();
  };
}
