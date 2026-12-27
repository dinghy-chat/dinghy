// The public demo's server: it answers the inbox's requests in the browser, from demo-story.ts, so
// nothing a visitor types leaves the page. The answers have the types of api.ts, so a change to the
// API that the demo misses fails the type check.

import { plainText } from "../../../packages/widget/src/markdown.ts";
import { de } from "../../../packages/widget/src/texts/de.ts";
import { es } from "../../../packages/widget/src/texts/es.ts";
import { fr } from "../../../packages/widget/src/texts/fr.ts";
import { pt } from "../../../packages/widget/src/texts/pt.ts";
import { DAY_MS, MINUTE_MS } from "../../server/src/demo-data.ts";
import * as harbor from "../../server/src/demo-harbor.ts";
import operatorPackage from "../package.json" with { type: "json" };
import type { Analytics, LiveVisitor, Me, Meta, WorkspaceApi } from "./api.ts";
import { campaignResults, campaigns, outboundTo, sentLastWeek } from "./demo-campaigns.ts";
import { FILES } from "./demo-chats.ts";
import * as settings from "./demo-settings.ts";
import {
  addMessage,
  BOT,
  contactDetail,
  contactOf,
  firstReplySeconds,
  iso,
  labels,
  lastSeq,
  me,
  members,
  newId,
  type Person,
  people,
  savedReplies,
  type Thread,
  threads,
  WORKSPACE_ID,
} from "./demo-story.ts";

type Answer<Name extends keyof WorkspaceApi> = WorkspaceApi[Name] extends (
  ...args: never[]
) => Promise<infer Value>
  ? Value
  : never;
/** What a request brings: the parts of its path, its query and its JSON. */
interface Asked {
  id: string;
  other: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
}
type Route = [method: string, path: RegExp, answer: (asked: Asked) => unknown];

/** The server's own bound for a fast first reply. */
const FAST_REPLY_SECONDS = 5 * 60;
/** Less than the silence after which the inbox gives up on a stream. */
const PING_MS = 25_000;
/** A visitor answers the first reply, letter by letter, so the demo feels like a chat. */
const TYPING_AFTER_MS = 1500;
const LETTER_MS = 75;
const SEND_AFTER_MS = 600;
const ANSWERS = [
  "Perfect, thank you!",
  "Great, that helps a lot. Thanks for the quick answer!",
  "Ok, that works for me. Thanks!",
];

class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Refused with ${status}`);
    this.status = status;
  }
}
const notFound = () => new Refused(404);

const encoder = new TextEncoder();
const streams = new Set<ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>>();
let events = 0;
function send(event: string, data: object, id?: string) {
  const text = `event: ${event}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;
  for (const stream of streams) stream.enqueue(encoder.encode(text));
}
function changed(kind: string, conversationId: string | null = null, fromVisitor = false) {
  events += 1;
  send("change", { kind, conversationId, fromVisitor }, `1.${events}`);
}

