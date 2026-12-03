import { z } from "@hono/zod-openapi";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
} from "./source.ts";

const CUSTOMERS_PER_PAGE = 100;
const CONVERSATIONS_PER_PAGE = 50;

const PapercupsCredential = z.object({
  instanceUrl: z
    .string()
    .trim()
    .url()
    .refine((url) => new URL(url).protocol === "https:", "Use an https:// address.")
    .transform((url) => new URL(url).origin),
  apiKey: z.string().trim().min(1).max(200),
});
type PapercupsCredential = z.infer<typeof PapercupsCredential>;

const Customer = z.object({
  id: z.string(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  external_id: z.string().nullish(),
  created_at: z.string().nullish(),
});
const Customers = z.object({ data: z.array(Customer), total_entries: z.number().nullish() });

const User = z.object({
  id: z.number(),
  email: z.string(),
  full_name: z.string().nullish(),
  display_name: z.string().nullish(),
});
const Message = z.object({
  id: z.string(),
  body: z.string().nullish(),
  type: z.string().nullish(),
  private: z.boolean().nullish(),
  created_at: z.string(),
  customer_id: z.string().nullish(),
  user_id: z.number().nullish(),
  user: User.partial().nullish(),
  customer: z.object({ name: z.string().nullish() }).nullish(),
  attachments: z
    .array(z.object({ id: z.string(), file_url: z.string(), filename: z.string().nullish() }))
    .nullish(),
});
type PapercupsMessage = z.infer<typeof Message>;
const ConversationHeader = z.object({ id: z.string() });
const Conversation = z.object({
  id: z.string(),
  status: z.string().nullish(),
  subject: z.string().nullish(),
  created_at: z.string(),
  closed_at: z.string().nullish(),
  customer_id: z.string().nullish(),
  customer: Customer.nullish(),
  messages: z.array(Message).nullish(),
  tags: z.array(z.object({ name: z.string() })).nullish(),
});

const base = (credential: PapercupsCredential) => `${credential.instanceUrl}/api/v1`;

async function read<T extends z.ZodType>(
  http: ImportHttp,
  url: string,
  schema: T,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await http.json(url));
  if (!parsed.success)
    throw new SourceError("Papercups' answer was not in the shape Dinghy reads.");
  return parsed.data;
}

/** Papercups writes most times without a zone, in UTC. */
const utc = (value: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);

function contactItem(customer: z.infer<typeof Customer>): Imported {
  return {
    kind: "contact",
    sourceId: customer.id,
    email: customer.email || null,
    name: customer.name || null,
    appUserId: customer.external_id || null,
    attributes: customer.phone ? { phone: customer.phone } : {},
    createdAt: customer.created_at ? utc(customer.created_at) : null,
  };
}

const side = (message: PapercupsMessage) =>
  message.type === "bot"
    ? "bot"
    : message.user_id != null
      ? "teammate"
      : message.customer_id
        ? "visitor"
        : "bot";

/** The message types the customer saw. Papercups leaves the type out on older versions. */
const PUBLIC_TYPES = new Set(["reply", "bot"]);

function messageItem(conversationId: string, message: PapercupsMessage): Imported {
  const createdAt = utc(message.created_at);
  const messageSide = side(message);
  return {
    kind: "message",
    sourceId: message.id,
    conversationSourceId: conversationId,
    position: createdAt.getTime(),
    side: messageSide,
    authorName:
      messageSide === "teammate"
        ? (message.user?.display_name ?? message.user?.full_name ?? null)
        : (message.customer?.name ?? null),
    teammateSourceId: messageSide === "teammate" ? String(message.user_id) : null,
    body: { text: message.body ?? "" },
    note: !PUBLIC_TYPES.has(message.type ?? "reply") || message.private === true,
    createdAt,
    files: (message.attachments ?? []).map((file) => ({
      sourceId: file.id,
      name: file.filename || "file",
      url: file.file_url,
    })),
  };
}

const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  /** The list's cursor for the page after `ids`, or null on the last. */
  after: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  skip: z.number().int().min(0),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;

const firstConversations = (): ConversationsAt => ({
  stage: "conversations",
  after: null,
  ids: [],
  index: 0,
  skip: 0,
});

