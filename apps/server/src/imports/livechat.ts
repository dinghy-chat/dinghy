import { z } from "@hono/zod-openapi";
import { basicAuth } from "./read.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
} from "./source.ts";

const ORIGIN = "https://api.livechatinc.com";
const API = `${ORIGIN}/v3.6`;
const THREADS_PER_PAGE = 25;
const CANNED_RESPONSES_MAX = 10_000;

const LiveChatCredential = z.object({
  accountId: z
    .string()
    .trim()
    .regex(/^[0-9a-f-]{36}$/i),
  token: z.string().trim().min(1).max(500),
});
type LiveChatCredential = z.infer<typeof LiveChatCredential>;

/** A personal access token starts with its data region, such as `fra:`. */
const REGION = /^([a-z]{3}):/;

const User = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  created_at: z.string().nullish(),
});
type LiveChatUser = z.infer<typeof User>;
const Event = z.object({
  id: z.string(),
  type: z.string(),
  author_id: z.string().nullish(),
  created_at: z.string(),
  visibility: z.string().nullish(),
  text: z.string().nullish(),
  url: z.string().nullish(),
  name: z.string().nullish(),
  elements: z
    .array(z.object({ title: z.string().nullish(), subtitle: z.string().nullish() }))
    .nullish(),
});
type LiveChatEvent = z.infer<typeof Event>;
const Thread = z.object({
  id: z.string(),
  active: z.boolean().nullish(),
  created_at: z.string(),
  tags: z.array(z.string()).nullish(),
  events: z.array(Event).nullish(),
});
const Chat = z.object({ id: z.string(), users: z.array(User), thread: Thread });
type LiveChatChat = z.infer<typeof Chat>;
const Archives = z.object({
  chats: z.array(Chat),
  found_chats: z.number().nullish(),
  next_page_id: z.string().nullish(),
});
const Agent = z.object({ id: z.string(), name: z.string().nullish() });

async function action<T extends z.ZodType>(
  http: ImportHttp,
  path: string,
  body: Record<string, unknown>,
  schema: T,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await http.json(`${API}${path}`, body));
  if (!parsed.success)
    throw new SourceError("LiveChat's answer was not in the shape Dinghy reads.");
  return parsed.data;
}

const chatAction = <T extends z.ZodType>(
  http: ImportHttp,
  name: string,
  body: Record<string, unknown>,
  schema: T,
) => action(http, `/agent/action/${name}`, body, schema);
const configAction = <T extends z.ZodType>(
  http: ImportHttp,
  name: string,
  body: Record<string, unknown>,
  schema: T,
) => action(http, `/configuration/action/${name}`, body, schema);

function threadItems(chat: LiveChatChat): Imported[] {
  const customer = chat.users.find((user) => user.type === "customer");
  const events = chat.thread.events ?? [];
  const items: Imported[] = [];
  if (customer !== undefined) {
    items.push({
      kind: "contact",
      sourceId: customer.id,
      email: customer.email || null,
      name: customer.name || null,
      appUserId: null,
      attributes: {},
      createdAt: customer.created_at ? new Date(customer.created_at) : null,
    });
  }
  const last = events.at(-1)?.created_at;
  items.push({
    kind: "conversation",
    sourceId: chat.thread.id,
    contactSourceId: customer?.id ?? null,
    participantSourceIds: [],
    visitorVisible: false,
    subject: null,
    labels: chat.thread.tags ?? [],
    startedAt: new Date(chat.thread.created_at),
    endedAt: chat.thread.active === false && last ? new Date(last) : null,
  });
  return items;
}

function eventText(event: LiveChatEvent): string | null {
  if (event.type === "message") return event.text ?? "";
  if (event.type === "file") return "";
  if (event.type === "rich_message") {
    return (event.elements ?? [])
      .flatMap((element) => [element.title, element.subtitle].filter((part) => !!part))
      .join("\n");
  }
  return null;
}

function eventItem(
  threadId: string,
  event: LiveChatEvent,
  users: LiveChatUser[],
  bots: ReadonlySet<string>,
): Imported | null {
  const text = eventText(event);
  if (text === null) return null;
  const author = users.find((user) => user.id === event.author_id);
  const side =
    author?.type === "customer" ? "visitor" : bots.has(event.author_id ?? "") ? "bot" : "teammate";
  const sourceId = `${threadId}/${event.id}`;
  const createdAt = new Date(event.created_at);
  return {
    kind: "message",
    sourceId,
    conversationSourceId: threadId,
    position: createdAt.getTime(),
    side,
    authorName: author?.name ?? null,
    teammateSourceId: side === "teammate" ? (event.author_id ?? null) : null,
    body: { text },
    note: event.visibility !== "all",
    createdAt,
    files:
      event.type === "file" && event.url
        ? [{ sourceId: `${sourceId}/file`, name: event.name || "file", url: event.url }]
        : [],
  };
}

