// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { sql } from "drizzle-orm";
import type { Transaction } from "../../apps/server/src/db/tenant.ts";
import { countedConversation } from "../../apps/server/src/messages.ts";
import type { Tip } from "./follow-up.ts";

export const ONBOARDING_DAYS = {
  install: 1,
  team: 3,
  check_in: 7,
  campaigns: 14,
  analytics: 21,
  review: 30,
  updates: 35,
  week_six: 42,
  week_eight: 56,
} as const;

export type Signals = {
  chats: number;
  answered: number;
  closed: number;
  responders: number;
  pages: number;
  waited: boolean;
  overnight: boolean;
  notes: boolean;
  snoozed: boolean;
  tested: boolean;
  team: boolean;
  campaign: boolean;
  results: boolean;
  visits: number;
  recent: boolean;
  saved: boolean;
  articles: boolean;
  ratings: boolean;
  hours: boolean;
  assign: boolean;
  labels: boolean;
  wait: boolean;
  forwarding: boolean;
};

export async function tipSignals(tx: Transaction, id: string, now: Date) {
  const at = sql`${now.toISOString()}::timestamptz`;
  const {
    rows: [result],
  } = await tx.execute<Signals>(sql`
  with chats as (
   select c.id,c.status,c.started_page,c.waiting_since,c.snoozed_at,
    min(m.created_at) filter(where m.author_visitor_id is not null) as first_message,
    min(m.created_at) filter(where m.author_operator_id is not null and m.kind in ('text','image','file')) as first_reply,
    bool_or(m.kind='note') as noted
   from conversation c join message m on m.workspace_id=${id} and m.conversation_id=c.id
   where c.workspace_id=${id} and ${countedConversation(sql`c`)}
    and c.created_at >= ${at}-interval '60 days' and m.deleted_at is null
   group by c.workspace_id,c.id having bool_or(m.author_visitor_id is not null)
  )
  select count(*)::int as chats,count(first_reply)::int as answered,
   (count(first_reply) filter(where status='closed'))::int as closed,
   count(distinct started_page)::int as pages,
   coalesce(bool_or((first_reply is null and status='open' and waiting_since < ${at}-interval '10 minutes')
     or first_reply-first_message>=interval '10 minutes'),false) as waited,
   coalesce(bool_or(first_reply-first_message>=interval '8 hours'),false) as overnight,
   coalesce(bool_or(noted),false) as notes, (coalesce(bool_or(snoozed_at is not null),false) or exists(select 1 from event where workspace_id=${id} and kind='conversation.snoozed')) as snoozed,
   (select count(distinct m.author_operator_id)::int from message m join chats c on c.id=m.conversation_id
    where m.workspace_id=${id} and m.kind in ('text','image','file')) as responders,
   exists(select 1 from conversation where workspace_id=${id} and not welcome) as tested,
   ((select count(*) from workspace_member where workspace_id=${id} and removed_at is null)>1 or
    exists(select 1 from invite where workspace_id=${id} and used_at is null and revoked_at is null and expires_at>${at})) as team,
   exists(select 1 from campaign where workspace_id=${id}) as campaign,
   exists(select 1 from campaign_day where workspace_id=${id} and sent>0 and day < ${at}::date) as results,
   (select coalesce(sum(visits),0)::int from site_hour where workspace_id=${id} and hour >= ${at}-interval '14 days') as visits,
   exists(select 1 from site_hour where workspace_id=${id} and hour>=${at}-interval '3 hours' and visits>0) as recent,
   exists(select 1 from saved_reply where workspace_id=${id}) as saved,
   exists(select 1 from article where workspace_id=${id} and published_at is not null) as articles,
   (exists(select 1 from widget_settings where workspace_id=${id} and rating) or
    exists(select 1 from message where workspace_id=${id} and metadata ? 'rating')) as ratings,
   exists(select 1 from business_hours where workspace_id=${id} and enabled) as hours,
   exists(select 1 from automation where workspace_id=${id} and assign_in_turn) as assign,
   exists(select 1 from automation where workspace_id=${id} and page_labels<>'[]'::jsonb) as labels,
   exists(select 1 from automation where workspace_id=${id} and wait_alert_minutes is not null) as wait,
   exists(select 1 from workspace where id=${id} and email_inbox_token is not null) as forwarding
  from chats`);
  return result;
}

interface Owner {
  tipTopics: string[];
  email: string;
  alerts: boolean;
  mobile: boolean;
  answered: boolean;
  productUpdates: boolean;
}

export function tipFor(
  kind: keyof typeof ONBOARDING_DAYS,
  installed: boolean,
  s: Signals,
  o: Owner,
  inbound: boolean,
): Tip | "install" | "team" | "check_in" | "review" | "updates" | undefined {
  const saved = s.answered > 0 && !s.saved;
  switch (kind) {
    case "install":
      return installed ? undefined : "install";
    case "team":
      if (!installed) return "stuck";
      if (!o.alerts) return "alerts";
      if (!s.tested) return "testchat";
      if (saved) return "saved";
      return s.team ? undefined : "team";
    case "check_in":
      return installed && s.chats > 0 ? "check_in" : "quietsetup";
    case "campaigns":
      return s.visits > 0 && !s.campaign ? "campaigns" : undefined;
    case "analytics":
      if (s.results) return "results";
      if (s.chats >= 5) return "analytics";
      return s.visits >= 20 ? "pages" : undefined;
    case "review":
      return s.chats > 0 || s.visits > 0 ? "review" : undefined;
    case "updates":
      return o.productUpdates && s.saved ? "updates" : undefined;
    case "week_six":
    case "week_eight": {
      const choices: [Tip, boolean][] = [
        ["results", s.results],
        ["saved", saved],
        ["hours", s.overnight && !s.hours],
        ["notes", s.responders >= 2 && !s.notes],
        ["assign", s.responders >= 2 && !s.assign],
        ["wait", s.waited && o.alerts && !s.wait],
        ["labels", s.pages >= 3 && !s.labels],
        ["articles", s.saved && !s.articles],
        ["ratings", s.closed >= 5 && !s.ratings],
        ["support", inbound && !s.forwarding && /^(support|help|contact)@/i.test(o.email)],
        ["visitors", s.recent && s.waited],
        ["mobiletip", o.answered && !o.mobile],
        ["snooze", s.chats >= 20 && !s.snoozed],
      ];
      return choices.find(([topic, useful]) => useful && !o.tipTopics.includes(topic))?.[0];
    }
  }
}
