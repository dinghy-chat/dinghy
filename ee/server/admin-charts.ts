// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html } from "hono/html";
import { DAY_MS } from "../../apps/server/src/time.ts";
import type { Day } from "./admin-data.ts";
import { count, type Html, money, share, shortDay } from "./admin-parts.ts";

// The boat of the Dinghy icon, without its yellow tile.
const boat = html`<svg class="boat" viewBox="0 0 52 50" aria-hidden="true"><path fill="currentColor" d="M25 2h1.9v38H25z"/><path fill="#e5352b" d="M28 6C37 14 43 25 45 36H28z"/><path fill="#fff8df" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M24 12C18 20 12 28 8 36H24z"/><path fill="currentColor" d="M3 39H49C47.5 45 42 49 36 49H16C10 49 4.5 45 3 39z"/></svg>`;

export type Slot = { at: Date; sample: Day | undefined };

const utcDay = (value: Date | string) => Math.floor(new Date(value).getTime() / DAY_MS);
/** Whole UTC days between a sample and today. */
export const ageOf = (d: Day, now: Date) => utcDay(now) - utcDay(d.day);

/** One slot per UTC day, from the first sample in the range to today. A missing day is empty. */
export function slotsOf(days: Day[], now: Date, range: number): Slot[] {
  const today = utcDay(now);
  const samples = new Map(days.map((d) => [utcDay(d.day), d]));
  const first = Math.min(...Array.from(samples.keys()).filter((day) => day > today - range));
  if (first > today) return [];
  return Array.from({ length: today - first + 1 }, (_, index) => ({
    at: new Date((first + index) * DAY_MS),
    sample: samples.get(first + index),
  }));
}

export function change(from: number, to: number, format: (n: number) => string, since: string) {
  const difference = to - from;
  const label = difference
    ? `${difference > 0 ? "↑" : "↓"} ${format(Math.abs(difference))}`
    : "No change";
  return html`<p class="change"><b>${label}</b> since ${shortDay(since)}</p>`;
}

/** Arrow keys move through the days, so a plot is a slider whose text is the value of one day. */
const plot = (label: string, kind: string, marks: Html[], under: Html, latest: string) =>
  html`<div class="plot ${kind}" role="slider" tabindex="0" aria-label="${label} by day" aria-valuemin="1" aria-valuemax="${marks.length}" aria-valuenow="${marks.length}" aria-valuetext="${latest}">${under}<div class="slots">${marks}</div></div>`;

export const dates = (slots: Slot[], end: string) =>
  html`<div class="dates" aria-hidden="true"><span>${slots[0] ? shortDay(slots[0].at) : ""}</span><span>${end}</span></div>`;

/** The space between gridlines: 1, 2 or 5 times a power of ten, for about three lines. */
function gridStep(most: number) {
  const target = most / 3;
  const power = 10 ** Math.floor(Math.log10(Math.max(1, target)));
  return ([1, 2, 5].find((n) => n * power >= target) ?? 10) * power;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact" });
const COMPACT_FROM_USD = 10_000;
const axisMoney = (value: number, most: number) =>
  most < COMPACT_FROM_USD ? money(value) : `$${compact.format(value)}`;

/** The daily list price as a sea. The boat floats on the price at this moment. */
export function sea(slots: Slot[], current: number) {
  const most = Math.max(1, current, ...slots.map((s) => s.sample?.listUsd ?? 0));
  const step = gridStep(most);
  const grid = Array.from({ length: Math.floor(most / step) + 1 }, (_, n) => n * step);
  const y = (value: number) => (100 - share(value, most)).toFixed(2);
  // Each run of measured days is one body of water. A gap in the samples stays dry.
  let water = "";
  slots.forEach(({ sample }, x) => {
    if (!sample) return;
    const height = y(sample.listUsd);
    const before = slots[x - 1]?.sample;
    water += before
      ? `C${x},${y(before.listUsd)} ${x},${height} ${x + 0.5},${height}`
      : `M${x},100V${height}H${x + 0.5}`;
    if (!slots[x + 1]?.sample) water += `H${x + 1}V100Z`;
  });
  const under = html`<div class="gridlines" aria-hidden="true">${grid.map((value) => html`<span style="top:${y(value)}%">${axisMoney(value, most)}</span>`)}</div>
    <svg viewBox="0 0 ${slots.length} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${water}"/></svg>
    <div class="now" style="height:${share(current, most).toFixed(2)}%">${boat}</div>`;
  const marks = slots.map(({ at, sample }) =>
    sample
      ? html`<i data-day="${shortDay(at)}" data-value="${money(sample.listUsd)}" style="--y:${y(sample.listUsd)}%"></i>`
      : html`<i data-day="${shortDay(at)}" data-value="No sample"></i>`,
  );
  marks.push(
    html`<i data-day="Now" data-value="${money(current)}" style="--y:${y(current)}%"></i>`,
  );
  return plot("Monthly list price", "sea", marks, under, `Now: ${money(current)}`);
}

export type Measure = { value: (d: Day) => number; whole?: (d: Day) => number };

/** Daily columns. A pale column behind each one shows the whole that it is a part of. */
export function columns(label: string, slots: Slot[], { value, whole }: Measure) {
  const most = Math.max(1, ...slots.map((s) => (s.sample ? (whole ?? value)(s.sample) : 0)));
  const text = (d: Day) => (whole ? `${count(value(d))} of ${count(whole(d))}` : count(value(d)));
  const height = (n: number) => `height:${share(n, most).toFixed(1)}%`;
  const marks = slots.map(({ at, sample }) =>
    sample
      ? html`<i data-day="${shortDay(at)}" data-value="${text(sample)}">${whole ? html`<u style="${height(whole(sample))}"></u>` : ""}<b style="${height(value(sample))}"></b></i>`
      : html`<i data-day="${shortDay(at)}" data-value="No sample"></i>`,
  );
  const last = slots.findLast((s) => s.sample);
  const latest = last?.sample ? `${shortDay(last.at)}: ${text(last.sample)}` : "No sample";
  const top = html`<span class="most" aria-hidden="true">${count(most)}</span>`;
  return plot(label, "daily-columns", marks, top, latest);
}
