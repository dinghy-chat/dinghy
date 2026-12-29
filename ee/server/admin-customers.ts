// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html } from "hono/html";
import { SOURCE_NAMES } from "../discovery.ts";
import { PLANS } from "../plans.ts";
import type { Customer } from "./admin-data.ts";
import {
  ago,
  capital,
  count,
  date,
  icon,
  limitMeter,
  line,
  meter,
  money,
  share,
  type Tone,
  words,
} from "./admin-parts.ts";

export function priority(t: Customer) {
  if (t.paying && t.paymentFailedAt) return 0;
  if (t.paying && t.waiting) return 1;
  if (t.silent) return 2;
  if (t.late) return 3;
  if (t.issues.length) return 4;
  return t.paying ? 5 : 6;
}

function status(t: Customer) {
  if (!t.paying) return t.paidAt ? "Ended" : "Awaiting payment";
  if (!t.installed) return "New subscription";
  if (t.weeks >= 4) return "Four weeks of replies";
  if (!t.chats) return "No new visitor chats";
  return t.answered ? "Answering" : "No first reply";
}

const issueTone = (issue: string): Tone =>
  issue === "Payment failed" || issue === "Suspended" ? "bad" : "warn";

export function tone(t: Customer): Tone {
  if (t.issues[0]) return issueTone(t.issues[0]);
  return t.paying && t.answered ? "good" : "quiet";
}

export function billingDate(t: Customer): [label: string, day: string] | undefined {
  if (!t.billing.date) return;
  const day = date(t.billing.date);
  switch (t.billing.state) {
    case "active":
      return ["Renews", day];
    case "ending":
      return ["Service ends", day];
    case "payment_failed":
      return ["Grace ends", day];
    case "read_only":
      return ["Deletion due", day];
    default:
      return;
  }
}

export function widgetHint(t: Customer, now: Date) {
  if (t.installed) return `Last load ${ago(t.lastLoad, now)}`;
  if (!t.hasSite) return "No site added";
  return t.refused ? "Recent refused load · check site settings" : "Site added, no load seen";
}

export const waitingHint = (t: Customer, now: Date) =>
  `${count(t.waiting)} waiting · oldest ${ago(t.oldest, now)}`;
export const seats = (t: Customer) =>
  `${t.members} + ${t.invites}${t.plan ? ` / ${PLANS[t.plan].operators}` : ""}`;
export const storage = (t: Customer) =>
  `${t.storage.toFixed(2)}${t.plan ? ` / ${PLANS[t.plan].storageGB}` : ""} GB`;

function planLine(t: Customer) {
  const state = words(t.billing.state);
  if (!t.paidAt || !t.plan) return `Signup · ${state}`;
  return `${capital(t.plan)} · ${t.paying ? `${money(t.price)} a month · ` : ""}${state}`;
}

export const stripeLink = (t: Customer, text: string, label?: string) =>
  t.stripe
    ? html`<a class="button" href="https://dashboard.stripe.com/customers/${encodeURIComponent(t.stripe)}" rel="noreferrer" aria-label="${label ?? text}">${text}</a>`
    : "";
export const chatLink = (t: Customer, text: string, label?: string) =>
  t.founder && t.conversation
    ? html`<a class="button" href="/?workspace=${t.founder}&amp;conversation=${t.conversation}" aria-label="${label ?? text}">${text}</a>`
    : "";

const FILTERS: readonly [id: string, label: string, holds: (t: Customer) => boolean][] = [
  ["all", "All", () => true],
  ["attention", "Needs attention", (t) => t.issues.length > 0],
  ["paid", "Subscribed", (t) => t.paying],
  ["pending", "Pending", (t) => !t.paidAt],
  ["ended", "Ended", (t) => t.paidAt !== null && !t.paying],
  ["milestone", "Four weeks", (t) => t.paying && t.weeks >= 4],
  ["risk", "Payment failed", (t) => t.paying && t.paymentFailedAt !== null],
  ["waiting", "Waiting 48h", (t) => t.paying && t.waiting > 0],
  ["silent", "Quiet widget", (t) => t.silent],
  ["install", "Setup", (t) => t.late],
  ["ending", "Ending", (t) => t.paying && t.cancelAtPeriodEnd],
  ["capacity", "Plan limit", (t) => t.full],
];