async function listPage(http: ImportHttp, credential: PapercupsCredential, after: string | null) {
  const query = after === null ? "" : `&after=${encodeURIComponent(after)}`;
  const list = await read(
    http,
    `${base(credential)}/conversations?limit=${CONVERSATIONS_PER_PAGE}${query}`,
    z.object({ data: z.array(ConversationHeader), next: z.string().nullish() }),
  );
  const ids = list.data.map((one) => one.id);
  const next = ids.length === 0 ? null : { ...firstConversations(), after: list.next ?? null, ids };
  return { items: [], next };
}

/**
 * One conversation as Papercups shows it, with its customer, tags and every message. A thread
 * longer than PAGE_MESSAGES_MAX is read again with `skip`.
 */
async function conversationPage(
  http: ImportHttp,
  credential: PapercupsCredential,
  at: ConversationsAt,
) {
  const id = at.ids[at.index] ?? "";
  const { data } = await read(
    http,
    `${base(credential)}/conversations/${encodeURIComponent(id)}`,
    z.object({ data: Conversation }),
  );
  const messages = (data.messages ?? []).toSorted(
    (a, b) => utc(a.created_at).getTime() - utc(b.created_at).getTime(),
  );
  const labels = (data.tags ?? []).map((tag) => tag.name);
  const items: Imported[] = [];
  if (at.skip === 0) {
    if (data.customer) items.push(contactItem(data.customer));
    items.push({
      kind: "conversation",
      sourceId: data.id,
      contactSourceId: data.customer_id ?? null,
      participantSourceIds: [],
      visitorVisible: false,
      subject: data.subject ?? null,
      labels,
      startedAt: utc(data.created_at),
      endedAt: data.closed_at ? utc(data.closed_at) : null,
    });
  }
  const slice = messages.slice(at.skip, at.skip + PAGE_MESSAGES_MAX);
  items.push(...slice.map((message) => messageItem(data.id, message)));
  const next =
    at.skip + PAGE_MESSAGES_MAX < messages.length
      ? { ...at, skip: at.skip + PAGE_MESSAGES_MAX }
      : at.index + 1 < at.ids.length
        ? { ...at, index: at.index + 1, skip: 0 }
        : at.after === null
          ? null
          : { ...firstConversations(), after: at.after };
  return { items, next };
}

async function customersPage(
  http: ImportHttp,
  credential: PapercupsCredential,
  page: number,
  more: boolean,
) {
  const list = await read(
    http,
    `${base(credential)}/customers?page=${page}&page_size=${CUSTOMERS_PER_PAGE}`,
    Customers,
  );
  const next =
    list.data.length > 0
      ? { stage: "customers", page: page + 1 }
      : more
        ? firstConversations()
        : null;
  return { items: list.data.map(contactItem), next };
}

/**
 * Papercups' API on a self-hosted instance, with a personal API key: customers with their
 * external ID, conversations with notes, bot messages and files, tags as labels, and users for the
 * teammate match. Papercups leaves archived conversations out of its API.
 */
export const papercupsSource: ImportSource<PapercupsCredential> = {
  credential: PapercupsCredential,
  account: (credential) => credential.instanceUrl,
  api: (credential) => ({
    origin: credential.instanceUrl,
    headers: { authorization: `Bearer ${credential.apiKey}` },
  }),
  async check(credential, http) {
    const users = await read(http, `${base(credential)}/users`, z.object({ data: z.array(User) }));
    const customers = await read(
      http,
      `${base(credential)}/customers?page=1&page_size=${CUSTOMERS_PER_PAGE}`,
      Customers,
    );
    return {
      counts: { contacts: customers.total_entries ?? null, conversations: null },
      sampleAppUserIds: customers.data.flatMap((one) => one.external_id || []).slice(0, 3),
      teammates: users.data.map((user) => ({
        sourceId: String(user.id),
        name: user.display_name || user.full_name || user.email,
        email: user.email,
      })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const wantsConversations = bring.has("conversations");
    if (cursor === null) {
      const tags = bring.has("labels")
        ? await read(
            http,
            `${base(credential)}/tags`,
            z.object({ data: z.array(z.object({ name: z.string() })) }),
          )
        : { data: [] };
      const next = bring.has("contacts")
        ? { stage: "customers", page: 1 }
        : wantsConversations
          ? firstConversations()
          : null;
      return { items: tags.data.map((tag): Imported => ({ kind: "label", name: tag.name })), next };
    }
    if (cursor.stage === "customers") {
      return customersPage(http, credential, Number(cursor.page), wantsConversations);
    }
    const at = ConversationsAt.parse(cursor);
    if (at.ids.length === 0) return listPage(http, credential, at.after);
    return conversationPage(http, credential, at);
  },
};
