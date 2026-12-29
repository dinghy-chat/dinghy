// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomBytes } from "node:crypto";
import { desc, sql } from "drizzle-orm";
import { html, raw } from "hono/html";
import type { App } from "../../apps/server/src/app.ts";
import { cloudDay } from "../../apps/server/src/db/schema.ts";
import type { Database } from "../../apps/server/src/db/tenant.ts";
import { workerState } from "../../apps/server/src/metrics.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { FOLLOW_UPS, SOURCE_NAMES } from "../discovery.ts";
import { PLAN_IDS, PLANS } from "../plans.ts";
import { type Customer, customers, type Day, totals } from "./admin-data.ts";
import { interactions } from "./admin-interactions.ts";
import { styles } from "./admin-style.ts";
import { elapsed } from "./telegram.ts";

const HISTORY_DAYS = 90;
const date = (value: Date | null) => value?.toISOString().slice(0, 10) ?? "—";
const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const ratio = (n: number, d: number) =>
  d === 0 ? "No sample" : `${n} of ${d} · ${Math.round((n / d) * 100)}%`;
const card = (label: string, value: number | string, detail: string) =>
  html`<div class="card"><small>${label}</small><strong>${value}</strong><small>${detail}</small></div>`;
const line = (label: string, value: string | number) =>
  html`<div class="line"><span>${label}</span><b>${value}</b></div>`;

function teamRow(t: Customer, now: Date) {
  const ago = (d: Date | null) => (d ? `${elapsed(d, now)} ago` : "—");
  const issue = t.issues.length > 0;
  const milestone = t.weeks >= 4;
  function status() {
    if (!t.paying) return t.paidAt ? "Ended" : "Awaiting payment";
    if (!t.installed) return "New subscription";
    if (milestone) return "Four weeks of replies";
    if (!t.chats) return "No new visitor chats";
    return t.answered ? "Answering" : "No first reply";
  }
  const reason = t.issues[0] ?? status();
  const hint = t.installed
    ? `Last load ${ago(t.lastLoad)}`
    : !t.hasSite
      ? "No site added"
      : t.refused
        ? "Recent refused load · check site settings"
        : "Site added, no load seen";
  const plan = t.plan ? PLANS[t.plan] : null;
  function billingDate() {
    if (!t.billing.date) return "";
    const day = t.billing.date.slice(0, 10);
    switch (t.billing.state) {
      case "active":
        return line("Renews", day);
      case "ending":
        return line("Service ends", day);
      case "payment_failed":
        return line("Grace ends", day);
      case "read_only":
        return line("Deletion due", day);
      default:
        return "";
    }
  }
  const tags = [
    "all",
    issue && "attention",
    t.paying && "paid",
    t.late && "install",
    t.waiting > 0 && t.paying && "waiting",
    t.silent && "silent",
    t.paying && t.paymentFailedAt && "risk",
    t.paying && t.cancelAtPeriodEnd && "ending",
    t.full && "capacity",
    milestone && t.paying && "milestone",
    !t.paidAt && "pending",
    t.paidAt && !t.paying && "ended",
  ]
    .filter(Boolean)
    .join(" ");
  return html`<details data-groups="${tags}">
    <summary><span><b>${t.name}</b><small>${t.paidAt ? t.plan : "Signup"} · ${t.billing.state.replace("_", " ")}</small></span>
      <span class="reason ${issue ? "warn" : ""}">${reason}${t.issues.length > 1 ? ` +${t.issues.length - 1}` : ""}
      <small>${t.waiting ? `${t.waiting} waiting · oldest ${ago(t.oldest)}` : hint}</small></span></summary>
    <div class="inside">
    ${issue ? html`<p class="warn">${t.issues.join(" · ")}</p>` : ""}
    <div class="grid"><div>
    ${line("Signup link", t.signupSource ?? "Unknown")}
    ${t.reportedSource ? line("Owner’s answer", [SOURCE_NAMES[t.reportedSource], t.sourceDetail].filter(Boolean).join(" · ")) : ""}
    ${t.feedback ? line("Cancellation feedback", t.feedback.replaceAll("_", " ")) : ""}
    ${line("Created", date(t.created))}${line("First payment", date(t.paidAt))}
    ${billingDate()}
    ${t.cancelAtPeriodEnd && t.paymentFailedAt ? line("Cancellation", date(t.currentPeriodEnd)) : ""}
    ${line("First widget load", date(t.installed))}${line("Widget", hint)}
    ${line("Install email sent", date(t.installMail))}
    ${line("Latest lifecycle email", t.lastMail ? `${t.lastMail.replaceAll("_", " ")} · ${date(t.mailed)}` : "—")}
    ${line("Owners who opted out of tips", t.stopped)}
    </div><div>
    ${line("New visitor chats · 28 days", t.chats)}
    ${line("With a first reply", t.answered)}${line("API first replies", t.automated)}
    ${line("Latest first reply", ago(t.lastReply))}
    ${line("Waiting over 48h", t.waiting)}
    ${line("Members + open invites", `${t.members} + ${t.invites}${plan ? ` / ${plan.operators}` : ""}`)}
    ${line("Storage", `${t.storage.toFixed(2) + (plan ? ` / ${plan.storageGB}` : "")} GB`)}
    ${line("First completed import", t.source ?? "—")}
    </div></div>
    <div class="links">${t.stripe ? html`<a href="https://dashboard.stripe.com/customers/${encodeURIComponent(t.stripe)}" rel="noreferrer">Stripe customer ↗</a>` : ""}
    ${t.founder && t.conversation ? html`<a href="/?workspace=${t.founder}&amp;conversation=${t.conversation}">Open welcome chat ↗</a>` : ""}</div></div>
  </details>`;
}