function openStream(signal: AbortSignal | null | undefined): Response {
  let controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  let ping: ReturnType<typeof setInterval>;
  const stop = () => {
    clearInterval(ping);
    streams.delete(controller);
  };
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(own) {
      controller = own;
      streams.add(own);
      own.enqueue(encoder.encode(`event: ready\ndata: {"cursor":"1.${events}"}\n\n`));
      ping = setInterval(() => own.enqueue(encoder.encode(": ping\n\n")), PING_MS);
      signal?.addEventListener("abort", () => {
        stop();
        own.error(signal.reason);
      });
    },
    cancel: stop,
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function threadOf(id: string): Thread {
  const found = threads.find((one) => one.row.id === id);
  if (found === undefined) throw notFound();
  return found;
}
function personOf(id: string): Person {
  const found = people.find((one) => one.visitor.id === id);
  if (found === undefined) throw notFound();
  return found;
}

const isSnoozed = ({ row }: Thread) => row.snooze !== null;
const waits = (one: Thread) =>
  one.row.status === "open" && !isSnoozed(one) && one.row.waitingSince !== undefined;
const isMineOrFree = ({ row }: Thread) =>
  row.assigneeOperatorId === null || row.assigneeOperatorId === me.id;

function listed(query: URLSearchParams): Answer<"list"> {
  const queue = query.get("queue");
  const assignee = query.get("assignee");
  const label = query.get("label");
  const rises = queue !== null || query.get("sort") === "wait";
  const found = threads.filter((one) => {
    const { row } = one;
    if (row.status !== query.get("status")) return false;
    if (assignee === "me" && row.assigneeOperatorId !== me.id) return false;
    if (assignee === "none" && row.assigneeOperatorId !== null) return false;
    if (label !== null && !row.labelIds.includes(label)) return false;
    if (query.get("startedBy") === "team" && row.startedBy !== "team") return false;
    if (queue === "snoozed") return isSnoozed(one);
    if (queue === "waiting") return waits(one);
    if (queue === "personal") return waits(one) && isMineOrFree(one);
    return true;
  });
  const rows = found.map(({ row }) =>
    rises
      ? {
          ...row,
          queueAt: (queue === "snoozed" ? row.snooze?.until : row.waitingSince) ?? row.updatedAt,
        }
      : { ...row },
  );
  rows.sort((a, b) =>
    "queueAt" in a && "queueAt" in b
      ? String(a.queueAt).localeCompare(String(b.queueAt))
      : b.updatedAt.localeCompare(a.updatedAt),
  );
  const open = threads.filter(({ row }) => row.status === "open");
  return {
    conversations: rows,
    hasMore: false,
    waiting: open.filter(waits).length,
    openBy: {
      all: open.length,
      mine: open.filter(({ row }) => row.assigneeOperatorId === me.id).length,
      unassigned: open.filter(({ row }) => row.assigneeOperatorId === null).length,
    },
    snoozeEndsInMs: null,
  };
}

function history({ id, query }: Asked): Answer<"messages"> {
  const thread = threadOf(id);
  const after = Number(query.get("changesAfter")?.split(".").at(-1) ?? query.get("after") ?? 0);
  // A thread opens with the page before "end".
  const before = Number(query.get("before") ?? Number.NaN) || Number.POSITIVE_INFINITY;
  const messages = thread.messages.filter((one) => {
    const position = Number(one.seq);
    return position > after && position < before;
  });
  return {
    conversation: { ...thread.row },
    messages,
    hasMore: false,
    sync: { cursor: `1.${lastSeq()}`, resync: false },
    visitorOnline: waits(thread),
    visitorPages: thread.person.pages,
    welcome: null,
    receipts: { readSeq: lastSeq(), emails: [], notEmailed: [] },
  };
}

const draftsOf = (conversationId: string) =>
  settings.drafts.filter((one) => one.conversationId === conversationId && one.status === "open");
function draftOf({ other }: Asked) {
  const found = settings.drafts.find((one) => one.id === other);
  if (found === undefined) throw notFound();
  return found;
}
function sendDraft(asked: Asked): Answer<"sendDraft"> {
  const draft = draftOf(asked);
  const thread = threadOf(asked.id);
  const body = typeof asked.body.body === "string" ? asked.body.body : draft.body;
  draft.status = "sent";
  const message = addMessage(thread, me, { kind: "text", body }, Date.now(), { via: "draft" });
  thread.row.unread = false;
  thread.row.assigneeOperatorId ??= me.id;
  answerSoon(thread);
  changed("message.created", asked.id);
  return message;
}

/** The visitor thanks for the first reply, once in each conversation. */
const answered = new Set<string>();
function answerSoon(thread: Thread) {
  const { row, person } = thread;
  if (answered.has(row.id)) return;
  const body = ANSWERS[answered.size % ANSWERS.length] ?? "";
  answered.add(row.id);
  const typedAt = (letters: number) => TYPING_AFTER_MS + letters * LETTER_MS;
  for (let letters = 1; letters <= body.length; letters++)
    setTimeout(() => {
      send("notice", {
        kind: "typing",
        conversationId: row.id,
        visitorId: person.visitor.id,
        draft: body.slice(0, letters),
      });
    }, typedAt(letters));
  setTimeout(() => {
    addMessage(thread, null, { kind: "text", body }, Date.now());
    row.unread = true;
    // A draft that the visitor has written after no longer fits, as on the server.
    for (const draft of draftsOf(row.id)) draft.status = "stale";
    changed("message.created", row.id, true);
  }, typedAt(body.length) + SEND_AFTER_MS);
}

function reply({ id, body }: Asked): Answer<"reply"> {
  const thread = threadOf(id);
  const isNote = body.note === true;
  const quoted = thread.messages.find((one) => one.id === body.replyToMessageId);
  const message = addMessage(
    thread,
    me,
    {
      kind: isNote ? "note" : "text",
      body: String(body.body),
      clientId: String(body.clientId),
      mentions: Array.isArray(body.mentions) ? body.mentions.map(String) : [],
      replyTo: quoted
        ? {
            id: quoted.id,
            authorName: quoted.authorName,
            fromVisitor: quoted.fromVisitor,
            text: plainText(quoted.body ?? ""),
            hasImage: false,
            image: null,
          }
        : null,
    },
    Date.now(),
  );
  thread.row.unread = false;
  if (!isNote) {
    thread.row.assigneeOperatorId ??= me.id;
    thread.row.snooze = null;
    // A person who answers takes the chat from the bot.
    if (thread.row.handler?.kind === "bot") thread.row.handler = null;
    answerSoon(thread);
  }
  changed("message.created", id);
  return message;
}

function setStatus(thread: Thread, status: "open" | "closed") {
  if (thread.row.status === status) return;
  thread.row.status = status;
  thread.row.snooze = null;
  if (status === "closed") {
    thread.row.unread = false;
    delete thread.row.waitingSince;
  }
  addMessage(
    thread,
    me,
    { kind: status === "closed" ? "closed" : "reopened", body: null },
    Date.now(),
  );
  changed(status === "closed" ? "conversation.closed" : "conversation.reopened", thread.row.id);
}

function change({ id, body }: Asked): Answer<"setStatus"> {
  const thread = threadOf(id);
  if (body.status === "open" || body.status === "closed") setStatus(thread, body.status);
  if ("snooze" in body) {
    thread.row.snooze = body.snooze as Thread["row"]["snooze"];
    changed("conversation.snoozed", id);
  }
  return { ok: true };
}

function assign(thread: Thread, operatorId: unknown) {
  thread.row.assigneeOperatorId = typeof operatorId === "string" ? operatorId : null;
  changed("conversation.assigned", thread.row.id);
}

function setLabel(thread: Thread, labelId: string, added: boolean) {
  const others = thread.row.labelIds.filter((one) => one !== labelId);
  thread.row.labelIds = added ? [...others, labelId] : others;
  changed("conversation.labeled", thread.row.id);
}

function markRead(thread: Thread) {
  thread.row.unread = false;
}

function remove(thread: Thread) {
  threads.splice(threads.indexOf(thread), 1);
  changed("conversation.deleted", thread.row.id);
}

function bulk({ body }: Asked): Answer<"bulk"> {
  const asked = body as unknown as Parameters<WorkspaceApi["bulk"]>[1] & {
    conversationIds: string[];
  };
  return {
    results: asked.conversationIds.map((conversationId) => {
      const thread = threadOf(conversationId);
      if (asked.action === "close") setStatus(thread, "closed");
      if (asked.action === "mark_read") markRead(thread);
      if (asked.action === "delete") remove(thread);
      if (asked.action === "assign") assign(thread, asked.operatorId);
      if (asked.action === "handoff") {
        if (asked.note !== "")
          addMessage(thread, me, { kind: "note", body: asked.note }, Date.now());
        assign(thread, asked.operatorId);
      }
      if (asked.action === "label") setLabel(thread, asked.labelId, true);
      return { conversationId, result: "ok" as const };
    }),
  };
}

function found({ query }: Asked): Answer<"search"> {
  const words = (query.get("q") ?? "").toLowerCase();
  const has = (text: string | null) => text?.toLowerCase().includes(words) === true;
  const conversations = threads.flatMap(({ row, messages }) => {
    const matchCount = messages.filter((one) => has(one.body)).length;
    const isVisitor = has(row.visitor.name) || has(row.visitor.email);
    return matchCount > 0 || isVisitor ? [{ ...row, matchCount }] : [];
  });
  conversations.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { conversations, imported: [] };
}

function contacts({ query }: Asked): Answer<"contacts"> {
  const words = (query.get("q") ?? "").toLowerCase();
  const all = people
    .filter((one) => one.visitor.userId !== null)
    .map(contactOf)
    .filter((one) =>
      [one.name, one.email, one.company].some((text) => text?.toLowerCase().includes(words)),
    );
  const by = query.get("sort") === "firstSeen" ? "createdAt" : "lastSeenAt";
  all.sort((a, b) => String(b[by]).localeCompare(String(a[by])));
  return {
    contacts: all,
    next: null,
    total: all.length,
    chattedTotal: all.filter((one) => one.conversationCount > 0).length,
  };
}

const opened = Date.now();
function liveVisitors(): Answer<"liveVisitors"> {
  const { chatting, known, anonymous } = harbor.LIVE;
  const tab = (index: number, fields: Omit<LiveVisitor, "tab" | "startedAt">): LiveVisitor => ({
    tab: `demo-${index}`,
    startedAt: iso(opened - (index * 97 + 40) * 1000),
    ...fields,
  });
  const chats = chatting.flatMap(({ conversation, title }, index) => {
    const thread = threads[conversation];
    if (thread === undefined) return [];
    const { visitor } = thread.person;
    const waitingSince = thread.row.waitingSince ?? null;
    const row = tab(index, {
      page: visitor.lastPage ?? harbor.SITE,
      title,
      referrer: null,
      country: visitor.country,
      timeZone: visitor.timeZone,
      device: visitor.device,
      visitor: {
        id: visitor.id,
        email: visitor.email,
        userId: visitor.userId,
        name: visitor.name,
        conversationId: thread.row.id,
        waitingSince,
        assigneeOperatorId: thread.row.assigneeOperatorId,
      },
    });
    if (waitingSince === null) return row;
    // They opened the site before they wrote.
    const wroteAt = Date.parse(waitingSince) - (index + 2) * MINUTE_MS;
    return { ...row, startedAt: iso(Math.min(wroteAt, Date.parse(row.startedAt))) };
  });
  const contact = people.find((one) => one.visitor.userId === known.visitor.contact?.userId);
  const others = anonymous.map((one, index) =>
    tab(chatting.length + index + 1, { ...one, page: `${harbor.SITE}${one.page}`, visitor: null }),
  );
  const here = contact
    ? [
        tab(chatting.length, {
          page: contact.visitor.lastPage ?? harbor.SITE,
          title: known.title,
          referrer: null,
          country: contact.visitor.country,
          timeZone: contact.visitor.timeZone,
          device: contact.visitor.device,
          visitor: {
            id: contact.visitor.id,
            email: contact.visitor.email,
            userId: contact.visitor.userId,
            name: contact.visitor.name,
            conversationId: null,
            waitingSince: null,
          },
        }),
      ]
    : [];
  const visitors = [...chats, ...here, ...others];
  // An hour that rises and falls, and ends with the visitors on the list.
  const lastHour = Array.from({ length: 60 }, (_, minute) =>
    minute === 59
      ? visitors.length
      : Math.round(7 + 3 * Math.sin(minute / 9) + Math.sin(minute * 2)),
  );
  return { visitors, lastHour };
}

/** Visits a day for a small shop, fewer on some days. The story holds only its chats. */
const visitsOn = (day: number) => 118 + ((day * 37) % 64);
function visitorStats({ query }: Asked): Answer<"visitorStats"> {
  const days = Number(query.get("days"));
  const series = Array.from({ length: days }, (_, index) => visitsOn(days - index));
  const visits = series.reduce((sum, one) => sum + one, 0);
  const share = (part: number) => Math.round(visits * part);
  const chats = threads.filter((one) => one.createdAt > opened - days * DAY_MS).length;
  return {
    visits,
    pageViews: share(2.6),
    chats,
    previous: null,
    peak: { count: 23, at: iso(opened - 2 * DAY_MS) },
    series,
    pages: [
      { page: `${harbor.SITE}/`, title: "Harbor Coffee", count: share(0.9) },
      { page: `${harbor.SITE}/shop`, title: "Shop · Harbor Coffee", count: share(0.6) },
      { page: `${harbor.SITE}/gift-cards`, title: "Gift cards · Harbor Coffee", count: share(0.2) },
      { page: `${harbor.SITE}/wholesale`, title: "Wholesale · Harbor Coffee", count: share(0.1) },
    ],
    referrers: [
      { referrer: null, count: share(0.5) },
      { referrer: "https://www.google.com", count: share(0.3) },
      { referrer: "https://www.instagram.com", count: share(0.2) },
    ],
  };
}

function quantile(sorted: number[], part: number): number | null {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? null;
}
const startedIn = (from: number, to: number) =>
  threads.filter((one) => one.createdAt > from && one.createdAt <= to);
const repliesIn = (list: Thread[]) =>
  list
    .map(firstReplySeconds)
    .filter((one) => one !== null)
    .sort((a, b) => a - b);

/** The period before was a little quieter and slower. The story holds only its last 30 days. */
const BEFORE_SHARE = 0.86;
const SLOWER_BEFORE = 0.62;
const before = (count: number) => Math.round(count * BEFORE_SHARE);

function analytics({ query }: Asked): Analytics {
  const days = Number(query.get("days"));
  const now = Date.now();
  const started = startedIn(now - days * DAY_MS, now);
  const replies = repliesIn(started);
  const fast = (list: number[]) => list.filter((one) => one <= FAST_REPLY_SECONDS).length;
  const hours = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  const perDay = Array.from({ length: days }, (_, index) => {
    const at = new Date(now - (days - 1 - index) * DAY_MS);
    return { date: at.toLocaleDateString("en-CA"), conversations: 0 };
  });
  for (const one of started) {
    const at = new Date(one.createdAt);
    const row = hours[(at.getDay() + 6) % 7];
    if (row) row[at.getHours()] = (row[at.getHours()] ?? 0) + 1;
    const day = perDay.find(({ date }) => date === at.toLocaleDateString("en-CA"));
    if (day) day.conversations += 1;
  }
  const firstReply = (one: Thread) =>
    one.messages.find((message) => message.kind === "text" && !message.fromVisitor);
  const rated = (rating: "good" | "bad") =>
    started.filter((one) => one.messages.filter((line) => line.rating).at(-1)?.rating === rating)
      .length;
  return {
    asOf: iso(now),
    days,
    timeZone: query.get("tz") ?? "UTC",
    withVisitor: started.length,
    noReplyClosed: 0,
    automated: started.filter((one) => firstReply(one)?.authorApiKeyId != null).length,
    started: started.length,
    startedByTeam: started.filter(({ row }) => row.startedBy === "team").length,
    closed: started.filter(({ row }) => row.status === "closed").length,
    answered: replies.length,
    firstReply: {
      medianSeconds: quantile(replies, 0.5),
      p90Seconds: quantile(replies, 0.9),
      fast: fast(replies),
    },
    ratings: { good: rated("good"), bad: rated("bad") },
    previous: {
      withVisitor: before(started.length),
      started: before(started.length),
      firstReply: {
        medianSeconds: quantile(replies, SLOWER_BEFORE),
        fast: before(fast(replies)),
      },
    },
    perDay,
    repliers: [
      ...[...members.values()].map(({ id, name }) => ({
        kind: "operator" as const,
        operatorId: id,
        name,
        conversations: started.filter((one) => firstReply(one)?.authorOperatorId === id).length,
      })),
      {
        kind: "api_key" as const,
        apiKeyId: BOT.id,
        name: BOT.name,
        conversations: started.filter((one) => firstReply(one)?.authorApiKeyId === BOT.id).length,
      },
    ]
      .filter((one) => one.conversations > 0)
      .sort((a, b) => b.conversations - a.conversations),
    hours,
    labels: labels
      .map(({ id, name, color }) => ({
        labelId: id,
        name,
        color,
        conversations: started.filter(({ row }) => row.labelIds.includes(id)).length,
      }))
      .filter((one) => one.conversations > 0),
  };
}

/** The conversations behind a number of Analytics, or behind a campaign's replies. */
function report({ query }: Asked): Answer<"reportConversations"> {
  const days = Number(query.get("days"));
  const started = startedIn(opened - days * DAY_MS, Date.now());
  const answeredIn = (one: Thread) => firstReplySeconds(one) ?? Number.POSITIVE_INFINITY;
  const group = query.get("group");
  const rows =
    group === "campaign" || group === "outreach"
      ? threads.filter(({ row }) => row.startedBy === "team")
      : started.filter((one) => {
          if (group === "answered") return answeredIn(one) < Number.POSITIVE_INFINITY;
          if (group === "fast") return answeredIn(one) <= FAST_REPLY_SECONDS;
          if (group === "closed") return one.row.status === "closed";
          if (group === "noReply" || group === "noReplyOpen")
            return firstReplySeconds(one) === null;
          return group === "started";
        });
  return {
    rows: [...rows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ row, createdAt }) => ({
        id: row.id,
        visitorId: row.visitor.id,
        name: row.visitor.name,
        status: row.status,
        createdAt: iso(createdAt),
      })),
    more: false,
  };
}

