import { z } from "@hono/zod-openapi";
import { DAY_MS } from "../time.ts";
import { checkCrispHelp, firstHelpPage, HelpAt, helpPage } from "./crisp-help.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
} from "./source.ts";

const API = "https://api.crisp.chat";
const PEOPLE_PER_PAGE = 50;
const CONVERSATIONS_PER_PAGE = 20;

const CrispCredential = z.object({
  websiteId: z
    .string()
    .trim()
    .regex(/^[0-9a-f-]{36}$/i),
  identifier: z.string().trim().min(1).max(200),
  key: z.string().trim().min(1).max(200),
});
type CrispCredential = z.infer<typeof CrispCredential>;

const Operator = z.object({
  details: z.object({
    user_id: z.string(),
    email: z.string().nullish(),
    first_name: z.string().nullish(),
    last_name: z.string().nullish(),
  }),
});

const Profile = z.object({
  people_id: z.string(),
  email: z.string().nullish(),
  person: z.object({ nickname: z.string().nullish() }).nullish(),
  company: z.object({ name: z.string().nullish() }).nullish(),
  created_at: z.number().nullish(),
});

const Conversation = z.object({
  session_id: z.string(),
  people_id: z.string().nullish(),
  state: z.string().nullish(),
  created_at: z.number(),
  updated_at: z.number().nullish(),
  meta: z
    .object({
      nickname: z.string().nullish(),
      email: z.string().nullish(),
      subject: z.string().nullish(),
      segments: z.array(z.string()).nullish(),
    })
    .nullish(),
});

const FileContent = z.object({
  url: z.string(),
  name: z.string().nullish(),
});
const Message = z.object({
  type: z.string(),
  from: z.enum(["user", "operator"]),
  origin: z.string().nullish(),
  content: z.unknown(),
  timestamp: z.number(),
  fingerprint: z.number(),
  user: z.object({ user_id: z.string().nullish(), nickname: z.string().nullish() }).nullish(),
});
type CrispMessage = z.infer<typeof Message>;

async function read<T extends z.ZodType>(
  http: ImportHttp,
  path: string,
  schema: T,
): Promise<z.infer<T>> {
  // Every Crisp answer wraps its data.
  const raw = await http.json(`${API}/v1${path}`);
  const parsed = schema.safeParse(
    typeof raw === "object" && raw !== null ? (raw as { data?: unknown }).data : undefined,
  );
  if (!parsed.success) throw new SourceError("Crisp's answer was not in the shape Dinghy reads.");
  return parsed.data;
}

const site = (credential: CrispCredential) => `/website/${credential.websiteId}`;
const time = (ms: number | null | undefined) => (ms == null ? null : new Date(ms));
const contactId = (peopleId: string | null | undefined, sessionId: string) =>
  peopleId ? `people:${peopleId}` : `session:${sessionId}`;

function profileItem(profile: z.infer<typeof Profile>): Imported {
  const company = profile.company?.name;
  return {
    kind: "contact",
    sourceId: contactId(profile.people_id, ""),
    email: profile.email ?? null,
    name: profile.person?.nickname ?? null,
    appUserId: null,
    attributes: company ? { company } : {},
    createdAt: time(profile.created_at),
  };
}

function conversationItems(
  conversation: z.infer<typeof Conversation>,
  withLabels: boolean,
): Imported[] {
  const { session_id: sessionId, meta } = conversation;
  const contact = contactId(conversation.people_id, sessionId);
  const labels = meta?.segments ?? [];
  return [
    {
      kind: "contact",
      sourceId: contact,
      email: meta?.email ?? null,
      name: meta?.nickname ?? null,
      appUserId: null,
      attributes: {},
      createdAt: null,
    },
    {
      kind: "conversation",
      sourceId: sessionId,
      contactSourceId: contact,
      participantSourceIds: [],
      subject: meta?.subject ?? null,
      labels,
      startedAt: new Date(conversation.created_at),
      endedAt: conversation.state === "resolved" ? time(conversation.updated_at) : null,
    },
    ...(withLabels ? labels.map((name): Imported => ({ kind: "label", name })) : []),
  ];
}

/** The words of a message that is not a file, or null for one Dinghy leaves out, such as an event. */
function messageText(message: CrispMessage): string | null {
  const { content } = message;
  if (typeof content === "string") return content;
  if (typeof content !== "object" || content === null) return null;
  const { text, value } = content as { text?: unknown; value?: unknown };
  const parts = [text, value].filter((part): part is string => typeof part === "string");
  return parts.length === 0 ? null : parts.join("\n");
}

const FILE_TYPES = new Set(["file", "animation", "audio"]);
/** The message types the visitor saw. Any other, such as `note`, stays a note. */
const PUBLIC_TYPES = new Set(["text", "file", "animation", "audio", "picker", "field", "carousel"]);

