// The public demo's data: Harbor Coffee, the story that `chat demo` writes to a server, turned into
// what the API would answer. It lives in memory, so a reload starts it again.
import {
  type ConversationSeed,
  DAY_MS,
  MINUTE_MS,
  type VisitorSeed,
} from "../../server/src/demo-data.ts";
import * as harbor from "../../server/src/demo-harbor.ts";
import type {
  Contact,
  ContactDetail,
  Conversation,
  Label,
  Member,
  Message,
  PageView,
  SavedReply,
  Visitor,
} from "./api.ts";

/** As in the seed: a line with no gap of its own, a close after the last line, and a snooze. */
const LINE_GAP_MINUTES = 2;
const CLOSE_GAP_MINUTES = 15;
const SNOOZE_DAYS = 3;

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
      pictureUrl: null,
      twoFactor: "off" as const,
      canResetTwoFactor: false,
    },
  ]),
);
function member(key: string): Member {
  const found = members.get(key);
  if (found === undefined) throw new Error(`No teammate ${key} in the demo`);
  return found;
}
export const me = member(OWNER);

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
  const pages = seed.pages
    .map((path, index) => ({
      path: `${harbor.SITE}${path}`,
      title: null,
      viewedAt: iso(seenAt - (seed.pages.length - index) * 3 * MINUTE_MS),
    }))
    .reverse();
  const known = contact && people.find((one) => one.visitor.userId === contact.userId);
  if (known) return known;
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
    createdAt: contact ? seenAt - 90 * DAY_MS : seenAt - 10 * MINUTE_MS,
    pages,
    note: null,
  };
  people.push(person);
  return person;
}

/** Writes a message at the end of a thread, and moves the thread as the server would. */
export function addMessage(
  thread: Thread,
  author: Member | null,
  fields: Pick<Message, "kind" | "body"> & Partial<Message>,
  at: number,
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
    via: null,
  };
  thread.messages.push(message);
  const { row } = thread;
  row.updatedAt = message.createdAt;
  if (message.kind !== "text") return message;
  row.lastMessage = {
    body: message.body,
    kind: "text",
    fromVisitor: message.fromVisitor,
    createdAt: message.createdAt,
  };
  if (author !== null) delete row.waitingSince;
  else row.waitingSince ??= message.createdAt;
  return message;
}

function addThread(seed: ConversationSeed): void {
  let at = seed.startedAt.getTime();
  const lastLineAt = seed.lines.reduce(
    (sum, [, , gap], index) => sum + (index === 0 ? 0 : (gap ?? LINE_GAP_MINUTES)) * MINUTE_MS,
    at,
  );
  const person = addPerson(seed.visitor, lastLineAt);
  const thread: Thread = {
    person,
    createdAt: at,
    messages: [],
    row: {
      id: newId(),
      status: seed.status === "closed" ? "closed" : "open",
      updatedAt: iso(at),
      assigneeOperatorId: null,
      startedPage: `${harbor.SITE}${seed.visitor.pages.at(-1) ?? "/"}`,
      startedBy: "visitor",
      visitor: person.visitor,
      pageContext: null,
      lastMessage: null,
      welcome: false,
      handler: null,
      bot: null,
      unread: false,
      snooze: seed.status === "snoozed" ? { until: iso(START + SNOOZE_DAYS * DAY_MS) } : null,
      labelIds: labels.filter((one) => seed.labels?.includes(one.name)).map((one) => one.id),
    },
  };
  let closer = me;
  for (const [index, [author, body, gap]] of seed.lines.entries()) {
    if (index > 0) at += (gap ?? LINE_GAP_MINUTES) * MINUTE_MS;
    const isNote = author.startsWith("note:");
    const writer = author === "visitor" ? null : member(author.replace("note:", ""));
    if (writer !== null) closer = writer;
    // The first teammate who answers takes the conversation, as in the app.
    if (writer !== null && !isNote) thread.row.assigneeOperatorId ??= writer.id;
    addMessage(thread, writer, { kind: isNote ? "note" : "text", body }, at);
  }
  if (seed.status === "closed") {
    addMessage(thread, closer, { kind: "closed", body: null }, at + CLOSE_GAP_MINUTES * MINUTE_MS);
    delete thread.row.waitingSince;
  }
  thread.row.unread = seed.status === "open" && thread.row.waitingSince !== undefined;
  threads.push(thread);
}

for (const seed of [...harbor.CONVERSATIONS, ...harbor.ROUTINE_CONVERSATIONS]) addThread(seed);
for (const [index, seed] of harbor.QUIET_CONTACTS.entries()) {
  addPerson(seed, START - (index * 5 * 24 + 1) * 60 * MINUTE_MS);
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

/** Seconds from the visitor's first message to the first reply, or null with none. */
export function firstReplySeconds(thread: Thread): number | null {
  const reply = thread.messages.find((one) => one.kind === "text" && !one.fromVisitor);
  if (reply === undefined) return null;
  return Math.round((Date.parse(reply.createdAt) - thread.createdAt) / 1000);
}

export function contactDetail(person: Person): ContactDetail {
  return {
    ...contactOf(person),
    online: false,
    attributes: person.visitor.attributes,
    pageContext: null,
    note: person.note,
    conversations: threadsOf(person).map((thread) => ({
      id: thread.row.id,
      status: thread.row.status,
      createdAt: iso(thread.createdAt),
      updatedAt: thread.row.updatedAt,
      lastBody: thread.row.lastMessage?.body ?? null,
      lastKind: thread.row.lastMessage?.kind ?? null,
      messageCount: thread.messages.filter((one) => one.kind === "text").length,
      assigneeName:
        [...members.values()].find((one) => one.id === thread.row.assigneeOperatorId)?.name ?? null,
      closedBy: thread.messages.filter((one) => one.kind === "closed").at(-1)?.authorName ?? null,
      firstReplySeconds: firstReplySeconds(thread),
    })),
    sameEmail: [],
    pages: person.pages,
  };
}