/** The people from the old chat tool, and what they wrote there. */
const historyOf = (list: typeof settings.importedPeople): Answer<"contactHistory"> => ({
  contacts: list.map((one) => one.contact),
  conversations: list.flatMap((one) => one.conversations.map(({ conversation }) => conversation)),
});
function importedConversation({ id }: Asked): Answer<"importedConversation"> {
  const chat = settings.importedPeople
    .flatMap((one) => one.conversations)
    .find((one) => one.conversation.id === id);
  if (chat === undefined) throw notFound();
  return { ...chat, next: null };
}
function importedContacts({ query }: Asked): Answer<"importedContacts"> {
  const words = (query.get("q") ?? "").toLowerCase();
  const list = settings.importedPeople
    .map((one) => one.contact)
    .filter((one) => !people.some(({ visitor }) => visitor.userId === one.appUserId))
    .filter((one) => `${one.name} ${one.email}`.toLowerCase().includes(words));
  return { contacts: list, next: null, total: list.length };
}

/** The attributes the contacts have, and the events that campaigns read. */
function contactFields(): Answer<"contactFields"> {
  const known = people.filter((one) => one.visitor.userId !== null);
  const names = new Set(known.flatMap((one) => Object.keys(one.visitor.attributes ?? {})));
  return {
    attributes: [...names].sort().map((name) => ({
      name,
      contacts: known.filter((one) => one.visitor.attributes?.[name] !== undefined).length,
      lastSeenAt: iso(opened),
    })),
    events: [
      { name: "holiday_blend.added", contacts: 9 },
      { name: "order.delivered", contacts: 21 },
      { name: "order.placed", contacts: 23 },
      { name: "subscription.paused", contacts: 4 },
    ].map((one, index) => ({ ...one, lastAt: iso(opened - (index + 1) * 47 * MINUTE_MS) })),
  };
}