function roster(teams: Customer[], now: Date) {
  const filters = [
    ["all", "All"],
    ["attention", "Needs attention"],
    ["paid", "Subscribed"],
    ["risk", "Payment failed"],
    ["waiting", "Waiting 48h"],
    ["silent", "Quiet widget"],
    ["install", "Setup"],
    ["ending", "Ending"],
    ["capacity", "Plan limit"],
    ["milestone", "Four weeks"],
    ["pending", "Pending"],
    ["ended", "Ended"],
  ] as const;
  function priority(t: Customer) {
    if (t.paying && t.paymentFailedAt) return 0;
    if (t.paying && t.waiting) return 1;
    if (t.silent) return 2;
    if (t.late) return 3;
    if (t.issues.length) return 4;
    return t.paying ? 5 : 6;
  }
  return html`<section id="customers"><h2>Customers</h2>
    <p>Expand a workspace for billing, setup and support activity.</p>
    ${teams.some((t) => t.silent) ? html`<p>A quiet widget had visits on five of the preceding seven days, then no recorded load for 48 hours.</p>` : ""}
    <div class="filters">${filters.map(([id, label]) => html`<button type="button" value="${id}" aria-pressed="${id === "all" ? "true" : "false"}">${label}</button>`)}</div>
    <input type="search" aria-label="Find a workspace" placeholder="Find a workspace" autocomplete="off">
    <div id="rows">${[...teams].sort((a, b) => priority(a) - priority(b)).map((t) => teamRow(t, now))}</div>
    <p id="count" aria-live="polite">${teams.length} workspaces</p></section>`;
}