const ArchivesAt = z.object({
  stage: z.literal("archives"),
  /** The next list page, or null for the first. */
  page: z.string().nullable(),
  /** Whether the list has a page after `threads`. */
  more: z.boolean(),
  /** Each as "chat ID/thread ID". */
  threads: z.array(z.string()),
  index: z.number().int().min(0),
  skip: z.number().int().min(0),
  bots: z.array(z.string()),
});
type ArchivesAt = z.infer<typeof ArchivesAt>;

async function listPage(http: ImportHttp, at: ArchivesAt) {
  const body =
    at.page === null ? { limit: THREADS_PER_PAGE, sort_order: "asc" } : { page_id: at.page };
  const list = await chatAction(http, "list_archives", body, Archives);
  const threads = list.chats.map((chat) => `${chat.id}/${chat.thread.id}`);
  const page = list.next_page_id ?? null;
  return {
    items: list.chats.flatMap(threadItems),
    next:
      threads.length === 0
        ? null
        : { ...at, page, more: page !== null, threads, index: 0, skip: 0 },
  };
}

/** One thread's events from get_chat, PAGE_MESSAGES_MAX at a time. */
async function threadPage(http: ImportHttp, at: ArchivesAt) {
  const [chatId = "", threadId = ""] = (at.threads[at.index] ?? "").split("/");
  const chat = await chatAction(http, "get_chat", { chat_id: chatId, thread_id: threadId }, Chat);
  const events = (chat.thread.events ?? []).toSorted(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );
  const bots = new Set(at.bots);
  const items = events
    .slice(at.skip, at.skip + PAGE_MESSAGES_MAX)
    .flatMap((event) => eventItem(threadId, event, chat.users, bots) ?? []);
  const next =
    at.skip + PAGE_MESSAGES_MAX < events.length
      ? { ...at, skip: at.skip + PAGE_MESSAGES_MAX }
      : at.index + 1 < at.threads.length
        ? { ...at, index: at.index + 1, skip: 0 }
        : at.more
          ? { ...at, threads: [], index: 0, skip: 0 }
          : null;
  return { items, next };
}

async function settingsItems(http: ImportHttp, bring: ReadonlySet<string>) {
  const items: Imported[] = [];
  if (bring.has("labels")) {
    const tags = await configAction(http, "list_tags", {}, z.array(z.object({ name: z.string() })));
    items.push(...tags.map((tag): Imported => ({ kind: "label", name: tag.name })));
  }
  if (bring.has("savedReplies")) {
    const canned = await configAction(
      http,
      "list_canned_responses",
      { include_private: true, limit: CANNED_RESPONSES_MAX },
      z.object({
        canned_responses: z.array(z.object({ text: z.string(), tags: z.array(z.string()) })),
      }),
    );
    for (const reply of canned.canned_responses) {
      const shortcut = reply.tags[0];
      items.push(
        shortcut === undefined
          ? { kind: "skipped", name: reply.text.slice(0, 40), reason: "shortcut_invalid" }
          : { kind: "savedReply", shortcut, text: reply.text },
      );
    }
  }
  return items;
}

/**
 * The Text platform API behind LiveChat, with a personal access token: archived chat threads as
 * conversations, their customers as contacts, internal messages as notes, files, tags as labels,
 * canned responses as saved replies (its first tag is the shortcut), and agents for the teammate
 * match. Contacts come only with their chats: the Agent Chat API has no customer list.
 */
export const livechatSource: ImportSource<LiveChatCredential> = {
  credential: LiveChatCredential,
  account: (credential) => credential.accountId.toLowerCase(),
  api: (credential) => {
    const region = REGION.exec(credential.token)?.[1];
    return {
      origin: ORIGIN,
      headers: {
        authorization: basicAuth(credential.accountId, credential.token),
        ...(region === undefined ? {} : { "x-region": region }),
      },
    };
  },
  async check(_credential, http) {
    const agents = await configAction(http, "list_agents", {}, z.array(Agent));
    const archives = await chatAction(http, "list_archives", { limit: 1 }, Archives);
    return {
      counts: { contacts: null, conversations: archives.found_chats ?? null },
      sampleAppUserIds: [],
      teammates: agents.map((agent) => ({
        sourceId: agent.id,
        name: agent.name || agent.id,
        email: agent.id.includes("@") ? agent.id : null,
      })),
    };
  },
  async page({ cursor, bring, http }) {
    const wantsThreads = bring.has("conversations") || bring.has("contacts");
    if (cursor === null) {
      const items = await settingsItems(http, bring);
      if (!wantsThreads) return { items, next: null };
      const bots = await configAction(
        http,
        "list_bots",
        { all: true },
        z.array(z.object({ id: z.string() })),
      );
      const next: ArchivesAt = {
        stage: "archives",
        page: null,
        more: true,
        threads: [],
        index: 0,
        skip: 0,
        bots: bots.map((bot) => bot.id),
      };
      return { items, next };
    }
    const at = ArchivesAt.parse(cursor);
    if (at.threads.length === 0) {
      const page = await listPage(http, at);
      if (bring.has("conversations")) return page;
      // Contacts alone: the list holds them, so each thread's events are not read.
      const next = page.next?.more ? { ...page.next, threads: [] } : null;
      return { items: page.items.filter((item) => item.kind === "contact"), next };
    }
    return threadPage(http, at);
  },
};