function one<Row extends { id: string }>(rows: Row[], id: string): Row {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw notFound();
  return row;
}

const usage = (): Answer<"labelUsage"> => ({
  labels: labels.map((label) => {
    const labeled = threads.filter(({ row }) => row.labelIds.includes(label.id));
    return {
      ...label,
      openCount: labeled.filter(({ row }) => row.status === "open").length,
      totalCount: labeled.length,
    };
  }),
});

const account = (): Me => ({
  id: me.id,
  name: me.name,
  email: me.email,
  pictureUrl: me.pictureUrl,
  away: me.away,
  workspaces: [
    {
      workspaceId: WORKSPACE_ID,
      role: "owner",
      name: harbor.WORKSPACE_NAME,
      logoUrl: settings.LOGO_URL,
      botsPaused: false,
      botsPausedBy: null,
      botsPausedAt: null,
      active: true,
      readOnly: false,
      waiting: false,
      suspended: false,
      soleOwner: true,
      heir: null,
    },
  ],
  billing: false,
  deleteConfirmation: "typed",
  contact: null,
  twoFactor: "on",
  recoveryCodesLeft: 10,
  removalCompletesAt: null,
  asksTwoFactorAgain: false,
});

/** The answer of a route that only changes something. */
const done = (run: (asked: Asked) => void) => (asked: Asked) => {
  run(asked);
  return { ok: true };
};
const W = `/v1/operator/workspaces/${WORKSPACE_ID}`;
const ID = "([0-9a-f-]{36})";
/** An address under the workspace, whole, with each ":id" as a group. */
const at = (path: string) => new RegExp(`^${W}${path.replaceAll(":id", ID)}$`);

