import { z } from "@hono/zod-openapi";
import { htmlText } from "../inbound-email.ts";
import { shortcutOf } from "./csv.ts";
import { readAs } from "./read.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
} from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api.helpscout.net";
const REPLIES_PER_PAGE = 10;
const LIST_PAGES_MAX = 20;

const HelpScoutCredential = z.object({
  appId: z.string().trim().min(1).max(200),
  appSecret: z.string().trim().min(1).max(200),
});
type HelpScoutCredential = z.infer<typeof HelpScoutCredential>;

const Token = z.object({ access_token: z.string().min(1) });
const Next = z.object({ next: z.object({ href: z.string() }).nullish() }).nullish();
const Page = z.object({ totalElements: z.number() }).nullish();

/** A HAL list: its items under `_embedded[key]`, and the next page's link. */
const halList = <T extends z.ZodType>(key: string, item: T) =>
  z
    .object({
      _embedded: z.record(z.string(), z.array(item)).nullish(),
      _links: Next,
      page: Page,
    })
    .transform((list) => ({
      items: (list._embedded?.[key] ?? []) as z.infer<T>[],
      next: list._links?.next?.href ?? null,
      total: list.page?.totalElements ?? null,
    }));

const Person = z.object({
  id: z.number(),
  type: z.string().nullish(),
  first: z.string().nullish(),
  last: z.string().nullish(),
  email: z.string().nullish(),
});
const Customers = halList(
  "customers",
  z.object({
    id: z.number(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    createdAt: z.string().nullish(),
    _embedded: z.object({ emails: z.array(z.object({ value: z.string() })).nullish() }).nullish(),
  }),
);
const Conversations = halList(
  "conversations",
  z.object({
    id: z.number(),
    subject: z.string().nullish(),
    status: z.string().nullish(),
    createdAt: z.string(),
    closedAt: z.string().nullish(),
    primaryCustomer: Person.nullish(),
    tags: z.array(z.object({ tag: z.string() })).nullish(),
  }),
);
type Conversation = z.infer<typeof Conversations>["items"][number];
const Thread = z.object({
  id: z.number(),
  type: z.string(),
  state: z.string().nullish(),
  body: z.string().nullish(),
  createdAt: z.string(),
  createdBy: Person.nullish(),
  _embedded: z
    .object({
      attachments: z
        .array(
          z.object({
            id: z.number(),
            filename: z.string().nullish(),
            _links: z.object({ download: z.object({ href: z.string() }).nullish() }).nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});
type Thread = z.infer<typeof Thread>;
const Threads = halList("threads", Thread);
const Users = halList(
  "users",
  z.object({
    id: z.number(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    email: z.string().nullish(),
  }),
);
const Tags = halList("tags", z.object({ name: z.string() }));
const Mailboxes = halList("mailboxes", z.object({ id: z.number() }));
const SavedReplies = z.array(z.object({ id: z.number() }));
const SavedReply = z.object({
  name: z.string(),
  text: z.string().nullish(),
  chatText: z.string().nullish(),
});

const read = <T extends z.ZodType>(http: ImportHttp, pathOrUrl: string, schema: T) =>
  readAs(
    http,
    pathOrUrl.startsWith("https://") ? pathOrUrl : `${API}${pathOrUrl}`,
    schema,
    "Help Scout",
  );

const nameOf = (first: string | null | undefined, last: string | null | undefined) =>
  [first, last].filter(Boolean).join(" ") || null;

/** Lines of a log, such as "Assigned to Ada", have no words of a person. */
const SKIPPED_THREADS = new Set(["lineitem"]);
/** The thread types the customer saw. Any other, such as `note` or `phone`, stays a note. */
const PUBLIC_THREADS = new Set(["customer", "message", "reply", "chat"]);

function messageItem(conversationId: string, thread: Thread): Imported | null {
  const files = thread._embedded?.attachments ?? [];
  if (SKIPPED_THREADS.has(thread.type) || thread.state === "draft") return null;
  if (!thread.body && files.length === 0) return null;
  const by = thread.createdBy;
  const side = by?.type === "customer" ? "visitor" : by?.type === "user" ? "teammate" : "bot";
  const createdAt = new Date(thread.createdAt);
  return {
    kind: "message",
    sourceId: String(thread.id),
    conversationSourceId: conversationId,
    position: createdAt.getTime(),
    side,
    authorName: nameOf(by?.first, by?.last),
    teammateSourceId: side === "teammate" && by ? String(by.id) : null,
    body: { html: thread.body ?? "" },
    note: !PUBLIC_THREADS.has(thread.type),
    createdAt,
    files: files.flatMap((file) => {
      const url = file._links?.download?.href;
      return url ? [{ sourceId: String(file.id), name: file.filename ?? "file", url }] : [];
    }),
  };
}

function conversationItems(conversation: Conversation, bring: ReadonlySet<ImportKind>): Imported[] {
  const customer = conversation.primaryCustomer;
  const labels = conversation.tags?.map((tag) => tag.tag) ?? [];
  return [
    ...(customer
      ? [
          {
            kind: "contact",
            sourceId: String(customer.id),
            email: customer.email ?? null,
            name: nameOf(customer.first, customer.last),
            appUserId: null,
            attributes: {},
            createdAt: null,
          } satisfies Imported,
        ]
      : []),
    {
      kind: "conversation",
      sourceId: String(conversation.id),
      contactSourceId: customer ? String(customer.id) : null,
      participantSourceIds: [],
      visitorVisible: false,
      subject: conversation.subject ?? null,
      labels,
      startedAt: new Date(conversation.createdAt),
      endedAt: conversation.closedAt ? new Date(conversation.closedAt) : null,
    },
    ...(bring.has("labels") ? labels.map((name): Imported => ({ kind: "label", name })) : []),
  ];
}

const FIRST = {
  labels: { stage: "labels", url: "/v2/tags" },
  savedReplies: { stage: "savedReplies", mailboxes: [], mailbox: 0, replies: [], reply: 0 },
  contacts: { stage: "contacts", url: "/v3/customers" },
  conversations: {
    stage: "conversations",
    url: "/v2/conversations?status=all",
    ids: [],
    index: 0,
    threads: null,
    skip: 0,
  },
} as const;
const ORDER = ["labels", "savedReplies", "contacts", "conversations"] as const;

const LabelsAt = z.object({ stage: z.literal("labels"), url: z.string() });
const ContactsAt = z.object({ stage: z.literal("contacts"), url: z.string() });
const RepliesAt = z.object({
  stage: z.literal("savedReplies"),
  mailboxes: z.array(z.string()),
  mailbox: z.number().int().min(0),
  replies: z.array(z.string()),
  reply: z.number().int().min(0),
});
type RepliesAt = z.infer<typeof RepliesAt>;
const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  /** The next list page, or null after the last. */
  url: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  /** The conversation's next threads page, or null for its first. */
  threads: z.string().nullable(),
  /** Threads of that page already written, for a page longer than PAGE_MESSAGES_MAX. */
  skip: z.number().int().min(0),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;
const At = z.discriminatedUnion("stage", [LabelsAt, ContactsAt, RepliesAt, ConversationsAt]);
type At = z.infer<typeof At>;

function stageAfter(
  stage: (typeof ORDER)[number] | null,
  bring: ReadonlySet<ImportKind>,
): At | null {
  const later = ORDER.slice(stage === null ? 0 : ORDER.indexOf(stage) + 1);
  const found = later.find((one) => bring.has(one));
  return found === undefined ? null : (structuredClone(FIRST[found]) as At);
}

async function repliesPage(http: ImportHttp, at: RepliesAt, bring: ReadonlySet<ImportKind>) {
  if (at.mailboxes.length === 0) {
    const mailboxes = await read(http, "/v2/mailboxes", Mailboxes);
    const ids = mailboxes.items.map((one) => String(one.id));
    return {
      items: [],
      next: ids.length === 0 ? stageAfter("savedReplies", bring) : { ...at, mailboxes: ids },
    };
  }
  const mailbox = at.mailboxes[at.mailbox] ?? "";
  if (at.replies.length === 0) {
    const list = await read(
      http,
      `/v2/mailboxes/${mailbox}/saved-replies?includeChatReplies=true`,
      SavedReplies,
    );
    const replies = list.map((one) => String(one.id));
    if (replies.length > 0) return { items: [], next: { ...at, replies, reply: 0 } };
  }
  const batch = at.replies.slice(at.reply, at.reply + REPLIES_PER_PAGE);
  const items: Imported[] = [];
  for (const id of batch) {
    const reply = await read(http, `/v2/mailboxes/${mailbox}/saved-replies/${id}`, SavedReply);
    items.push({
      kind: "savedReply",
      shortcut: shortcutOf(reply.name),
      text: reply.chatText || htmlText(reply.text ?? ""),
    });
  }
  if (at.reply + REPLIES_PER_PAGE < at.replies.length) {
    return { items, next: { ...at, reply: at.reply + REPLIES_PER_PAGE } };
  }
  if (at.mailbox + 1 < at.mailboxes.length) {
    return { items, next: { ...at, mailbox: at.mailbox + 1, replies: [], reply: 0 } };
  }
  return { items, next: stageAfter("savedReplies", bring) };
}

async function conversationsPage(
  http: ImportHttp,
  at: ConversationsAt,
  bring: ReadonlySet<ImportKind>,
) {
  if (at.ids.length === 0) {
    if (at.url === null) return { items: [], next: stageAfter("conversations", bring) };
    const list = await read(http, at.url, Conversations);
    const ids = list.items.map((one) => String(one.id));
    const items = list.items.flatMap((one) => conversationItems(one, bring));
    if (ids.length === 0) return { items, next: null };
    return { items, next: { ...at, ids, index: 0, url: list.next } };
  }
  const id = at.ids[at.index] ?? "";
  const threads = await read(http, at.threads ?? `/v2/conversations/${id}/threads`, Threads);
  const slice = threads.items.slice(at.skip, at.skip + PAGE_MESSAGES_MAX);
  const items = slice.flatMap((thread) => messageItem(id, thread) ?? []);
  if (at.skip + PAGE_MESSAGES_MAX < threads.items.length) {
    return { items, next: { ...at, skip: at.skip + PAGE_MESSAGES_MAX } };
  }
  if (threads.next !== null) return { items, next: { ...at, threads: threads.next, skip: 0 } };
  if (at.index + 1 < at.ids.length) {
    return { items, next: { ...at, index: at.index + 1, threads: null, skip: 0 } };
  }
  return { items, next: { ...at, ids: [], index: 0, threads: null, skip: 0 } };
}

async function allUsers(http: ImportHttp) {
  const users: z.infer<typeof Users>["items"] = [];
  let url: string | null = "/v2/users";
  for (let pages = 0; url !== null && pages < LIST_PAGES_MAX; pages += 1) {
    const page: z.infer<typeof Users> = await read(http, url, Users);
    users.push(...page.items);
    url = page.next;
  }
  return users;
}

/**
 * Help Scout's Inbox API, with an app's ID and secret traded for a token: customers,
 * conversations with every thread, notes and files, tags as labels, saved replies from each inbox,
 * and users for the teammate match. Help Scout keeps no user ID from the team's app.
 */
export const helpScoutSource: ImportSource<HelpScoutCredential> = {
  credential: HelpScoutCredential,
  // Help Scout's IDs are unique across all its accounts.
  account: () => "helpscout",
  async api(credential, http) {
    const token = Token.safeParse(
      await http.form(`${API}/v2/oauth2/token`, {
        grant_type: "client_credentials",
        client_id: credential.appId,
        client_secret: credential.appSecret,
      }),
    );
    if (!token.success) throw new SourceError("Help Scout did not give a token for this app.");
    return { origin: API, headers: { authorization: `Bearer ${token.data.access_token}` } };
  },
  async check(_credential, http) {
    const users = await allUsers(http);
    const conversations = await read(http, "/v2/conversations?status=all", Conversations);
    const tags = await read(http, "/v2/tags", Tags);
    return {
      counts: {
        conversations: conversations.total,
        labels: tags.total,
        contacts: null,
        savedReplies: null,
      },
      sampleAppUserIds: [],
      teammates: users.map((user) => ({
        sourceId: String(user.id),
        name: nameOf(user.firstName, user.lastName) ?? user.email ?? "",
        email: user.email ?? null,
      })),
    };
  },
  async page({ cursor, bring, http }) {
    const at = cursor === null ? stageAfter(null, bring) : At.parse(cursor);
    if (at === null) return { items: [], next: null };
    if (at.stage === "labels") {
      const tags = await read(http, at.url, Tags);
      return {
        items: tags.items.map((tag): Imported => ({ kind: "label", name: tag.name })),
        next: tags.next === null ? stageAfter("labels", bring) : { ...at, url: tags.next },
      };
    }
    if (at.stage === "contacts") {
      const customers = await read(http, at.url, Customers);
      return {
        items: customers.items.map(
          (customer): Imported => ({
            kind: "contact",
            sourceId: String(customer.id),
            email: customer._embedded?.emails?.[0]?.value ?? null,
            name: nameOf(customer.firstName, customer.lastName),
            appUserId: null,
            attributes: {},
            createdAt: customer.createdAt ? new Date(customer.createdAt) : null,
          }),
        ),
        next:
          customers.next === null ? stageAfter("contacts", bring) : { ...at, url: customers.next },
      };
    }
    if (at.stage === "savedReplies") return repliesPage(http, at, bring);
    return conversationsPage(http, at, bring);
  },
};
