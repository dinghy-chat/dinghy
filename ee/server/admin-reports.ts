// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { html } from "hono/html";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { FOLLOW_UPS, SOURCE_NAMES } from "../discovery.ts";
import { PLAN_IDS, PLANS } from "../plans.ts";
import type { Customer, Day } from "./admin-data.ts";
import {
  capital,
  count,
  figure,
  line,
  meter,
  money,
  part,
  ratio,
  share,
  words,
} from "./admin-parts.ts";

export type Alerts = {
  oldest_due_seconds: number;
  retries_waiting: string;
  failures_5m: string;
  first_sent_p95_seconds: number | null;
};
export function growth(teams: Customer[], now: Date) {
  const mature = teams.filter((t) => t.paidAt && now.getTime() - t.paidAt.getTime() >= 7 * DAY_MS);
  const inWeek = (t: Customer, d: Date | null) =>
    t.paidAt && d && d >= t.paidAt && d.getTime() - t.paidAt.getTime() < 7 * DAY_MS;
  const activated = mature.filter((t) => inWeek(t, t.firstReply));
  const fourWeeks = activated.filter(
    (t) => t.paidAt && now.getTime() - t.paidAt.getTime() >= 28 * DAY_MS,
  );
  const steps: [label: string, n: number][] = [
    ["Paid at least a week ago", mature.length],
    ["Widget loaded in week one", mature.filter((t) => inWeek(t, t.installed)).length],
    ["Visitor wrote in week one", mature.filter((t) => inWeek(t, t.firstChat)).length],
    ["Team replied in week one", activated.length],
  ];
  const signups = Map.groupBy(teams, (t) => t.signupSource ?? "Unknown");
  const answers = Map.groupBy(teams, (t) => t.reportedSource);
  const paidIn = (group: Customer[]) => group.filter((t) => t.paidAt).length;
  const ranked = <Key>(groups: Map<Key, Customer[]>) =>
    Array.from(groups).sort((a, b) => b[1].length - a[1].length);
  // The bar's length is the signups, against the largest source. Its solid part is who paid.
  const source = (label: string, group: Customer[], largest: number) => {
    const paid = paidIn(group);
    return html`<span class="part"><span>${label}</span><b>${count(paid)} of ${count(group.length)}<em>${Math.round(share(paid, group.length))}%</em></b><i class="meter" style="width:${share(group.length, largest).toFixed(1)}%"><i style="width:${share(paid, group.length).toFixed(1)}%"></i></i></span>`;
  };
  const largestAnswer = Math.max(
    1,
    ...Array.from(answers, ([name, list]) => (name ? list.length : 0)),
  );
  const largestLink = Math.max(1, ...Array.from(signups.values(), (list) => list.length));
  const paidKey = html`<p class="keys"><i class="key"></i>Paid <i class="key pale"></i>Signed up</p>`;
  return html`<section class="view" id="growth" tabindex="-1"><div class="head"><h2>Growth</h2>
  <p>Existing Cloud signups, including ended subscriptions until deletion.</p></div>
  <section class="card" id="activation"><h3>Activation</h3><p>Week one starts at first payment. A manual test can count as a chat.</p>
  <ol class="funnel">${steps.map(([label, n]) => html`<li><strong>${count(n)}</strong><span>${label}</span><small>${ratio(n, mature.length)}</small>${meter(share(n, mature.length))}</li>`)}</ol>
  <div class="pair"><div>${part("Ever paid", paidIn(teams), teams.length)}<p>All existing signups.</p></div>
  <div>${part("Replied in weeks one and four", fourWeeks.filter((t) => t.returned).length, fourWeeks.length)}<p>Week four includes only teams that replied in week one and finished four weeks.</p></div></div></section>
  <div class="pair" id="acquisition">
  <section class="card"><h3>How owners found Dinghy</h3>
  <p>First workspaces that paid at least once, grouped by the owner’s answer. Later workspaces and older signups have no answer.</p>${paidKey}
  ${ranked(answers).map(([name, list]) => {
    if (!name) return "";
    const label = SOURCE_NAMES[name];
    if (!FOLLOW_UPS[name]) return source(label, list, largestAnswer);
    const details = Map.groupBy(list, (t) => t.sourceDetail ?? "Unspecified");
    return html`<details class="more"><summary aria-label="${label} · ${ratio(paidIn(list), list.length)}">${source(label, list, largestAnswer)}</summary>
      <div>${ranked(details).map(([detail, group]) => source(detail, group, largestAnswer))}</div></details>`;
  })}
  ${line("No answer", answers.get(null)?.length ?? 0)}</section>
  <section class="card"><h3>Signup links</h3>
  <p>Workspaces that paid at least once, by signup link. A known referrer takes precedence over the page. Unattributed and older signups appear under Unknown.</p>${paidKey}
  ${signups.size ? ranked(signups).map(([name, list]) => source(capital(name), list, largestLink)) : html`<p>No signups yet.</p>`}</section></div></section>`;
}

