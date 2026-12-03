import { z } from "@hono/zod-openapi";
import { readAs } from "./read.ts";
import { type Imported, type ImportHttp, type ImportSource, SourceError } from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://driftapi.com";
const CONVERSATIONS_PER_PAGE = 50;
const SAMPLE_IDS = 3;
/** Check reads at most this many contacts to find sample user IDs. */
const SAMPLE_CONTACTS_MAX = 10;

const DriftCredential = z.object({ token: z.string().trim().min(1).max(500) });
type DriftCredential = z.infer<typeof DriftCredential>;

const Listed = z.object({
  data: z.array(z.object({ id: z.number() })),
  links: z.object({ next: z.string().nullish() }).nullish(),
});
const Conversation = z.object({
  data: z.object({
    id: z.number(),
    status: z.string().nullish(),
    contactId: z.number().nullish(),
    createdAt: z.number(),
    updatedAt: z.number().nullish(),
    conversationTags: z.array(z.object({ name: z.string() })).nullish(),
  }),
});
type Conversation = z.infer<typeof Conversation>["data"];
const Contact = z.object({
  data: z.object({
    id: z.number(),
    createdAt: z.number().nullish(),
    attributes: z
      .object({
        email: z.string().nullish(),
        name: z.string().nullish(),
        first_name: z.string().nullish(),
        // Drift's examples give it as a string and as a number.
        externalId: z.union([z.string(), z.number()]).nullish(),
      })
      .nullish(),
  }),
});
type Contact = z.infer<typeof Contact>["data"];
const Message = z.object({
  id: z.number(),
  body: z.string().nullish(),
  type: z.string(),
  createdAt: z.number(),
  author: z.object({ id: z.number(), type: z.string(), bot: z.boolean().nullish() }).nullish(),
  attachments: z.array(z.object({ fileName: z.string().nullish(), url: z.string() })).nullish(),
});
type Message = z.infer<typeof Message>;
const Messages = z.object({
  data: z.object({ messages: z.array(Message) }),
  pagination: z.object({ next: z.union([z.string(), z.number()]).nullish() }).nullish(),
});
const Users = z.object({
  data: z.array(
    z.object({
      id: z.number(),
      name: z.string().nullish(),
      email: z.string().nullish(),
      bot: z.boolean().nullish(),
    }),
  ),
});

const read = <T extends z.ZodType>(http: ImportHttp, path: string, schema: T) =>
  readAs(http, `${API}${path}`, schema, "Drift");

/** The list's next page token. Drift writes its link on api.drift.com, so only the token is kept. */
const pageToken = (next: string | null | undefined) =>
  next && URL.canParse(next) ? new URL(next).searchParams.get("page_token") : null;

const listPath = (token: string | null) =>
  `/conversations/list?limit=${CONVERSATIONS_PER_PAGE}${token ? `&page_token=${encodeURIComponent(token)}` : ""}`;

async function contactOf(http: ImportHttp, id: number | null | undefined): Promise<Contact | null> {
  if (id == null) return null;
  try {
    return (await read(http, `/contacts/${id}`, Contact)).data;
  } catch (error) {
    // Drift answers 404 for a contact deleted since the chat.
    if (error instanceof SourceError) return null;
    throw error;
  }
}

function contactItem(contact: Contact): Imported {
  const attributes = contact.attributes;
  return {
    kind: "contact",
    sourceId: String(contact.id),
    email: attributes?.email ?? null,
    name: attributes?.name ?? attributes?.first_name ?? null,
    appUserId: attributes?.externalId == null ? null : String(attributes.externalId),
    attributes: {},
    createdAt: contact.createdAt == null ? null : new Date(contact.createdAt),
  };
}

/** The one message type the contact saw. Any other, such as `private_note`, stays a note. */
const PUBLIC_TYPE = "chat";

function messageItem(conversationId: string, message: Message): Imported | null {
  const attachments = message.attachments ?? [];
  if (!message.body && attachments.length === 0) return null;
  const author = message.author;
  const side =
    author?.type === "contact"
      ? "visitor"
      : author?.type === "user" && !author.bot
        ? "teammate"
        : "bot";
  const sourceId = String(message.id);
  return {
    kind: "message",
    sourceId,
    conversationSourceId: conversationId,
    position: message.createdAt,
    side,
    authorName: null,
    teammateSourceId: side === "teammate" && author ? String(author.id) : null,
    body: { html: message.body ?? "" },
    note: message.type !== PUBLIC_TYPE,
    createdAt: new Date(message.createdAt),
    files: attachments.map((file, index) => ({
      sourceId: `${sourceId}/${index}`,
      name: file.fileName ?? "file",
      url: file.url,
    })),
  };
}

