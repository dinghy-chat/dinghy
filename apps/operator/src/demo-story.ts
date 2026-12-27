// The public demo's data: Harbor Coffee, the story that `chat demo` writes to a server, turned into
// what the API would answer. It lives in memory, so a reload starts it again.
import { DAY_MS, MINUTE_MS, type VisitorSeed } from "../../server/src/demo-data.ts";
import * as harbor from "../../server/src/demo-harbor.ts";
import type {
  Contact,
  ContactDetail,
  Conversation,
  Label,
  Member,
  Message,
  MessageVia,
  PageView,
  SavedReply,
  Visitor,
} from "./api.ts";
import {
  CHATS,
  type Chat,
  type ChatLine,
  DETAILS,
  FILES,
  journeyOf,
  pageTitle,
  QUIET_CONTACTS,
} from "./demo-chats.ts";

/** As in the seed. */
const SNOOZE_DAYS = 3;
const HOUR_MS = 60 * MINUTE_MS;
/** The most pages the server answers for a visitor. */
const PAGES_MAX = 20;

export const iso = (at: number) => new Date(at).toISOString();
const START = Date.now();
export const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
/** The visitor of the demo plays the roaster's owner. */
const OWNER = "nora";

/** An odd number, so 2 IDs never start the same. */
const ID_STEP = 2_654_435_761;
let ids = 1;
/** A UUID that no other row has. */
export function newId(): string {
  ids += 1;
  // The inbox names an anonymous visitor after the start of the ID, so the start differs for each.
  const start = ((ids * ID_STEP) % 2 ** 32).toString(16).padStart(8, "0");
  return `${start}-0000-4000-8000-${ids.toString(16).padStart(12, "0")}`;
}
let seq = 0;
const nextSeq = () => {
  seq += 1;
  return String(seq);
};
/** The newest message's position, for the stream's cursor. */
export const lastSeq = () => String(seq);

export const members = new Map<string, Member>(
  Object.entries(harbor.TEAM).map(([key, { name, email, role, away }]) => [
    key,
    {
      id: newId(),
      name,
      email,
      role,
      away,
      pictureUrl: `${FILES}${key}.webp`,
      twoFactor: away ? ("off" as const) : ("on" as const),
      canResetTwoFactor: false,
    },
  ]),
);
export function member(key: string): Member {
  const found = members.get(key);
  if (found === undefined) throw new Error(`No teammate ${key} in the demo`);
  return found;
}
export const me = member(OWNER);
/** The API key that answers by itself, and the app that writes drafts. */
export const BOT = { id: newId(), name: "Harbor assistant" };
export const DRAFTER = { id: newId(), name: "Claude" };

export const labels: Label[] = Object.entries(harbor.LABELS).map(([name, color]) => ({
  id: newId(),
  name,
  color,
}));
export const savedReplies: SavedReply[] = harbor.SAVED_REPLIES.map((reply) => ({
  id: newId(),
  ...reply,
  updatedAt: iso(START - 30 * DAY_MS),
}));

export interface Person {
  visitor: Visitor;
  createdAt: number;
  pages: PageView[];
  note: string | null;
  /** What the page sends about them, unsigned. */
  context: Conversation["pageContext"];
}
export interface Thread {
  row: Conversation;
  person: Person;
  createdAt: number;
  messages: Message[];
}
export const people: Person[] = [];
export const threads: Thread[] = [];

function addPerson(seed: VisitorSeed, seenAt: number): Person {
  const { contact } = seed;
  const known = contact && people.find((one) => one.visitor.userId === contact.userId);
  if (known) return known;
  const details = contact && DETAILS[contact.userId];
  const createdAt = details ? seenAt - details.since * DAY_MS : seenAt - HOUR_MS;
  const visits = [
    ...[...seed.pages].reverse().map((path, index) => [path, ((index + 1) * 3) / 60] as const),
    ...journeyOf(seed),
  ];
  const pages = visits
    .map(([path, hours]) => ({
      path: `${harbor.SITE}${path}`,
      title: pageTitle(path),
      viewedAt: iso(seenAt - hours * HOUR_MS),
    }))
    .filter((one) => Date.parse(one.viewedAt) >= createdAt)
    .slice(0, PAGES_MAX);
  const person: Person = {
    visitor: {
      id: newId(),
      email: contact?.email ?? null,
      userId: contact?.userId ?? null,
      name: contact?.name ?? null,
      attributes: contact
        ? {
            ...(contact.company && { company: contact.company }),
            ...(contact.plan && { plan: contact.plan }),
            ...(details && {
              orders: details.orders,
              spent: details.spent,
              favorite: details.favorite,
              since: iso(createdAt).slice(0, 10),
              shopPage: `${harbor.SITE}/admin/customers/${contact.userId}`,
            }),
          }
        : null,
      blocked: false,
      device: seed.device,
      lastPage: pages[0]?.path ?? null,
      lastSeenAt: iso(seenAt),
      country: seed.country,
      timeZone: seed.timeZone,
      locale: "en",
      pictureUrl: null,
      isTest: false,
    },
    createdAt,
    pages,
    note: details?.note ?? null,
    context: details?.context ?? null,
  };
  people.push(person);
  return person;
}