const ROUTES: Route[] = [
  [
    "GET",
    /^\/v1\/meta$/,
    (): Meta => ({
      version: operatorPackage.version,
      billing: false,
      signup: null,
      analytics: null,
      email: true,
    }),
  ],
  ["GET", /^\/v1\/operator\/me$/, account],
  [
    "GET",
    /^\/v1\/operator\/waiting$/,
    () => ({ workspaces: [{ workspaceId: WORKSPACE_ID, waiting: threads.filter(waits).length }] }),
  ],
  ["GET", /^\/v1\/operator\/telegram$/, () => ({ chat: { name: me.name } })],
  ["GET", at("/conversations"), ({ query }) => listed(query)],
  ["GET", at("/conversations/search"), found],
  ["POST", at("/conversations/bulk"), bulk],
  ["PATCH", at("/conversations/:id"), change],
  ["DELETE", at("/conversations/:id"), done(({ id }) => remove(threadOf(id)))],
  ["GET", at("/conversations/:id/messages"), history],
  ["POST", at("/conversations/:id/messages"), reply],
  ["POST", at("/conversations/:id/link-preview"), () => ({ preview: null })],
  ["POST", at("/conversations/:id/read"), done(({ id }) => markRead(threadOf(id)))],
  [
    "GET",
    at("/conversations/:id/drafts"),
    ({ id }): Answer<"drafts"> => ({
      drafts: settings.drafts.filter(
        ({ conversationId, status }) =>
          conversationId === id && (status === "open" || status === "stale"),
      ),
    }),
  ],
  ["POST", at("/conversations/:id/drafts/:id/send"), sendDraft],
  [
    "POST",
    at("/conversations/:id/drafts/:id/discard"),
    done((asked) => {
      draftOf(asked).status = "discarded";
    }),
  ],
  [
    "PUT",
    at("/conversations/:id/assignee"),
    done(({ id, body }) => assign(threadOf(id), body.operatorId)),
  ],
  [
    "PUT",
    at("/conversations/:id/labels/:id"),
    done(({ id, other }) => setLabel(threadOf(id), other, true)),
  ],
  [
    "DELETE",
    at("/conversations/:id/labels/:id"),
    done(({ id, other }) => setLabel(threadOf(id), other, false)),
  ],
  ["GET", at("/labels"), (): Answer<"labels"> => ({ labels })],
  ["GET", at("/labels/usage"), usage],
  ["GET", at("/members"), (): Answer<"members"> => ({ members: [...members.values()] })],
  ["GET", at("/invites"), (): Answer<"invites"> => ({ invites: settings.invites })],
  ["GET", at("/saved-replies"), (): Answer<"savedReplies"> => ({ savedReplies })],
  [
    "POST",
    at("/saved-replies"),
    ({ body }): Answer<"addSavedReply"> => {
      const saved = {
        id: newId(),
        shortcut: String(body.shortcut),
        body: String(body.body),
        updatedAt: iso(Date.now()),
      };
      savedReplies.push(saved);
      return saved;
    },
  ],
  ["GET", at("/contacts"), contacts],
  ["GET", at("/contacts/:id"), ({ id }) => contactDetail(personOf(id))],
  [
    "PATCH",
    at("/contacts/:id"),
    ({ id, body }) => {
      const person = personOf(id);
      if (typeof body.note === "string" || body.note === null) person.note = body.note;
      return contactDetail(person);
    },
  ],
  [
    "GET",
    at("/contacts/:id/imported"),
    ({ id }) => {
      const { userId } = personOf(id).visitor;
      return historyOf(
        settings.importedPeople.filter(
          ({ contact }) => userId !== null && contact.appUserId === userId,
        ),
      );
    },
  ],
  ["GET", at("/imported-contacts"), importedContacts],
  [
    "GET",
    at("/imported-contacts/:id"),
    ({ id }) => historyOf(settings.importedPeople.filter(({ contact }) => contact.id === id)),
  ],
  ["GET", at("/imported-conversations/:id"), importedConversation],
  ["GET", at("/imports"), (): Answer<"imports"> => ({ imports: settings.imports })],
  ["GET", at("/imports/:id"), ({ id }): Answer<"importJob"> => one(settings.imports, id)],
  ["GET", at("/contact-fields"), contactFields],
  [
    "GET",
    at("/outbound-messages"),
    ({ query }): Answer<"outboundMessages"> => ({
      outboundMessages: outboundTo(query.get("visitorId") ?? ""),
    }),
  ],
  ["GET", at("/visitors/live"), liveVisitors],
  [
    "GET",
    at("/visitors/live/count"),
    (): Answer<"liveCount"> => ({ count: liveVisitors().visitors?.length ?? 0 }),
  ],
  ["GET", at("/visitors/stats"), visitorStats],
  ["GET", at("/analytics"), analytics],
  ["GET", at("/analytics/conversations"), report],
  ["GET", at("/campaigns"), (): Answer<"campaigns"> => ({ campaigns, sentLastWeek })],
  ["GET", at("/campaigns/:id"), ({ id }): Answer<"campaign"> => ({ campaign: one(campaigns, id) })],
  [
    "GET",
    at("/campaigns/:id/results"),
    ({ id }): Answer<"campaignResults"> => {
      const results = campaignResults(id);
      if (results === undefined) throw notFound();
      return results;
    },
  ],
  [
    "POST",
    at("/campaigns/estimate"),
    (): Answer<"estimateCampaign"> => ({
      matching: { count: 412, more: false },
      lastWeek: { count: 38, more: false },
    }),
  ],
  [
    "GET",
    at("/campaign-settings"),
    (): Answer<"campaignSettings"> => ({
      paused: false,
      gapHours: 24,
      pausedBy: null,
      pausedAt: null,
    }),
  ],
  ["PUT", at("/presence"), (): Answer<"beat"> => ({ viewers: {} })],
  ["POST", at("/presence/leave"), done(() => {})],
  [
    "GET",
    at("/get-started"),
    (): Answer<"getStarted"> => ({
      install: true,
      logo: true,
      widget: true,
      team: true,
      notifications: true,
      chat: true,
      dismissed: true,
    }),
  ],
  [
    "GET",
    at("/settings"),
    (): Answer<"settings"> => ({
      publicKey: "wk_demo",
      allowedOrigins: [harbor.SITE],
      signingSecret: "demo",
      usage: null,
      deletion: {
        conversations: threads.length,
        uploads: 0,
        members: members.size,
        onlyWorkspace: true,
      },
    }),
  ],
  ["GET", at("/widget"), (): Answer<"widget"> => settings.appearance],
  ["GET", at("/business-hours"), (): Answer<"businessHours"> => settings.businessHours],
  [
    "GET",
    at("/install/check"),
    (): Answer<"installCheck"> => ({
      widgetSeenAt: iso(opened),
      sites: [{ origin: harbor.SITE, lastSeenAt: iso(opened) }],
    }),
  ],
  [
    "GET",
    at("/alerts"),
    (): Answer<"alerts"> => ({
      replyEmailDelayMinutes: 5,
      email: true,
      scope: "all",
      pauseAway: true,
      pushKey: null,
      telegramAvailable: true,
      emailAvailable: true,
    }),
  ],
  ["GET", at("/articles"), (): Answer<"articles"> => ({ articles: settings.articles })],
  ["GET", at("/articles/:id"), ({ id }): Answer<"article"> => one(settings.articles, id)],
  ["GET", at("/automations"), (): Answer<"automations"> => settings.automations],
  [
    "GET",
    at("/email-inbox"),
    (): Answer<"emailInbox"> => ({ isAvailable: true, address: settings.inboxAddress }),
  ],
  ["GET", at("/api-keys"), (): Answer<"apiKeys"> => ({ apiKeys: settings.apiKeys })],
  ["GET", at("/webhooks"), (): Answer<"webhooks"> => ({ webhooks: settings.webhooks })],
  [
    "GET",
    at("/webhooks/:id/deliveries"),
    (): Answer<"webhookDeliveries"> => ({ deliveries: settings.deliveries }),
  ],
  ["GET", at("/audit"), (): Answer<"audit"> => ({ entries: settings.history, next: null })],
  [
    "GET",
    at("/blocked-visitors"),
    (): Answer<"blockedVisitors"> => ({ hasMore: false, visitors: settings.blockedVisitors }),
  ],
];