export function revenue(teams: Customer[], tot: Day) {
  const paid = teams.filter((t) => t.paying);
  const ended = teams.filter((t) => t.paidAt && !t.paying);
  const leaving = teams.filter((t) => t.cancelAtPeriodEnd || (!t.paying && t.paidAt));
  const feedback = Map.groupBy(leaving, (t) => (t.feedback ? words(t.feedback) : "Unknown"));
  const plans = PLAN_IDS.map((id) => {
    const n = paid.filter((t) => t.plan === id).length;
    const price = PLANS[id].monthlyUsd;
    return { id, n, price, total: n * price };
  });
  return html`<section class="view" id="revenue" tabindex="-1"><div class="head"><h2>Revenue</h2>
  <p>Monthly list prices before discounts.</p></div>
  <section class="card"><h3>List price by plan</h3><div class="axis"><strong class="big">${money(tot.listUsd)}</strong><small>${count(tot.subscriptions)} subscriptions</small></div>
  <div class="mix" aria-hidden="true">${plans.map(({ id, total }) => (total ? html`<i class="plan-${id}" style="flex-grow:${total}"></i>` : ""))}</div>
  <div class="plans">${plans.map(({ id, n, price, total }) => html`<div class="figure"><h4><i class="key plan-${id}"></i>${capital(id)}</h4><strong>${money(total)}</strong><small>${count(n)} × ${money(price)} · ${Math.round(share(total, tot.listUsd))}%</small></div>`)}</div></section>
  <div class="pair"><section class="card"><h3>At risk</h3><p>Payment failures and scheduled cancellations can overlap.</p>
  <div class="figures">${figure("Payment failed", money(tot.atRiskUsd), "Monthly list price", tot.atRiskUsd ? "bad" : undefined)}${figure("Scheduled to end", money(tot.endingUsd), "Monthly list price", tot.endingUsd ? "warn" : undefined)}</div>
  ${line("Teams sent recovery emails · 28 days", teams.filter((t) => t.recovered).length)}
  ${line("Teams sent upgrade emails · 28 days", teams.filter((t) => t.upgraded).length)}</section>
  <section class="card"><h3>Ended subscriptions</h3><p>Included until the workspace is deleted.</p>
  <div class="figures">${figure("Ended", ended.length, "Subscriptions")}</div>
  ${line("Ended with a payment failure", ended.filter((t) => t.paymentFailedAt).length)}
  ${line("Ended without a chat in month one", ended.filter((t) => !t.firstChat).length)}</section>
  <section class="card"><h3>Cancellation feedback</h3><p>Current cancellations and ended subscriptions. Only the fixed Stripe choice is kept.</p>
  ${feedback.size ? Array.from(feedback, ([reason, list]) => part(capital(reason), list.length, leaving.length)) : html`<p>No cancellations.</p>`}</section>
  <section class="card" id="cash"><h3>Monthly cash flow</h3>
  <p>Use the Stripe payout after fees and refunds, and costs for the same month. Values stay in this tab and clear on refresh.</p>
  <div class="fields"><label>Net payout · USD<input type="number" step="0.01" id="payout" autocomplete="off"></label>
  <label>Hosting and other expenses · USD<input type="number" min="0" step="0.01" id="expenses" autocomplete="off"></label></div>
  <output id="balance" for="payout expenses" aria-live="polite">Enter both amounts.</output></section></div></section>`;
}