/** Writes a message at the end of a thread, and moves the thread as the server would. */
export function addMessage(
  thread: Thread,
  author: Member | null,
  fields: Pick<Message, "kind" | "body"> & Partial<Omit<Message, keyof MessageVia>>,
  at: number,
  via: MessageVia = { via: null },
): Message {
  const message: Message = {
    id: newId(),
    conversationId: thread.row.id,
    seq: nextSeq(),
    fromVisitor: author === null,
    authorOperatorId: author?.id ?? null,
    authorApiKeyId: null,
    authorName: author?.name ?? null,
    clientId: newId(),
    attachment: null,
    replyTo: null,
    editedAt: null,
    deleted: false,
    handoff: null,
    mentions: [],
    outboundId: null,
    sender: null,
    button: null,
    createdAt: iso(at),
    ...fields,
    ...via,
  };
  thread.messages.push(message);
  const { row } = thread;
  row.updatedAt = message.createdAt;
  const { kind, attachment } = message;
  if (kind !== "text" && kind !== "image" && kind !== "file") return message;
  row.lastMessage = {
    body: attachment?.type === "file" && !attachment.removed ? attachment.name : message.body,
    kind,
    fromVisitor: message.fromVisitor,
    createdAt: message.createdAt,
  };
  if (!message.fromVisitor) delete row.waitingSince;
  else row.waitingSince ??= message.createdAt;
  return message;
}

/** Writes one line of a chat, by the visitor, a teammate or the bot. */
function addLine(thread: Thread, line: ChatLine, at: number): void {
  const { by, kind, body, attachment = null, rating, mentions = [], handoffTo, button } = line;
  const isBot = by === "bot";
  const writer = by === "visitor" || isBot ? null : member(by);
  addMessage(
    thread,
    writer,
    {
      kind,
      body,
      attachment,
      rating: rating ?? null,
      mentions: mentions.map((one) => member(one).id),
      ...(isBot && { fromVisitor: false, authorApiKeyId: BOT.id, authorName: BOT.name }),
      ...(handoffTo && { handoff: { operatorId: member(handoffTo).id } }),
      ...(button && { button: { value: "yes", label: button } }),
      ...(line.isCampaign && { outboundId: newId() }),
    },
    at,
    isBot ? { via: "api" } : line.isByEmail ? { via: "email", fromAddress: null } : { via: null },
  );
}

