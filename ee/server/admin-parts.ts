// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html } from "hono/html";
import { elapsed } from "./telegram.ts";

export type Html = ReturnType<typeof html>;
export type Tone = "good" | "warn" | "bad" | "quiet";

const LIMIT_WARNING_PERCENT = 90;

const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
export const shortDay = (value: Date | string) => dayFormat.format(new Date(value));
export const date = (value: Date | string | null) =>
  value ? dateFormat.format(new Date(value)) : "—";
export const minute = (value: Date) => value.toISOString().slice(0, 16).replace("T", " ");
export const count = (n: number) => n.toLocaleString("en-US");
export const money = (n: number) => `$${count(n)}`;
export const words = (value: string) => value.replaceAll("_", " ");
export const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
export const ago = (d: Date | null, now: Date) => (d ? `${elapsed(d, now)} ago` : "—");
export const share = (n: number, d: number) => (d === 0 ? 0 : (100 * n) / d);
export const ratio = (n: number, d: number) =>
  d === 0 ? "No sample" : `${count(n)} of ${count(d)} · ${Math.round(share(n, d))}%`;

const ICONS = {
  overview:
    "M12 3v13M12 4c4 2.6 6 6 6.6 9H12M9.4 6.5C7.6 8.5 6 10.7 5 13h4.4M3 16.5h18c-.8 2.7-2.8 4.5-5.6 4.5H8.6C5.8 21 3.8 19.2 3 16.5Z",
  customers:
    "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 19.5c.8-3.2 3.3-5 6.5-5s5.7 1.8 6.5 5M16 4.9a3.5 3.5 0 0 1 0 6.2M18 14.9c1.8.7 3 2.3 3.5 4.6",
  growth: "M3 17.5 9 11l4 4 8-8.5M15.5 6.5H21V12",
  revenue: "M3 6h18v12H3zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6.5 12h.01M17.5 12h.01",
  support: "M4 5h16v11.5h-8.5L7 20v-3.5H4zM8 9h8M8 12.5h5",
  service: "M2.5 12.5H7l2.5-7 4.5 13 2.5-6h5",
  payment: "M3 6h18v12H3zM3 10h18M6.5 14.5h3",
  waiting: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2",
  widget: "M4 5h16v14H4zM4 9h16M9.5 12l5 4M14.5 12l-5 4",
  setup: "M9 7l-5 5 5 5M15 7l5 5-5 5",
  ending: "M10 4H5v16h5M14 8l4 4-4 4M18 12H9.5",
  limit: "M4 18a9 9 0 1 1 16 0M12 14.5 16 9",
  suspended: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM6 6l12 12",
  clear: "M5 12.5 10 17l9-9.5",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.5 15.5 20 20",
} as const;
export type IconName = keyof typeof ICONS;
export const icon = (name: IconName) =>
  html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

export const line = (label: string, value: string | number) =>
  html`<div class="line"><span>${label}</span><b>${typeof value === "number" ? count(value) : value}</b></div>`;
export const figure = (label: string, value: number | string, detail: string, tone?: Tone) =>
  html`<div class="figure"><h4>${label}</h4><strong class="${tone ?? ""}">${typeof value === "number" ? count(value) : value}</strong><small>${detail}</small></div>`;
export const meter = (percent: number, tone = "") =>
  html`<i class="meter ${tone}"><i style="width:${Math.min(100, percent).toFixed(1)}%"></i></i>`;
export const limitMeter = (percent: number) =>
  meter(percent, percent >= LIMIT_WARNING_PERCENT ? "warn" : "");
/** A part of a whole, with both counts beside the bar. */
export const part = (label: string, n: number, d: number) =>
  html`<div class="part"><span>${label}</span><b>${d ? html`${count(n)} of ${count(d)}<em>${Math.round(share(n, d))}%</em>` : "No sample"}</b>${meter(share(n, d))}</div>`;
