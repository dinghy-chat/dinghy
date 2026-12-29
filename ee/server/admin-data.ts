// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { z } from "@hono/zod-openapi";
import { desc, sql } from "drizzle-orm";
import { cloudDay } from "../../apps/server/src/db/schema.ts";
import { type Database, readSlowly } from "../../apps/server/src/db/tenant.ts";
import { firstReplies } from "../../apps/server/src/first-replies.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../apps/server/src/time.ts";
import { SOURCES } from "../discovery.ts";
import { PLAN_IDS, PLANS } from "../plans.ts";
import { billingState } from "./lifecycle.ts";
import { BYTES_PER_GB } from "./limits.ts";
import type { Notify } from "./telegram.ts";

const timestamp = z.coerce.date().nullable();
const CustomerRow = z.object({
  paidAt: timestamp,
  readOnlyAt: timestamp,
  paymentFailedAt: timestamp,
  currentPeriodEnd: timestamp,
  cancelAtPeriodEnd: z.boolean(),
  status: z.string().nullable(),
  name: z.string(),
  created: z.coerce.date(),
  active: z.boolean(),
  suspended: z.boolean(),
  plan: z.enum(PLAN_IDS).nullable(),
  stripe: z.string().nullable(),
  founder: z.string().nullable(),
  conversation: z.string().nullable(),
  hasSite: z.boolean(),
  installed: timestamp,
  lastLoad: timestamp,
  regular: z.boolean(),
  waiting: z.number(),
  oldest: timestamp,
  chats: z.number(),
  answered: z.number(),
  automated: z.number(),
  eligible: z.number(),
  fast: z.number(),
  weeks: z.number(),
  lastReply: timestamp,
  firstChat: timestamp,
  firstReply: timestamp,
  returned: z.boolean(),
  repeatVisitors: z.boolean(),
  members: z.number(),
  invites: z.number(),
  bytes: z.number(),
  campaigns: z.boolean(),
  articles: z.boolean(),
  saved: z.boolean(),
  hooks: z.boolean(),
  mobile: z.boolean(),
  signupSource: z.string().nullable(),
  reportedSource: z.enum(SOURCES).nullable(),
  sourceDetail: z.string().nullable(),
  feedback: z.string().nullable(),
  recovered: z.boolean(),
  upgraded: z.boolean(),
  source: z.string().nullable(),
  lastMail: z.string().nullable(),
  mailed: timestamp,
  installMail: timestamp,
  stopped: z.number(),
});

const INSTALL_DELAY_MS = 2 * DAY_MS;
const SILENT_MS = 2 * DAY_MS;
const CAPACITY_WARNING = 0.9;