function addThread(chat: Chat): void {
  const timed = chat.parts.flatMap((part) => {
    let at = part.at.getTime();
    return part.lines.map((line, index) => {
      if (index > 0) at += line.gap * MINUTE_MS;
      return { line, at };
    });
  });
  const written = timed.map((one) => one.line);
  const startedAt = timed[0]?.at ?? START;
  const visitorAt = timed.filter(({ line }) => line.by === "visitor").at(-1)?.at ?? startedAt;
  const person = addPerson(chat.visitor, visitorAt);
  // The first teammate who answers takes the conversation, as in the app.
  const answerer = written.find(
    (one) => one.kind !== "note" && one.by !== "visitor" && one.by !== "bot",
  );
  const assignee = chat.assignee ?? answerer?.by;
  const hasBot = written.some((one) => one.by === "bot");
  const bot = hasBot ? { apiKeyId: BOT.id, name: BOT.name } : null;
  const thread: Thread = {
    person,
    createdAt: startedAt,
    messages: [],
    row: {
      id: newId(),
      status: chat.status === "closed" ? "closed" : "open",
      updatedAt: iso(startedAt),
      assigneeOperatorId:
        assignee === undefined || assignee === "visitor" || assignee === "bot"
          ? null
          : member(assignee).id,
      startedPage: `${harbor.SITE}${chat.visitor.pages.at(-1) ?? "/"}`,
      startedBy: written[0]?.isCampaign ? "team" : "visitor",
      visitor: person.visitor,
      pageContext: person.context,
      lastMessage: null,
      welcome: false,
      handler: bot && assignee === undefined ? { kind: "bot", ...bot } : null,
      bot,
      unread: false,
      snooze: chat.status === "snoozed" ? { until: iso(START + SNOOZE_DAYS * DAY_MS) } : null,
      labelIds: labels.filter((one) => chat.labels.includes(one.name)).map((one) => one.id),
    },
  };
  for (const [index, { line, at }] of timed.entries()) {
    if (written[index - 1]?.kind === "closed") {
      addMessage(thread, null, { kind: "reopened", body: null }, at);
    }
    addLine(thread, line, at);
  }
  if (chat.status === "closed") delete thread.row.waitingSince;
  thread.row.unread = chat.status === "open" && thread.row.waitingSince !== undefined;
  threads.push(thread);
}

for (const chat of CHATS) addThread(chat);
for (const [index, seed] of QUIET_CONTACTS.entries()) {
  addPerson(seed, START - (index * 2 * 24 + 1) * HOUR_MS);
}

const threadsOf = (person: Person) => threads.filter((one) => one.person === person);

export function contactOf(person: Person): Contact {
  const { visitor } = person;
  const company = visitor.attributes?.company;
  return {
    id: visitor.id,
    email: visitor.email,
    userId: visitor.userId,
    name: visitor.name,
    signedIn: visitor.userId !== null,
    emailOnly: false,
    company: typeof company === "string" ? company : null,
    country: visitor.country,
    timeZone: visitor.timeZone,
    device: visitor.device,
    lastPage: visitor.lastPage,
    lastSeenAt: visitor.lastSeenAt,
    createdAt: iso(person.createdAt),
    conversationCount: threadsOf(person).length,
    blocked: visitor.blocked,
    pictureUrl: null,
  };
}

/** The chat that a wide screen opens with: a long story, 2 photos and a reply drafted by Claude. */
const FIRST_OPEN = "Elena Rossi";

/** The address the demo starts at: a chat open beside the list, or the list alone. */
export function firstAddress(fitsBoth: boolean): string {
  const first = threads.find(
    ({ row, person }) => row.status === "open" && person.visitor.name === FIRST_OPEN,
  );
  return fitsBoth && first !== undefined
    ? `/?workspace=${WORKSPACE_ID}&conversation=${first.row.id}`
    : "/";
}

/** Seconds from the visitor's first message to the first reply, or null with none. */
export function firstReplySeconds(thread: Thread): number | null {
  const first = thread.messages.findIndex((one) => one.fromVisitor);
  const reply = thread.messages.slice(first).find((one) => one.kind === "text" && !one.fromVisitor);
  const asked = thread.messages[first];
  if (reply === undefined || asked === undefined) return null;
  return Math.round((Date.parse(reply.createdAt) - Date.parse(asked.createdAt)) / 1000);
}

export function contactDetail(person: Person): ContactDetail {
  return {
    ...contactOf(person),
    online: threadsOf(person).some(({ row }) => row.waitingSince !== undefined),
    attributes: person.visitor.attributes,
    pageContext: person.context,
    note: person.note,
    conversations: threadsOf(person).map((thread) => ({
      id: thread.row.id,
      status: thread.row.status,
      createdAt: iso(thread.createdAt),
      updatedAt: thread.row.updatedAt,
      lastBody: thread.row.lastMessage?.body ?? null,
      lastKind: thread.row.lastMessage?.kind ?? null,
      messageCount: thread.messages.filter(({ kind }) => ["text", "image", "file"].includes(kind))
        .length,
      assigneeName:
        [...members.values()].find((one) => one.id === thread.row.assigneeOperatorId)?.name ?? null,
      closedBy: thread.messages.filter((one) => one.kind === "closed").at(-1)?.authorName ?? null,
      firstReplySeconds: firstReplySeconds(thread),
    })),
    sameEmail: [],
    pages: person.pages,
  };
}
