// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html, raw } from "hono/html";
import {
  ageOf,
  change,
  columns,
  dates,
  type Measure,
  type Slot,
  sea,
  slotsOf,
} from "./admin-charts.ts";
import {
  billingDate,
  chatLink,
  seats,
  storage,
  stripeLink,
  tone,
  waitingHint,
  widgetHint,
} from "./admin-customers.ts";
import type { Customer, Day } from "./admin-data.ts";
import { count, type Html, type IconName, icon, minute, money } from "./admin-parts.ts";

const RANGES_DAYS = [90, 30, 7] as const;
const TRIAGE_ROWS = 6;

/** The first issue's sign, and the fact that says what to do about it. */
function issueDetail(t: Customer, now: Date): { sign: IconName; detail: string } {
  switch (t.issues[0]) {
    case "Payment failed":
      return { sign: "payment", detail: billingDate(t)?.join(" ") ?? "" };
    case "Waiting over 48h":
      return { sign: "waiting", detail: waitingHint(t, now) };
    case "Widget went quiet":
      return { sign: "widget", detail: widgetHint(t, now) };
    case "Setup incomplete":
      return { sign: "setup", detail: widgetHint(t, now) };
    case "Ending":
      return { sign: "ending", detail: billingDate(t)?.join(" ") ?? "" };
    case "Near plan limit":
      return { sign: "limit", detail: `Members + invites ${seats(t)} · ${storage(t)}` };
    default:
      return { sign: "suspended", detail: widgetHint(t, now) };
  }
}

function triageRow(t: Customer, now: Date) {
  const { sign, detail } = issueDetail(t, now);
  const isBilling = sign === "payment" || sign === "ending";
  return html`<li><span class="sign ${tone(t)}">${icon(sign)}</span>
    <a class="what" href="#workspace-${t.id}"><b>${t.name}</b><span>${t.issues.join(" · ")}</span><small>${detail}</small></a>
    ${isBilling ? stripeLink(t, "Stripe ↗", `Stripe: ${t.name}`) : chatLink(t, "Chat ↗", `Chat: ${t.name}`)}</li>`;
}

function triage(teams: Customer[], now: Date) {
  const flagged = teams.filter((t) => t.issues.length);
  const jump = (filter: string, n: number, label: string) =>
    n ? html`<a href="#customers" data-filter="${filter}"><b>${count(n)}</b> ${label}</a>` : "";
  return html`<section class="card triage" aria-labelledby="triage"><div class="axis"><h3 id="triage">Needs attention</h3>${flagged.length ? html`<span class="badge">${flagged.length}</span>` : ""}</div>
    ${
      flagged.length
        ? html`<ul>${flagged.slice(0, TRIAGE_ROWS).map((t) => triageRow(t, now))}</ul>`
        : html`<div class="calm"><span class="sign ${teams.length ? "good" : ""}">${icon(teams.length ? "clear" : "customers")}</span><p>${teams.length ? "No workspace needs attention now." : "No signups yet."}</p></div>`
    }
    <div class="jumps">${flagged.length > TRIAGE_ROWS ? jump("attention", flagged.length, "need attention") : ""}${jump("pending", teams.filter((t) => !t.paidAt).length, "awaiting payment")}${jump("milestone", teams.filter((t) => t.paying && t.weeks >= 4).length, "with four weeks of replies")}</div></section>`;
}