function conversationItems(
  conversation: Conversation,
  contact: Contact | null,
  bring: ReadonlySet<ImportKind>,
): Imported[] {
  const labels = conversation.conversationTags?.map((tag) => tag.name) ?? [];
  return [
    ...(contact === null ? [] : [contactItem(contact)]),
    {
      kind: "conversation",
      sourceId: String(conversation.id),
      contactSourceId: contact === null ? null : String(contact.id),
      participantSourceIds: [],
      visitorVisible: false,
      subject: null,
      labels,
      startedAt: new Date(conversation.createdAt),
      endedAt:
        conversation.status === "closed" && conversation.updatedAt != null
          ? new Date(conversation.updatedAt)
          : null,
    },
    ...(bring.has("labels") ? labels.map((name): Imported => ({ kind: "label", name })) : []),
  ];
}

const At = z.object({
  /** The list page after this one, or null after the last. */
  token: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  /** The conversation's next message page, or null for its first. */
  messages: z.string().nullable(),
});
type At = z.infer<typeof At>;

async function threadPage(http: ImportHttp, at: At, bring: ReadonlySet<ImportKind>) {
  const id = at.ids[at.index] ?? "";
  const items: Imported[] = [];
  if (at.messages === null) {
    const conversation = (await read(http, `/conversations/${id}`, Conversation)).data;
    if (!bring.has("conversations")) {
      const labels = conversationItems(conversation, null, bring).filter(
        (item) => item.kind === "label",
      );
      return { items: labels, next: nextConversation(at) };
    }
    items.push(
      ...conversationItems(conversation, await contactOf(http, conversation.contactId), bring),
    );
  }
  const query = at.messages === null ? "" : `?next=${encodeURIComponent(at.messages)}`;
  const page = await read(http, `/conversations/${id}/messages${query}`, Messages);
  items.push(...page.data.messages.flatMap((message) => messageItem(id, message) ?? []));
  const next = page.pagination?.next;
  if (next != null && next !== "") return { items, next: { ...at, messages: String(next) } };
  return { items, next: nextConversation(at) };
}

const nextConversation = (at: At): At | null =>
  at.index + 1 < at.ids.length
    ? { ...at, index: at.index + 1, messages: null }
    : at.token === null
      ? null
      : { ...at, ids: [], index: 0, messages: null };

/**
 * Drift's API, with an app's token: conversations with their messages, private notes and files,
 * each conversation's contact with its external ID, tags as labels, and users for the teammate
 * match. Drift has no list of all contacts, no saved replies and no hours in its API, and Drift
 * shuts down on 2027-01-31.
 */
export const driftSource: ImportSource<DriftCredential> = {
  credential: DriftCredential,
  // Drift's IDs are unique across all its organizations.
  account: () => "drift",
  api: (credential) => ({ origin: API, headers: { authorization: `Bearer ${credential.token}` } }),
  async check(_credential, http) {
    const users = await read(http, "/users/list", Users);
    const first = await read(http, listPath(null), Listed);
    const samples: string[] = [];
    for (const { id } of first.data.slice(0, SAMPLE_CONTACTS_MAX)) {
      if (samples.length === SAMPLE_IDS) break;
      const conversation = (await read(http, `/conversations/${id}`, Conversation)).data;
      const external = (await contactOf(http, conversation.contactId))?.attributes?.externalId;
      if (external != null) samples.push(String(external));
    }
    return {
      counts: { conversations: pageToken(first.links?.next) === null ? first.data.length : null },
      sampleAppUserIds: samples,
      teammates: users.data
        .filter((user) => !user.bot)
        .map((user) => ({
          sourceId: String(user.id),
          name: user.name || (user.email ?? ""),
          email: user.email ?? null,
        })),
    };
  },
  async page({ cursor, bring, http }) {
    if (!bring.has("conversations") && !bring.has("labels")) return { items: [], next: null };
    const at: At =
      cursor === null ? { token: null, ids: [], index: 0, messages: null } : At.parse(cursor);
    if (at.ids.length > 0) return threadPage(http, at, bring);
    const list = await read(http, listPath(at.token), Listed);
    const ids = list.data.map((one) => String(one.id));
    if (ids.length === 0) return { items: [], next: null };
    return { items: [], next: { ...at, ids, index: 0, token: pageToken(list.links?.next) } };
  },
};