export function support(teams: Customer[], tot: Day) {
  const paid = teams.filter((t) => t.paying);
  const sum = (value: (team: Customer) => number) => paid.reduce((n, t) => n + value(t), 0);
  const having = (holds: (team: Customer) => unknown) => paid.filter(holds).length;
  const adopted = (label: string, holds: (team: Customer) => unknown) =>
    part(label, having(holds), paid.length);
  const sources = new Set(paid.map((t) => t.source).filter(Boolean));
  const rate = (label: string, n: number, d: number) =>
    html`<section class="card rate"><h3>${label}</h3><div class="axis"><strong class="big">${d ? `${Math.round(share(n, d))}%` : "—"}</strong><small>${d ? `${count(n)} of ${count(d)} chats` : "No sample"}</small></div>${meter(share(n, d))}</section>`;
  const answered = sum((t) => t.answered);
  const fast = sum((t) => t.fast);
  const eligible = sum((t) => t.eligible);
  const repeated = having((t) => t.repeatVisitors);
  const ofPaid = `Of ${count(paid.length)} subscribed`;
  return html`<section class="view" id="support" tabindex="-1"><div class="head"><h2>Support</h2>
  <p>Visitor chats started in 28 days. Includes API replies. Excludes welcome chats, bot tests and imported history.</p></div>
  <div class="pair" id="usage">${rate("Answered", answered, tot.chats)}${rate("Answered in 24h", fast, eligible)}</div>
  <section class="card"><h3>Support activity</h3><div class="figures">
  ${figure("New visitor chats", tot.chats, "In 28 days")}
  ${figure("Chats waiting over 48h", tot.waiting, "Open, unsnoozed chats", tot.waiting ? "warn" : undefined)}
  ${figure("Teams without new chats", paid.length - tot.chatting, ofPaid)}
  ${figure("Teams with repeat activity", repeated, ofPaid)}</div>
  <p>The 24h rate includes unanswered chats once a day has passed. Waiting includes older open chats, except snoozed chats and blocked visitors. Repeat activity requires two visitors across two days.</p></section>
  <section class="card" id="adoption"><h3>Adoption</h3><p>Subscribed teams with each feature set up. API replies cover the last 28 days.</p>
  <div class="parts">
  ${adopted("Multiple members", (t) => t.members > 1)}
  ${adopted("Member with mobile alerts", (t) => t.mobile)}
  ${adopted("Saved replies", (t) => t.saved)}
  ${adopted("Published articles", (t) => t.articles)}
  ${adopted("Campaigns", (t) => t.campaigns)}
  ${adopted("Enabled webhooks", (t) => t.hooks)}
  ${adopted("API first replies", (t) => t.automated)}
  ${adopted("Near a plan limit", (t) => t.full)}
  ${adopted("Completed an import", (t) => t.source)}
  ${Array.from(sources, (source) => adopted(`First import · ${source}`, (t) => t.source === source))}</div>
  ${line("Total storage", `${sum((t) => t.storage).toFixed(2)} GB`)}</section></section>`;
}

export function service(worker: string, alerts: Alerts | undefined) {
  const p95 = alerts?.first_sent_p95_seconds;
  return html`<section class="view" id="service" tabindex="-1"><div class="head"><h2>Service</h2>
    <p>All Cloud traffic. A successful send does not confirm that an operator saw the alert.</p></div>
    <section class="card"><div class="figures">
    ${figure("Worker", capital(worker), "Last heartbeat check", worker === "ok" ? "good" : "bad")}
    ${figure("Oldest due alert", alerts ? `${Math.round(alerts.oldest_due_seconds)}s` : "—", `${alerts?.retries_waiting ?? "—"} retries waiting`)}
    ${figure("Failed alerts", alerts?.failures_5m ?? "—", "Last 5 minutes", Number(alerts?.failures_5m) > 0 ? "bad" : undefined)}
    ${figure("First alert · p95", p95 == null ? "—" : `${p95.toFixed(1)}s`, "Successful sends · 5 minutes")}
    </div></section></section>`;
}