/**
 * A picture or file of the demo, to save it. The page may connect to nothing, so build.ts puts the
 * bytes in a script too.
 */
async function savedFile(path: string): Promise<Response> {
  const { type, base64 } = (await import(`${path}.js`)) as { type: string; base64: string };
  const bytes = Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
  return new Response(bytes, { headers: { "content-type": type } });
}

function answer(method: string, url: URL, body: unknown): Response {
  for (const [one, path, run] of ROUTES) {
    const match = one === method ? path.exec(url.pathname) : null;
    if (match === null) continue;
    try {
      const [, id = "", other = ""] = match;
      const json = typeof body === "string" ? JSON.parse(body) : {};
      return Response.json(run({ id, other, query: url.searchParams, body: json }));
    } catch (error) {
      if (error instanceof Refused) return new Response(null, { status: error.status });
      throw error;
    }
  }
  // Anything else, such as saving a setting. ui.tsx has the text for this code.
  return Response.json({ error: { code: "off_in_demo" } }, { status: 403 });
}

/** The files that the widget's preview reads its languages from. The page may not load them. */
const LANGUAGE_FILES = new Map(
  Object.entries({ de, es, fr, pt }).map(([locale, texts]) => [`/widget/${locale}.json`, texts]),
);

const network = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.origin);
  if (url.pathname.startsWith(FILES)) return savedFile(url.pathname);
  const texts = LANGUAGE_FILES.get(url.pathname);
  if (texts !== undefined) return Response.json(texts);
  if (!url.pathname.startsWith("/v1/")) return network(input, init);
  if (url.pathname === `${W}/stream`) return openStream(init?.signal);
  return answer(init?.method ?? "GET", url, init?.body);
};