function teamRow(t: Customer, now: Date) {
  const plan = t.plan ? PLANS[t.plan] : null;
  const billing = billingDate(t);
  const groups = FILTERS.filter(([, , holds]) => holds(t)).map(([id]) => id);
  return html`<details id="workspace-${t.id}" data-groups="${groups.join(" ")}">
    <summary>
      <span class="who"><i class="letter" aria-hidden="true">${Array.from(t.name)[0]?.toUpperCase()}</i><span><b>${t.name}</b><small>${planLine(t)}</small></span></span>
      <span class="state"><span class="pill ${tone(t)}">${t.issues[0] ?? status(t)}${t.issues.length > 1 ? ` +${t.issues.length - 1}` : ""}</span>
      <small>${t.waiting ? waitingHint(t, now) : widgetHint(t, now)}</small></span>
      <span class="answers">${t.chats ? html`<span>${count(t.answered)} of ${count(t.chats)}<small> answered</small></span>${meter(share(t.answered, t.chats))}` : html`<small>No new chats</small>`}</span>
    </summary>
    <div class="inside">
    ${t.issues.length > 1 ? html`<p class="issues">${t.issues.map((issue) => html`<span class="pill ${issueTone(issue)}">${issue}</span>`)}</p>` : ""}
    <div class="facts"><div><h4>Billing and signup</h4>
    ${line("Created", date(t.created))}${line("First payment", date(t.paidAt))}
    ${billing ? line(...billing) : ""}
    ${t.cancelAtPeriodEnd && t.paymentFailedAt ? line("Cancellation", date(t.currentPeriodEnd)) : ""}
    ${t.feedback ? line("Cancellation feedback", words(t.feedback)) : ""}
    ${line("Signup link", t.signupSource ?? "Unknown")}
    ${t.reportedSource ? line("Owner’s answer", [SOURCE_NAMES[t.reportedSource], t.sourceDetail].filter(Boolean).join(" · ")) : ""}
    </div><div><h4>Setup and email</h4>
    ${line("First widget load", date(t.installed))}${line("Widget", widgetHint(t, now))}
    ${line("First completed import", t.source ?? "—")}
    ${line("Install email sent", date(t.installMail))}
    ${line("Latest lifecycle email", t.lastMail ? `${words(t.lastMail)} · ${date(t.mailed)}` : "—")}
    ${line("Owners who opted out of tips", t.stopped)}
    </div><div><h4>Support and usage</h4>
    ${line("New visitor chats · 28 days", t.chats)}
    ${line("With a first reply", t.answered)}${line("API first replies", t.automated)}
    ${line("Latest first reply", ago(t.lastReply, now))}
    ${line("Waiting over 48h", t.waiting)}
    ${line("Members + open invites", seats(t))}${plan ? limitMeter(share(t.members + t.invites, plan.operators)) : ""}
    ${line("Storage", storage(t))}${plan ? limitMeter(share(t.storage, plan.storageGB)) : ""}
    </div></div>
    <div class="links">${stripeLink(t, "Stripe customer ↗")}${chatLink(t, "Open welcome chat ↗")}</div></div>
  </details>`;
}

export function customersView(teams: Customer[], now: Date) {
  return html`<section class="view" id="customers" tabindex="-1"><div class="head"><h2>Customers</h2>
    <p>Expand a workspace for billing, setup and support activity.</p></div>
    <div class="card roster">
    <label class="search">${icon("search")}<input type="search" aria-label="Find a workspace" placeholder="Find a workspace" autocomplete="off"></label>
    <div class="filters" role="group" aria-label="Filter workspaces">${FILTERS.map(
      ([id, label, holds]) => {
        const n = teams.filter(holds).length;
        return n || id === "all"
          ? html`<button type="button" value="${id}" aria-pressed="${id === "all" ? "true" : "false"}">${label} <span>${count(n)}</span></button>`
          : "";
      },
    )}</div>
    <div class="columns" aria-hidden="true"><span>Workspace</span><span>Status</span><span>New chats · 28 days</span></div>
    <div id="rows">${teams.map((t) => teamRow(t, now))}</div>
    <p id="count" aria-live="polite">${teams.length ? `${count(teams.length)} ${teams.length === 1 ? "workspace" : "workspaces"}` : "No signups yet."}</p></div>
    ${teams.some((t) => t.silent) ? html`<p class="note">A quiet widget had visits on five of the preceding seven days, then no recorded load for 48 hours.</p>` : ""}</section>`;
}