function history(samples: Day[], now: Date) {
  const age = (d: Day) =>
    Math.floor(now.getTime() / DAY_MS) - Math.floor(Date.parse(d.day) / DAY_MS);
  const days = samples.filter((d) => age(d) < HISTORY_DAYS);
  if (!days.length)
    return html`<section id="trends"><h2>Trends</h2><p>No samples in the last 90 days. Check the Cloud worker if this stays empty.</p></section>`;
  const chart = (key: "subscriptions" | "listUsd" | "replying" | "waiting", label: string) => {
    const max = Math.max(1, ...days.map((d) => d[key]));
    return html`<div class="chart"><h3>${label} · ${days.at(-1)?.[key]}</h3>
      <div class="bars">${days.map((d) => html`<i data-age="${age(d)}" data-day="${d.day}" data-value="${d[key]}" style="height:${Math.max(1, (100 * d[key]) / max)}%" title="${d.day} · ${d[key]}"></i>`)}</div>
      <div class="axis"><small>${days.at(0)?.day}</small><small>${days.at(-1)?.day}</small></div></div>`;
  };
  return html`<section id="trends"><div class="axis"><h2>Trends</h2><select id="range" aria-label="Trend period"><option value="90">90 days</option><option value="30">30 days</option><option value="7">7 days</option></select></div><p>Last sample per UTC day. Missing dates have no measurement. Latest sample at ${days.at(-1)?.sampledAt.toISOString().slice(0, 16).replace("T", " ")} UTC.</p>
    <div class="grid">${chart("subscriptions", "Subscriptions")}${chart("listUsd", "Monthly list price · USD")}${chart("replying", "Teams replying · rolling 28 days")}${chart("waiting", "Chats waiting over 48 hours")}</div>
    <details><summary>Daily values</summary><div class="scroll"><table><thead><tr>${["Day", "Subscriptions", "List price", "At risk", "Ending", "Installed", "With chats", "Replying", "Chats", "Waiting", "Quiet widgets"].map((v) => html`<th>${v}</th>`)}</tr></thead>
    <tbody>${days.toReversed().map((d) => html`<tr data-age="${age(d)}">${[d.day, d.subscriptions, money(d.listUsd), money(d.atRiskUsd), money(d.endingUsd), d.installed, d.chatting, d.replying, d.chats, d.waiting, d.lostWidgets].map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody></table></div></details></section>`;
}

function reports(teams: Customer[], now: Date, tot: Day) {
  const paid = teams.filter((t) => t.paying);
  const sum = (value: (team: Customer) => number) => paid.reduce((n, t) => n + value(t), 0);
  const mature = teams.filter((t) => t.paidAt && now.getTime() - t.paidAt.getTime() >= 7 * DAY_MS);
  const inWeek = (t: Customer, d: Date | null) =>
    t.paidAt && d && d >= t.paidAt && d.getTime() - t.paidAt.getTime() < 7 * DAY_MS;
  const activated = mature.filter((t) => inWeek(t, t.firstReply));
  const fourWeeks = activated.filter(
    (t) => t.paidAt && now.getTime() - t.paidAt.getTime() >= 28 * DAY_MS,
  );
  const ended = teams.filter((t) => t.paidAt && !t.paying);
  const signups = Map.groupBy(teams, (t) => t.signupSource ?? "Unknown");
  const answers = Map.groupBy(teams, (t) => t.reportedSource);
  const conversion = (group: Customer[]) =>
    ratio(group.filter((t) => t.paidAt).length, group.length);
  const feedback = Map.groupBy(
    teams.filter((t) => t.cancelAtPeriodEnd || (!t.paying && t.paidAt)),
    (t) => t.feedback?.replaceAll("_", " ") ?? "Unknown",
  );
  const sources = new Set(paid.map((t) => t.source).filter(Boolean));
  return html`<div class="grid">
  <section id="activation"><h2>Activation</h2>
  <p>Existing Cloud signups, including ended subscriptions until deletion. Week one starts at first payment.</p>
  ${line("Ever paid", ratio(teams.filter((t) => t.paidAt).length, teams.length))}
  ${line("Paid at least a week ago", mature.length)}
  ${line("Widget loaded in week one", ratio(mature.filter((t) => inWeek(t, t.installed)).length, mature.length))}
  ${line("Visitor wrote in week one", ratio(mature.filter((t) => inWeek(t, t.firstChat)).length, mature.length))}
  ${line("Team replied in week one", ratio(activated.length, mature.length))}
  ${line("Replied in weeks one and four", ratio(fourWeeks.filter((t) => t.returned).length, fourWeeks.length))}
  <p>Week four includes only teams that replied in week one and finished four weeks. A manual test can count as a chat.</p>
  </section>
  <section id="revenue"><h2>Revenue</h2><p>Monthly list prices before discounts. Payment failures and scheduled cancellations can overlap.</p>
  ${PLAN_IDS.map((plan) => {
    const n = paid.filter((t) => t.plan === plan).length;
    return line(
      `${plan} · ${n} × ${money(PLANS[plan].monthlyUsd)}`,
      money(n * PLANS[plan].monthlyUsd),
    );
  })}
  ${line("Payment failed", money(tot.atRiskUsd))}
  ${line("Scheduled to end", money(tot.endingUsd))}
  ${line("Ended subscriptions", ended.length)}
  ${line("Ended with a payment failure", ended.filter((t) => t.paymentFailedAt).length)}
  ${line("Ended without a chat in month one", ended.filter((t) => !t.firstChat).length)}
  ${line("Teams sent recovery emails · 28 days", teams.filter((t) => t.recovered).length)}
  ${line("Teams sent upgrade emails · 28 days", teams.filter((t) => t.upgraded).length)}
  <details><summary>Cancellation feedback</summary>
  <p>Current cancellations and ended subscriptions. Only the fixed Stripe choice is kept.</p>
  ${feedback.size ? Array.from(feedback, ([reason, list]) => line(reason, list.length)) : "No cancellations."}</details>
  </section>
  <section id="usage"><h2>Support activity</h2><p>Visitor chats started in 28 days. Includes API replies. Excludes welcome chats, bot tests and imported history.</p>
  ${line("New visitor chats", tot.chats)}
  ${line(
    "Answered",
    ratio(
      sum((t) => t.answered),
      tot.chats,
    ),
  )}
  ${line(
    "Answered in 24h",
    ratio(
      sum((t) => t.fast),
      sum((t) => t.eligible),
    ),
  )}
  ${line("Teams without new chats", paid.length - tot.chatting)}
  ${line("Chats waiting over 48h", tot.waiting)}
  ${line("Teams with repeat activity", paid.filter((t) => t.repeatVisitors).length)}
  <p>The 24h rate includes unanswered chats once a day has passed. Waiting includes older open chats, except snoozed chats and blocked visitors. Repeat activity requires two visitors across two days.</p>
  </section>
  <section><h2>Adoption</h2><p>Subscribed teams with each feature set up. API replies cover the last 28 days.</p>
  ${line("Multiple members", paid.filter((t) => t.members > 1).length)}
  ${line("Member with mobile alerts", paid.filter((t) => t.mobile).length)}
  ${line("Saved replies", paid.filter((t) => t.saved).length)}
  ${line("Published articles", paid.filter((t) => t.articles).length)}
  ${line("Campaigns", paid.filter((t) => t.campaigns).length)}
  ${line("Enabled webhooks", paid.filter((t) => t.hooks).length)}
  ${line("API first replies", paid.filter((t) => t.automated).length)}
  ${line("Near a plan limit", paid.filter((t) => t.full).length)}
  ${line("Total storage", `${sum((t) => t.storage).toFixed(2)} GB`)}
  ${line("Completed an import", paid.filter((t) => t.source).length)}
  ${Array.from(sources).map((source) => line(`First import · ${source}`, paid.filter((t) => t.source === source).length))}
  </section>
  <section id="acquisition"><h2>Signup sources</h2>
  <h3>How owners found Dinghy</h3>
  <p>First workspaces that paid at least once, grouped by the owner’s answer. Later workspaces and older signups have no answer.</p>
  ${Array.from(answers)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([source, list]) => {
      if (!source) return "";
      const label = SOURCE_NAMES[source];
      if (!FOLLOW_UPS[source]) return line(label, conversion(list));
      const details = Map.groupBy(list, (t) => t.sourceDetail ?? "Unspecified");
      return html`<details><summary>${label} · ${conversion(list)}</summary>
      ${Array.from(details, ([detail, group]) => line(detail, conversion(group)))}</details>`;
    })}
  ${line("No answer", answers.get(null)?.length ?? 0)}
  <h3>Signup links</h3>
  <p>Workspaces that paid at least once, by signup link. A known referrer takes precedence over the page. Unattributed and older signups appear under Unknown.</p>
  ${signups.size ? Array.from(signups, ([name, list]) => line(name, conversion(list))) : "No signups yet."}
  </section>
  <section id="cash"><h2>Monthly cash flow</h2>
  <p>Use the Stripe payout after fees and refunds, and costs for the same month. Values stay in this tab and clear on refresh.</p>
  <label>Net payout · USD<input type="number" step="0.01" id="payout" autocomplete="off"></label>
  <label>Hosting and other expenses · USD<input type="number" min="0" step="0.01" id="expenses" autocomplete="off"></label>
  <output id="balance" aria-live="polite">Enter both amounts.</output></section>
  </div>`;
}

export function registerAdmin(
  app: App,
  db: Database,
  setup: Setup,
  adminId: string,
  supportId: string | undefined,
) {
  // This is a separate document. Never load the operator app, its extensions or session replay.
  app.get("/v1/operator/cloud-admin", async (c) => {
    if (
      c.get("operatorId") !== adminId ||
      c.get("twoFactor") !== "on" ||
      c.req.header("authorization") !== undefined
    )
      return c.notFound();
    const now = new Date();
    const [teams, days, state, alerts] = await Promise.all([
      customers(db, supportId, now, setup),
      db.select().from(cloudDay).orderBy(desc(cloudDay.day)).limit(HISTORY_DAYS),
      workerState(db),
      db.execute<{
        oldest_due_seconds: number;
        retries_waiting: string;
        failures_5m: string;
        first_sent_p95_seconds: number | null;
      }>(sql`select * from alert_metrics()`),
    ]);
    const tot = totals(teams, now);
    const metric = alerts.rows[0];
    const nonce = randomBytes(18).toString("base64");
    c.header(
      "content-security-policy",
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    );
    c.header("referrer-policy", "no-referrer");
    c.header("x-robots-tag", "noindex, nofollow");
    return c.html(html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Cloud dashboard · Dinghy</title><style>${raw(styles)}</style></head>
    <body><header><img src="/assets/icon.svg" width="36" height="36" alt=""><h1>Dinghy Cloud</h1><a href="/">Back to inbox</a></header>
    <main><nav>${["Customers", "Trends", "Activation", "Revenue", "Usage", "Acquisition", "Service"].map((name) => html`<a href="#${name.toLowerCase()}">${name}</a>`)}</nav>
    <div class="axis"><h2>Overview</h2><small>${now.toISOString().slice(0, 16).replace("T", " ")} UTC · <a href="">Refresh</a></small></div>
    <div class="cards">${card("Subscriptions", tot.subscriptions, "Including payment grace")}${card("Monthly list price", money(tot.listUsd), `${money(tot.atRiskUsd)} at risk`)}${card("Teams replying", tot.chatting ? `${tot.replying} of ${tot.chatting}` : "—", "With new chats in 28 days")}${card("Waiting over 48h", tot.waiting, "Open, unsnoozed chats")}</div>
    ${roster(teams, now)}${history(days.reverse(), now)}${reports(teams, now, tot)}
    <section id="service"><h2>Service</h2><p>All Cloud traffic. A successful send does not confirm that an operator saw the alert.</p>
    <div class="cards">${card("Worker", state, "Last heartbeat check")}${card("Oldest due alert", metric ? `${Math.round(metric.oldest_due_seconds)}s` : "—", `${metric?.retries_waiting ?? "—"} retries waiting`)}${card("Failed alerts", metric?.failures_5m ?? "—", "Last 5 minutes")}${card("First alert · p95", metric?.first_sent_p95_seconds == null ? "—" : `${metric.first_sent_p95_seconds.toFixed(1)}s`, "Successful sends · 5 minutes")}</div>
    </section></main><script nonce="${nonce}">${raw(interactions)}</script></body></html>`);
  });
}
