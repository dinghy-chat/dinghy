// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html, raw } from "hono/html";
import { customersView, priority } from "./admin-customers.ts";
import type { Customer, Day } from "./admin-data.ts";
import { interactions } from "./admin-interactions.ts";
import { overview } from "./admin-overview.ts";
import { capital, type Html, type IconName, icon, minute } from "./admin-parts.ts";
import { type Alerts, growth, revenue, service, support } from "./admin-reports.ts";
import { styles } from "./admin-style.ts";

/** The whole document. `days` holds the daily samples, oldest first. */
export function adminPage(page: {
  teams: Customer[];
  days: Day[];
  tot: Day;
  worker: string;
  alerts: Alerts | undefined;
  now: Date;
  nonce: string;
}) {
  const { days, tot, worker, alerts, now, nonce } = page;
  const teams = page.teams.toSorted((a, b) => priority(a) - priority(b));
  const flagged = teams.filter((t) => t.issues.length).length;
  const isHealthy = worker === "ok" && !(Number(alerts?.failures_5m) > 0);
  const tab = (id: IconName, mark: Html | string = "") =>
    html`<a href="#${id}"${id === "overview" ? raw(' aria-current="page"') : ""}>${icon(id)}<span>${capital(id)}</span>${mark}</a>`;
  const attention = flagged
    ? html`<span class="badge">${flagged}<span class="sr"> need attention</span></span>`
    : "";
  const health = html`<i class="dot ${isHealthy ? "good" : "bad"}"></i><span class="sr">${isHealthy ? "Healthy" : "Has a problem"}</span>`;
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Cloud dashboard · Dinghy</title><style>${raw(styles)}</style></head>
    <body><header><div class="brand"><img src="/assets/icon.svg" width="34" height="34" alt=""><h1>Dinghy Cloud</h1></div>
    <nav aria-label="Dashboard">${tab("overview")}${tab("customers", attention)}${tab("growth")}${tab("revenue")}${tab("support")}${tab("service", health)}</nav>
    <div class="foot"><small>${minute(now)} UTC</small><a href="">Refresh</a><a href="/">Back to inbox</a></div></header>
    <main>${overview(teams, days, now, tot)}${customersView(teams, now)}${growth(teams, now)}${revenue(teams, tot)}${support(teams, tot)}${service(worker, alerts)}</main>
    <div id="tip" aria-hidden="true" hidden><b></b><span></span></div>
    <script nonce="${nonce}">${raw(interactions)}</script></body></html>`;
}
