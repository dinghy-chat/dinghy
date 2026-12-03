import { z } from "@hono/zod-openapi";
import { readAs } from "./read.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  UNKNOWN,
} from "./source.ts";
import type { SourceCursor } from "./types.ts";

const ChatwootCredential = z.object({
  instanceUrl: z
    .string()
    .trim()
    .url()
    .refine((url) => new URL(url).protocol === "https:", "Use an https:// address.")
    .transform((url) => new URL(url).origin),
  accountId: z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{0,15}$/),
  token: z.string().trim().min(1).max(200),
});
type ChatwootCredential = z.infer<typeof ChatwootCredential>;

const Contact = z.object({
  id: z.number(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  phone_number: z.string().nullish(),
  identifier: z.string().nullish(),
  created_at: z.number().nullish(),
});
const Contacts = z.object({
  meta: z.object({ count: z.number() }).nullish(),
  payload: z.array(Contact),
});

const Conversation = z.object({
  id: z.number(),
  status: z.string(),
  labels: z.array(z.string()).nullish(),
  created_at: z.number(),
  last_activity_at: z.number().nullish(),
  meta: z.object({ sender: Contact.partial().nullish() }),
});
const Conversations = z.object({
  data: z.object({
    meta: z.object({ all_count: z.number() }).nullish(),
    payload: z.array(Conversation),
  }),
});

const Attachment = z.object({
  id: z.number(),
  data_url: z.string().nullish(),
  file_type: z.string().nullish(),
});
const Message = z.object({
  id: z.number(),
  content: z.string().nullish(),
  message_type: z.number(),
  private: z.boolean().nullish(),
  created_at: z.number(),
  sender_type: z.string().nullish(),
  sender: z.object({ id: z.number().nullish(), name: z.string().nullish() }).nullish(),
  content_attributes: z
    .object({
      email: z
        .object({ html_content: z.object({ full: z.string().nullish() }).nullish() })
        .nullish(),
    })
    .nullish(),
  attachments: z.array(Attachment).nullish(),
});
type ChatwootMessage = z.infer<typeof Message>;
const Messages = z.object({ payload: z.array(Message) });

const Agent = z.object({ id: z.number(), name: z.string().nullish(), email: z.string().nullish() });
const Labels = z.object({ payload: z.array(z.object({ title: z.string() })) });
const CannedResponse = z.object({ short_code: z.string(), content: z.string() });

/** Chatwoot's message types. Activity rows, such as "resolved by", are left out. */
const INCOMING = 0;
const OUTGOING = 1;
const ACTIVITY = 2;
const FILE_TYPES = new Set(["image", "audio", "video", "file"]);
/** The message types the contact saw, when the message is not private. */
const PUBLIC_TYPES = new Set([INCOMING, OUTGOING]);

const base = (credential: ChatwootCredential) =>
  `${credential.instanceUrl}/api/v1/accounts/${credential.accountId}`;

const read = <T extends z.ZodType>(http: ImportHttp, url: string, schema: T) =>
  readAs(http, url, schema, "Chatwoot");

const conversationsUrl = (credential: ChatwootCredential, page: number) =>
  `${base(credential)}/conversations?status=all&assignee_type=all&page=${page}`;

const seconds = (value: number | null | undefined) =>
  value == null ? null : new Date(value * 1000);

function contactItem(contact: Partial<z.infer<typeof Contact>> & { id: number }): Imported {
  return {
    kind: "contact",
    sourceId: String(contact.id),
    email: contact.email || null,
    name: contact.name || null,
    appUserId: contact.identifier === undefined ? UNKNOWN : contact.identifier || null,
    attributes: contact.phone_number ? { phone: contact.phone_number } : {},
    createdAt: seconds(contact.created_at),
  };
}

function conversationItems(conversation: z.infer<typeof Conversation>): Imported[] {
  const sender = conversation.meta.sender;
  const contact = sender?.id === undefined ? null : { ...sender, id: sender.id };
  return [
    ...(contact === null ? [] : [contactItem(contact)]),
    {
      kind: "conversation",
      sourceId: String(conversation.id),
      contactSourceId: contact === null ? null : String(contact.id),
      participantSourceIds: [],
      subject: null,
      labels: conversation.labels ?? [],
      startedAt: new Date(conversation.created_at * 1000),
      endedAt: conversation.status === "resolved" ? seconds(conversation.last_activity_at) : null,
    },
  ];
}

/** An outgoing message with no agent, such as a campaign or an automation, comes from a bot. */
const side = (message: ChatwootMessage) =>
  message.message_type === INCOMING
    ? "visitor"
    : message.sender_type === "User"
      ? "teammate"
      : "bot";

function messageItem(conversationId: number, message: ChatwootMessage): Imported | null {
  if (message.message_type === ACTIVITY) return null;
  const sourceId = `${conversationId}/${message.id}`;
  const html = message.content_attributes?.email?.html_content?.full;
  const messageSide = side(message);
  return {
    kind: "message",
    sourceId,
    conversationSourceId: String(conversationId),
    position: message.id,
    side: messageSide,
    authorName: message.sender?.name ?? null,
    teammateSourceId:
      messageSide === "teammate" && message.sender?.id != null ? String(message.sender.id) : null,
    body: html ? { html } : { text: message.content ?? "" },
    note: message.private !== false || !PUBLIC_TYPES.has(message.message_type),
    createdAt: new Date(message.created_at * 1000),
    files: (message.attachments ?? []).flatMap((file) =>
      file.data_url && FILE_TYPES.has(file.file_type ?? "")
        ? [
            {
              sourceId: `${sourceId}/${file.id}`,
              name: decodeURIComponent(new URL(file.data_url).pathname.split("/").pop() || "file"),
              url: file.data_url,
            },
          ]
        : [],
    ),
  };
}

const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  page: z.number().int().min(1),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  before: z.number().nullable(),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;

const firstConversations = (): ConversationsAt => ({
  stage: "conversations",
  page: 1,
  ids: [],
  index: 0,
  before: null,
});

/** A list page, then each conversation's messages, newest first. */
async function conversationsPage(
  http: ImportHttp,
  credential: ChatwootCredential,
  at: ConversationsAt,
) {
  if (at.ids.length === 0) {
    const list = await read(http, conversationsUrl(credential, at.page), Conversations);
    const ids = list.data.payload.map((one) => String(one.id));
    return {
      items: list.data.payload.flatMap(conversationItems),
      next: ids.length === 0 ? null : { ...at, ids },
    };
  }
  const id = Number(at.ids[at.index]);
  // Chatwoot answers 20 messages, the latest or those before an ID, so a page stays under 100.
  const query = at.before === null ? "" : `?before=${at.before}`;
  const batch = await read(
    http,
    `${base(credential)}/conversations/${id}/messages${query}`,
    Messages,
  );
  const messages = batch.payload.slice(-PAGE_MESSAGES_MAX);
  const items = messages.flatMap((message) => messageItem(id, message) ?? []);
  const oldest = messages[0]?.id;
  if (oldest !== undefined) return { items, next: { ...at, before: oldest } };
  if (at.index + 1 < at.ids.length)
    return { items, next: { ...at, index: at.index + 1, before: null } };
  return { items, next: { ...firstConversations(), page: at.page + 1 } };
}

async function contactsPage(
  http: ImportHttp,
  credential: ChatwootCredential,
  page: number,
  then: SourceCursor | null,
) {
  const list = await read(http, `${base(credential)}/contacts?page=${page}`, Contacts);
  const next = list.payload.length > 0 ? { stage: "contacts", page: page + 1 } : then;
  return { items: list.payload.map(contactItem), next };
}

async function settingsPage(
  http: ImportHttp,
  credential: ChatwootCredential,
  labels: boolean,
  savedReplies: boolean,
) {
  const items: Imported[] = [];
  if (labels) {
    const list = await read(http, `${base(credential)}/labels`, Labels);
    items.push(...list.payload.map((one): Imported => ({ kind: "label", name: one.title })));
  }
  if (savedReplies) {
    const list = await read(http, `${base(credential)}/canned_responses`, z.array(CannedResponse));
    items.push(
      ...list.map(
        (one): Imported => ({ kind: "savedReply", shortcut: one.short_code, text: one.content }),
      ),
    );
  }
  return items;
}

/**
 * Chatwoot's Application API, on Chatwoot Cloud or a self-hosted instance, with an agent's access
 * token: contacts with their identifier, conversations with private notes and files, labels, canned
 * responses, and agents for the teammate match. It sends `api_access_token`, which every version
 * accepts; Bearer needs v4.19 or later.
 */
export const chatwootSource: ImportSource<ChatwootCredential> = {
  credential: ChatwootCredential,
  account: (credential) => `${credential.instanceUrl}/${credential.accountId}`,
  api: (credential) => ({
    origin: credential.instanceUrl,
    headers: { api_access_token: credential.token },
  }),
  async check(credential, http) {
    const agents = await read(http, `${base(credential)}/agents`, z.array(Agent));
    const contacts = await read(http, `${base(credential)}/contacts?page=1`, Contacts);
    const conversations = await read(http, conversationsUrl(credential, 1), Conversations);
    return {
      counts: {
        contacts: contacts.meta?.count ?? null,
        conversations: conversations.data.meta?.all_count ?? null,
      },
      sampleAppUserIds: contacts.payload.flatMap((one) => one.identifier || []).slice(0, 3),
      teammates: agents.map((agent) => ({
        sourceId: String(agent.id),
        name: agent.name || agent.email || "",
        email: agent.email ?? null,
      })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const conversations = bring.has("conversations") ? firstConversations() : null;
    if (cursor === null) {
      const settings = await settingsPage(
        http,
        credential,
        bring.has("labels"),
        bring.has("savedReplies"),
      );
      const next = bring.has("contacts") ? { stage: "contacts", page: 1 } : conversations;
      return { items: settings, next };
    }
    if (cursor.stage === "contacts") {
      return contactsPage(http, credential, Number(cursor.page), conversations);
    }
    return conversationsPage(http, credential, ConversationsAt.parse(cursor));
  },
};