/**
 * Crisp's Free plan hides messages older than 30 days. Its API sends such a message with each letter
 * turned into an "x", which is not the visitor's text.
 */
const FREE_HISTORY_MS = 30 * DAY_MS;
const isHidden = (text: string, timestamp: number) =>
  timestamp < Date.now() - FREE_HISTORY_MS && /^x[x\s]*$/.test(text.trim());

/** What the summary lists once for the messages Crisp hid. */
const HIDDEN: Imported = {
  kind: "skipped",
  name: "Messages older than 30 days",
  reason: "hidden_by_tool",
};

function messageItem(sessionId: string, message: CrispMessage): Imported | null {
  const sourceId = `${sessionId}/${message.fingerprint}`;
  const file = FILE_TYPES.has(message.type) ? FileContent.safeParse(message.content) : null;
  const text = file === null ? messageText(message) : "";
  if (message.type === "event" || text === null || file?.success === false) return null;
  // A hidden message also clears the copy of it that an earlier import saved.
  if (isHidden(text, message.timestamp)) return { kind: "removedMessage", sourceId };
  const isBot = message.from === "operator" && (message.origin ?? "").startsWith("urn:");
  return {
    kind: "message",
    sourceId,
    conversationSourceId: sessionId,
    position: message.timestamp,
    side: message.from === "user" ? "visitor" : isBot ? "bot" : "teammate",
    authorName: message.user?.nickname ?? null,
    teammateSourceId:
      message.from === "operator" && !isBot ? (message.user?.user_id ?? null) : null,
    body: { text },
    note: !PUBLIC_TYPES.has(message.type),
    createdAt: new Date(message.timestamp),
    files:
      file?.success === true
        ? [
            {
              sourceId: `${sourceId}/file`,
              name: file.data.name ?? new URL(file.data.url).pathname.split("/").pop() ?? "file",
              url: file.data.url,
            },
          ]
        : [],
  };
}

const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  page: z.number().int().min(1),
  sessions: z.array(z.string()),
  index: z.number().int().min(0),
  before: z.number().nullable(),
  // Resume within this same response when a timestamp spans two worker pages.
  through: z.number().nullable().default(null),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;

/** A page of conversations: their contacts and headers, then each one's messages, newest first. */
async function conversationsPage(
  http: ImportHttp,
  credential: CrispCredential,
  at: ConversationsAt,
  withLabels: boolean,
) {
  if (at.sessions.length === 0) {
    const list = await read(
      http,
      `${site(credential)}/conversations/${at.page}?per_page=${CONVERSATIONS_PER_PAGE}`,
      z.array(Conversation),
    );
    const next = list.length === 0 ? null : { ...at, sessions: list.map((one) => one.session_id) };
    return { items: list.flatMap((one) => conversationItems(one, withLabels)), next };
  }
  const sessionId = at.sessions[at.index] ?? "";
  const query = at.before === null ? "" : `?timestamp_before=${at.before}`;
  const batch = await read(
    http,
    `${site(credential)}/conversation/${sessionId}/messages${query}`,
    z.array(Message),
  );
  const ordered = batch
    .filter((message) => at.before === null || message.timestamp < at.before)
    .sort((a, b) => b.timestamp - a.timestamp || b.fingerprint - a.fingerprint);
  const start =
    at.through === null
      ? 0
      : ordered.findIndex((message) => message.fingerprint === at.through) + 1;
  if (at.through !== null && (start === 0 || start === ordered.length)) {
    throw new SourceError(
      "Crisp's message list changed while reading messages with the same time. Try again.",
    );
  }
  const newest = ordered.slice(start, start + PAGE_MESSAGES_MAX);
  const oldest = newest.at(-1)?.timestamp;
  const items = newest.flatMap((message) => messageItem(sessionId, message) ?? []);
  if (items.some((item) => item.kind === "removedMessage")) items.push(HIDDEN);
  if (oldest !== undefined) {
    const tied = ordered[start + PAGE_MESSAGES_MAX]?.timestamp === oldest;
    return {
      items,
      next: {
        ...at,
        before: tied ? at.before : oldest,
        through: tied ? (newest.at(-1)?.fingerprint ?? null) : null,
      },
    };
  }
  if (at.index + 1 < at.sessions.length)
    return { items, next: { ...at, index: at.index + 1, before: null } };
  const full = at.sessions.length >= CONVERSATIONS_PER_PAGE;
  return {
    items,
    next: full ? { ...at, page: at.page + 1, sessions: [], index: 0, before: null } : null,
  };
}

const firstConversations = (): ConversationsAt => ({
  stage: "conversations",
  page: 1,
  sessions: [],
  index: 0,
  before: null,
  through: null,
});

type Read = <T extends z.ZodType>(path: string, schema: T) => Promise<z.infer<T>>;