export function overview(teams: Customer[], samples: Day[], now: Date, tot: Day) {
  const days = samples.filter((d) => ageOf(d, now) < RANGES_DAYS[0]);
  const latest = days.at(-1);
  const ranges = RANGES_DAYS.map((range) => ({ range, slots: slotsOf(days, now, range) }));
  // Every range is in the page, and the chosen period shows one. The page makes no more requests.
  const perRange = (body: (slots: Slot[], first: Day) => Html) =>
    ranges.map(({ range, slots }) => {
      const first = slots[0]?.sample;
      return html`<div class="range range-${range}">${first ? body(slots, first) : html`<p class="blank">No samples in the last ${range} days.</p>`}</div>`;
    });
  const trend = (name: string, current: number, measure: Measure) =>
    perRange(
      (slots, first) =>
        html`${change(measure.value(first), current, count, first.day)}${columns(name, slots, measure)}${dates(slots, "Today")}`,
    );
  const atRisk = tot.atRiskUsd
    ? html`<a class="pill bad" href="#customers" data-filter="risk">${money(tot.atRiskUsd)} at risk</a>`
    : html`<span class="pill good">$0 at risk</span>`;
  const ending = tot.endingUsd
    ? html`<a class="pill warn" href="#customers" data-filter="ending">${money(tot.endingUsd)} ending</a>`
    : "";
  return html`<section class="view on" id="overview" tabindex="-1">
    <div class="head"><h2>Overview</h2><fieldset class="periods"><legend class="sr">Trend period</legend>${RANGES_DAYS.map((range) => html`<label><input type="radio" name="range" value="${range}" autocomplete="off"${range === RANGES_DAYS[0] ? raw(" checked") : ""}><span>${range} days</span></label>`)}</fieldset></div>
    <div class="deck" id="trends">
    <section class="card hero"><svg class="water" aria-hidden="true"><linearGradient id="water" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100"><stop/><stop offset="1"/></linearGradient></svg><h3>Monthly list price</h3><div class="axis"><strong>${money(tot.listUsd)}</strong><span class="risks">${atRisk}${ending}</span></div>
    ${perRange((slots, first) => html`${change(first.listUsd, tot.listUsd, money, first.day)}${sea(slots, tot.listUsd)}${dates(slots, "Now")}`)}</section>
    ${triage(teams, now)}
    <div class="tiles">
    <section class="card tile"><h3>Subscriptions</h3><strong>${count(tot.subscriptions)}</strong><small>Including payment grace</small>
    ${trend("Subscriptions", tot.subscriptions, { value: (d) => d.subscriptions })}</section>
    <section class="card tile"><h3>Teams replying</h3><strong>${tot.chatting ? `${count(tot.replying)} of ${count(tot.chatting)}` : "—"}</strong><small><i class="key"></i>Replying <i class="key pale"></i>With new chats in 28 days</small>
    ${trend("Teams replying", tot.replying, { value: (d) => d.replying, whole: (d) => d.chatting })}</section>
    <section class="card tile caution"><h3>Waiting over 48h</h3><strong>${count(tot.waiting)}</strong><small>Open, unsnoozed chats</small>
    ${trend("Chats waiting over 48 hours", tot.waiting, { value: (d) => d.waiting })}</section>
    </div></div>
    <p class="note">Last sample per UTC day. Missing dates have no measurement.${latest ? ` Latest sample at ${minute(latest.sampledAt)} UTC.` : " Check the Cloud worker if this stays empty."}</p>
    ${latest ? dailyValues(days, now) : ""}</section>`;
}

/** The shortest range that holds a sample. A shorter period hides its row in the table. */
const shortestRange = (d: Day, now: Date) => RANGES_DAYS.findLast((range) => ageOf(d, now) < range);

const dailyValues = (days: Day[], now: Date) =>
  html`<details class="card daily"><summary>Daily values</summary><div class="scroll" tabindex="0" role="region" aria-label="Daily values"><table><thead><tr>${["Day", "Subscriptions", "List price", "At risk", "Ending", "Installed", "With chats", "Replying", "Chats", "Waiting", "Quiet widgets"].map((v) => html`<th scope="col">${v}</th>`)}</tr></thead>
    <tbody>${days.toReversed().map((d) => html`<tr class="within-${shortestRange(d, now)}"><th scope="row">${d.day}</th>${[count(d.subscriptions), money(d.listUsd), money(d.atRiskUsd), money(d.endingUsd), count(d.installed), count(d.chatting), count(d.replying), count(d.chats), count(d.waiting), count(d.lostWidgets)].map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody></table></div></details>`;