async function customer(db: Database, id: string, now: Date, setup?: Setup) {
  const at = sql`${now.toISOString()}::timestamptz`;
  const since = sql`${at} - interval '28 days'`;
  // Bound both windows by the conversation creation index. Older open chats still enter the
  // separate waiting count, including follow-ups after the team's first reply.
  const row = await readSlowly(db, id, async (tx) => {
    const {
      rows: [result],
    } = await tx.execute(sql`
      select w.name, w.created_at as created, w.active, w.suspended_at is not null as suspended,
        cardinality(w.allowed_origins)>0 as "hasSite", w.widget_seen_at as installed,
        w.signup_source as "signupSource",w.reported_source as "reportedSource",
        w.source_detail as "sourceDetail",s.cancellation_feedback as feedback,
        exists(select from workspace_member wm join native_push_device d on d.operator_id=wm.operator_id
          join session se on se.id=d.session_id and se.expires_at>${at}
          where wm.workspace_id=${id} and wm.removed_at is null) as mobile,
        exists(select from lifecycle_email where workspace_id=${id}
          and kind='payment_recovered' and sent_at>=${since}) as recovered,
        exists(select from lifecycle_email where workspace_id=${id}
          and kind='up' and sent_at>=${since}) as upgraded,
        s.plan, s.stripe_customer_id as stripe, s.status, s.paid_at as "paidAt",
        s.payment_failed_at as "paymentFailedAt", s.read_only_at as "readOnlyAt",
        coalesce(s.cancel_at_period_end,false) as "cancelAtPeriodEnd", s.current_period_end as "currentPeriodEnd",
        l.founder_workspace_id as founder, l.founder_conversation_id as conversation,
        (select max(last_seen_at) from widget_site_seen where workspace_id=${id}) as "lastLoad",
        (select count(distinct (hour at time zone 'UTC')::date)>=5 from site_hour
          where workspace_id=${id} and visits>0 and hour>=${at}-interval '9 days'
          and hour<${at}-interval '2 days') as regular,
        q.*,r.*,a.*,m.*,
        (select count(*)::int from invite where workspace_id=${id} and used_at is null
          and revoked_at is null and expires_at>${at}) as invites,
        (coalesce((select sum(byte_size) from attachment where workspace_id=${id}),0)
          +coalesce((select sum(byte_size) from imported_file where workspace_id=${id}),0))::float8 as bytes,
        exists(select from campaign where workspace_id=${id}) as campaigns,
        exists(select from article where workspace_id=${id} and published_at is not null) as articles,
        exists(select from saved_reply where workspace_id=${id}) as saved,
        exists(select from webhook where workspace_id=${id} and enabled) as hooks,
        (select source from import_job where workspace_id=${id} and status='done'
          order by created_at limit 1) as source,
        (select max(sent_at) from lifecycle_email where workspace_id=${id} and kind='install') as "installMail",
        e.kind as "lastMail", e.sent_at as mailed
      from workspace w left join subscription s on s.workspace_id=${id}
      left join welcome_link l on l.customer_workspace_id=${id}
      left join lateral (select kind,sent_at from lifecycle_email where workspace_id=${id}
        and sent_at is not null order by sent_at desc limit 1) e on true
      cross join lateral (
        select count(*)::int as waiting,min(c.waiting_since) as oldest from conversation c
        join visitor v on v.workspace_id=c.workspace_id and v.id=c.visitor_id
        where c.workspace_id=${id} and c.status='open' and c.waiting_since<=${at}-interval '48 hours'
        and (c.snoozed_at is null or c.snoozed_until<=${at}) and not c.welcome
        and not v.is_test and v.blocked_at is null
      ) q
      cross join lateral (
        select count(*)::int as chats,count(replied_at)::int as answered,
          count(api_key_id)::int as automated,max(replied_at) as "lastReply",
          count(*) filter(where asked_at<=${at}-interval '24 hours')::int as eligible,
          count(*) filter(where asked_at<=${at}-interval '24 hours' and wait<=86400)::int as fast,
          count(distinct floor(extract(epoch from ${at}-replied_at)/604800))::int as weeks,
          count(distinct visitor_id)>=2 and count(distinct (asked_at at time zone 'UTC')::date)>=2 as "repeatVisitors"
        from (${firstReplies(id, since)}) recent where has_visitor
      ) r
      cross join lateral (
        select min(asked_at) as "firstChat",min(replied_at) as "firstReply",
          coalesce(bool_or(replied_at>=s.paid_at+interval '21 days'
             and replied_at<s.paid_at+interval '28 days'),false) as returned
        from (${firstReplies(id, sql`s.paid_at`)}) initial
        where has_visitor and created_at<s.paid_at+interval '28 days'
      ) a
      cross join lateral (
        select count(*)::int as members,
          count(*) filter(where role='owner' and onboarding_stopped_at is not null)::int as stopped
        from workspace_member where workspace_id=${id} and removed_at is null
      ) m
      where w.id=${id} and w.deleted_at is null and (not w.active or s.paid_at is not null)
    `);
    return result && CustomerRow.parse(result);
  });
  if (!row) return;
  const billing = billingState(row.active, row.paidAt ? row : null, now);
  const paying =
    row.paidAt !== null &&
    ["active", "ending", "payment_failed"].includes(billing.state) &&
    !(
      billing.state === "ending" &&
      billing.date !== null &&
      Date.parse(billing.date) <= now.getTime()
    );
  const plan = PLANS[row.plan ?? "cloud"];
  const late =
    paying &&
    !row.installed &&
    row.paidAt !== null &&
    now.getTime() - row.paidAt.getTime() >= INSTALL_DELAY_MS;
  // Check install hints within the same concurrency limit, after releasing the transaction.
  // The hourly totals need no hints.
  const check = late && row.hasSite && setup ? await setup.check(id, undefined) : undefined;
  const refused = check !== undefined && check !== "bad_origin" && check.refused.length > 0;
  const silent =
    paying &&
    row.regular &&
    row.lastLoad !== null &&
    now.getTime() - row.lastLoad.getTime() >= SILENT_MS;
  const storage = row.bytes / BYTES_PER_GB;
  const full =
    paying &&
    (storage >= plan.storageGB * CAPACITY_WARNING || row.members + row.invites >= plan.operators);
  const issues = [
    billing.state === "payment_failed" && "Payment failed",
    paying && row.waiting > 0 && "Waiting over 48h",
    silent && "Widget went quiet",
    late && "Setup incomplete",
    paying && row.suspended && "Suspended",
    paying && row.cancelAtPeriodEnd && "Ending",
    full && "Near plan limit",
  ].filter((value): value is string => typeof value === "string");
  return {
    ...row,
    id,
    billing,
    paying,
    late,
    refused,
    silent,
    full,
    storage,
    issues,
    price: paying ? plan.monthlyUsd : 0,
  };
}