/** The token has no access to this part of Crisp. */
const isRefused = (error: unknown) =>
  error instanceof SourceError && [401, 402, 403, 404].includes(error.status ?? 0);

async function checkPeople(readSite: Read) {
  const people = await readSite("/people/stats", z.object({ total: z.number() }));
  return { contacts: people.total };
}

async function checkInbox(readSite: Read) {
  const operators = await readSite("/operators/list", z.array(Operator));
  const first = await readSite(
    `/conversations/1?per_page=${CONVERSATIONS_PER_PAGE}`,
    z.array(Conversation),
  );
  const isWhole = first.length < CONVERSATIONS_PER_PAGE;
  return {
    conversations: isWhole ? first.length : null,
    labels: isWhole ? new Set(first.flatMap((one) => one.meta?.segments ?? [])).size : null,
    teammates: operators.map(({ details }) => ({
      sourceId: details.user_id,
      name:
        [details.first_name, details.last_name].filter(Boolean).join(" ") || (details.email ?? ""),
      email: details.email ?? null,
    })),
  };
}

/**
 * Crisp's REST API, with a website token: people, conversations and their messages, notes and
 * files, segments as labels, operators for the teammate match, and the help center. Saved replies come from Crisp's
 * shortcut export through the CSV source, since the API has no read for them.
 */
export const crispSource: ImportSource<CrispCredential> = {
  credential: CrispCredential,
  account: (credential) => credential.websiteId.toLowerCase(),
  api: (credential) => ({
    origin: API,
    headers: {
      authorization: `Basic ${Buffer.from(`${credential.identifier}:${credential.key}`).toString("base64")}`,
      "x-crisp-tier": "website",
    },
  }),
  async check(credential, http) {
    const readSite: Read = (path, schema) => read(http, `${site(credential)}${path}`, schema);
    const [help, people, inbox] = await Promise.allSettled([
      checkCrispHelp(readSite),
      checkPeople(readSite),
      checkInbox(readSite),
    ]);
    const found = help.status === "fulfilled" ? help.value : null;
    // A token may open only the help center, or only the chats. One that opens nothing is refused.
    if (inbox.status === "rejected" && people.status === "rejected" && found === null) {
      throw inbox.reason;
    }
    for (const one of [help, people, inbox]) {
      if (one.status === "rejected" && !isRefused(one.reason)) throw one.reason;
    }
    const { teammates = [], ...counts } = {
      ...(people.status === "fulfilled" && people.value),
      ...(inbox.status === "fulfilled" && inbox.value),
    };
    return {
      counts: { ...counts, ...(found !== null && { helpCenter: found.articles }) },
      sampleAppUserIds: [],
      teammates,
      ...(found !== null && { helpCenter: found.helpCenter }),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const readSite: Read = (path, schema) => read(http, `${site(credential)}${path}`, schema);
    // The help center comes first, because a team waits for it before it moves its domain.
    if (cursor === null && bring.has("helpCenter")) {
      const first = await firstHelpPage(readSite);
      return { ...first, next: first.next ?? { stage: "chats" } };
    }
    if (cursor?.stage === "help") {
      const page = await helpPage(readSite, http, HelpAt.parse(cursor));
      return { ...page, next: page.next ?? { stage: "chats" } };
    }
    const isFirst = cursor === null || cursor.stage === "chats";
    const wantsConversations = bring.has("conversations") || bring.has("labels");
    if (isFirst && bring.has("contacts")) {
      return peoplePage(http, credential, 1, wantsConversations);
    }
    if (cursor?.stage === "people") {
      return peoplePage(http, credential, Number(cursor.page), wantsConversations);
    }
    if (!wantsConversations) return { items: [], next: null };
    const at = isFirst ? firstConversations() : ConversationsAt.parse(cursor);
    if (!bring.has("conversations")) {
      return labelsOnly(
        await conversationsPage(http, credential, { ...at, sessions: [] }, true),
        at,
      );
    }
    return conversationsPage(http, credential, at, bring.has("labels"));
  },
};

/** With labels but no conversations, only the lists are read, for their segments. */
function labelsOnly(
  page: { items: Imported[]; next: ConversationsAt | null },
  at: ConversationsAt,
) {
  const full = (page.next?.sessions.length ?? 0) >= CONVERSATIONS_PER_PAGE;
  const next = full ? { ...at, page: at.page + 1, sessions: [] } : null;
  return { items: page.items.filter((item) => item.kind === "label"), next };
}

async function peoplePage(
  http: ImportHttp,
  credential: CrispCredential,
  page: number,
  more: boolean,
) {
  const profiles = await read(
    http,
    `${site(credential)}/people/profiles/${page}?per_page=${PEOPLE_PER_PAGE}`,
    z.array(Profile),
  );
  const next =
    profiles.length > 0 ? { stage: "people", page: page + 1 } : more ? firstConversations() : null;
  return { items: profiles.map(profileItem), next };
}