export type Customer = NonNullable<Awaited<ReturnType<typeof customer>>>;
export type Day = typeof cloudDay.$inferSelect;

// A tenant transaction cannot be shared. Leave connections for the inbox even on a large install.
const WEB_READS = 2;
export async function customers(
  db: Database,
  supportId: string | undefined,
  now: Date,
  view: Setup | "sample",
) {
  const { rows } = await db.execute<{ id: string }>(
    sql`select id from cloud_customer_ids(${view !== "sample"}) as id`,
  );
  const result: Customer[] = [];
  let next = 0;
  async function read() {
    for (let item = rows[next++]; item; item = rows[next++]) {
      if (item.id === supportId) continue;
      const team = await customer(db, item.id, now, view === "sample" ? undefined : view);
      if (team) result.push(team);
    }
  }
  // The worker shares three connections with imports and scheduled messages.
  if (view === "sample") await read();
  else await Promise.all(Array.from({ length: WEB_READS }, read));
  return result.sort(
    (a, b) => b.created.getTime() - a.created.getTime() || a.id.localeCompare(b.id),
  );
}

export function totals(teams: Customer[], now: Date): Day {
  const active = teams.filter((t) => t.paying);
  const sum = (value: (team: Customer) => number) => active.reduce((n, t) => n + value(t), 0);
  return {
    day: now.toISOString().slice(0, 10),
    sampledAt: now,
    subscriptions: active.length,
    listUsd: sum((t) => t.price),
    atRiskUsd: sum((t) => (t.paymentFailedAt ? t.price : 0)),
    endingUsd: sum((t) => (t.cancelAtPeriodEnd ? t.price : 0)),
    installed: active.filter((t) => t.installed).length,
    chatting: active.filter((t) => t.chats).length,
    replying: active.filter((t) => t.answered).length,
    chats: sum((t) => t.chats),
    waiting: sum((t) => t.waiting),
    lostWidgets: active.filter((t) => t.silent).length,
  };
}

// A single winning write per hour, including after restarts and with several workers.
// Send only aggregate counts, never names, chat text or links into customer workspaces.
export function sampleCloud(
  worker: Database,
  app: Database,
  supportId: string | undefined,
  notify: Notify | undefined,
) {
  let next = 0;
  return async (now = new Date()) => {
    if (now.getTime() < next) return;
    next = now.getTime() + 5 * MINUTE_MS;
    const hour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
    const [last] = await worker.select().from(cloudDay).orderBy(desc(cloudDay.day)).limit(1);
    if (last && last.sampledAt.getTime() >= hour) return;
    const data = totals(await customers(app, supportId, now, "sample"), now);
    const written = await worker
      .insert(cloudDay)
      .values(data)
      .onConflictDoUpdate({
        target: cloudDay.day,
        set: data,
        setWhere: sql`${cloudDay.sampledAt}<${new Date(hour).toISOString()}::timestamptz`,
      })
      .returning();
    if (!notify || !written.length) return;
    const monday = now.getUTCDay() === 1 && last?.day !== data.day;
    if (
      monday ||
      data.waiting > (last?.waiting ?? 0) ||
      data.lostWidgets > (last?.lostWidgets ?? 0)
    ) {
      await notify("signups", {
        title: monday ? "Dinghy Cloud · Monday report" : "Dinghy Cloud · Needs attention",
        fields: [
          ["Subscriptions", String(data.subscriptions)],
          ["Monthly list price", `$${data.listUsd}`],
          ["At risk", `$${data.atRiskUsd}`],
          ["Teams replying (28 days)", `${data.replying} of ${data.chatting} with chats`],
          ["Chats waiting 48h", String(data.waiting)],
          ["Quiet widgets", String(data.lostWidgets)],
        ],
      });
    }
  };
}
