import { z } from "@hono/zod-openapi";
import { htmlText } from "../inbound-email.ts";
import { shortcutOf } from "./csv.ts";
import { fromSeconds, readAs } from "./read.ts";
import { type Imported, type ImportHttp, type ImportSource, PAGE_MESSAGES_MAX } from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api2.frontapp.com";
/** Front writes its links on the company's own host, such as acme.api.frontapp.com. */
const COMPANY_API_HOST = /^[a-z0-9-]+\.api\.frontapp\.com$/i;
const LIST_LIMIT = 100;
const CONVERSATIONS_PER_PAGE = 50;
const SAMPLE_IDS = 3;

const FrontCredential = z.object({ token: z.string().trim().min(1).max(2000) });
type FrontCredential = z.infer<typeof FrontCredential>;

/** A Front list: its `_results`, and the next page's link. */
const list = <T extends z.ZodType>(item: T) =>
  z
    .object({
      _results: z.array(item),
      _pagination: z.object({ next: z.string().nullish() }).nullish(),
    })
    .transform((one) => ({ items: one._results, next: one._pagination?.next ?? null }));

const Teammate = z.object({
  id: z.string(),
  email: z.string().nullish(),
  username: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  type: z.string().nullish(),
});
type Teammate = z.infer<typeof Teammate>;
const Attachment = z.object({ id: z.string(), filename: z.string().nullish(), url: z.string() });
const ContactLink = z
  .object({ related: z.object({ contact: z.string().nullish() }).nullish() })
  .nullish();
const Recipient = z.object({
  handle: z.string(),
  name: z.string().nullish(),
  role: z.string(),
  _links: ContactLink,
});
const Contact = z.object({
  id: z.string(),
  name: z.string().nullish(),
  handles: z.array(z.object({ handle: z.string(), source: z.string() })),
});
const Conversation = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  status: z.string().nullish(),
  is_closed: z.boolean().nullish(),
  created_at: z.number(),
  updated_at: z.number().nullish(),
  tags: z.array(z.object({ name: z.string() })).nullish(),
  recipient: Recipient.nullish(),
});
type Conversation = z.infer<typeof Conversation>;
const Message = z.object({
  id: z.string(),
  is_inbound: z.boolean(),
  created_at: z.number(),
  author: Teammate.nullish(),
  recipients: z.array(Recipient).nullish(),
  body: z.string().nullish(),
  attachments: z.array(Attachment).nullish(),
});
type Message = z.infer<typeof Message>;
const Comment = z.object({
  id: z.string(),
  author: Teammate.nullish(),
  body: z.string().nullish(),
  posted_at: z.number(),
  attachments: z.array(Attachment).nullish(),
});
type Comment = z.infer<typeof Comment>;
const Template = z.object({ name: z.string(), body: z.string().nullish() });

/** Front's own link, moved to the API host that gets the token. Another link stays as it is. */
function onApi(link: string) {
  if (!URL.canParse(link)) return link;
  const url = new URL(link);
  if (url.protocol !== "https:" || !COMPANY_API_HOST.test(url.hostname)) return link;
  return `${API}${url.pathname}${url.search}`;
}

const read = <T extends z.ZodType>(http: ImportHttp, pathOrUrl: string, schema: T) =>
  readAs(
    http,
    pathOrUrl.startsWith("https://") ? onApi(pathOrUrl) : `${API}${pathOrUrl}`,
    schema,
    "Front",
  );

const lastSegment = (link: string | null | undefined) => link?.split("/").pop() || null;
const nameOf = (teammate: Teammate) =>
  [teammate.first_name, teammate.last_name].filter(Boolean).join(" ") ||
  teammate.username ||
  teammate.email ||
  null;
/** Front marks a rule, a macro, an AI answer or another automation by its author's type. */
const isPerson = (teammate: Teammate) => teammate.type == null || teammate.type === "user";

const fileRefs = (sourceId: string, attachments: z.infer<typeof Attachment>[] | null | undefined) =>
  (attachments ?? []).map((file) => ({
    sourceId: `${sourceId}/${file.id}`,
    name: file.filename ?? "file",
    url: onApi(file.url),
  }));

function messageItem(conversationId: string, message: Message): Imported {
  const from = message.recipients?.find((one) => one.role === "from");
  const author = message.author;
  const side = message.is_inbound ? "visitor" : author && isPerson(author) ? "teammate" : "bot";
  return {
    kind: "message",
    sourceId: message.id,
    conversationSourceId: conversationId,
    position: Math.round(message.created_at * 1000),
    side,
    authorName:
      side === "visitor" ? (from?.name ?? from?.handle ?? null) : author ? nameOf(author) : null,
    teammateSourceId: side === "teammate" ? (author?.id ?? null) : null,
    body: { html: message.body ?? "" },
    note: false,
    createdAt: fromSeconds(message.created_at),
    files: fileRefs(message.id, message.attachments),
  };
}

function commentItem(conversationId: string, comment: Comment): Imported {
  const author = comment.author;
  const isTeammate = author != null && isPerson(author);
  return {
    kind: "message",
    sourceId: comment.id,
    conversationSourceId: conversationId,
    position: Math.round(comment.posted_at * 1000),
    side: isTeammate ? "teammate" : "bot",
    authorName: author ? nameOf(author) : null,
    teammateSourceId: isTeammate ? author.id : null,
    body: { text: comment.body ?? "" },
    note: true,
    createdAt: fromSeconds(comment.posted_at),
    files: fileRefs(comment.id, comment.attachments),
  };
}

function conversationItems(conversation: Conversation, bring: ReadonlySet<ImportKind>): Imported[] {
  const person = conversation.recipient;
  const contactId = person
    ? (lastSegment(person._links?.related?.contact) ?? `handle:${person.handle}`)
    : null;
  const labels = conversation.tags?.map((tag) => tag.name) ?? [];
  const isClosed = conversation.is_closed ?? conversation.status === "archived";
  return [
    ...(person && contactId
      ? [
          {
            kind: "contact",
            sourceId: contactId,
            email: person.handle.includes("@") ? person.handle : null,
            name: person.name ?? null,
            appUserId: null,
            attributes: {},
            createdAt: null,
          } satisfies Imported,
        ]
      : []),
    {
      kind: "conversation",
      sourceId: conversation.id,
      contactSourceId: contactId,
      participantSourceIds: [],
      visitorVisible: false,
      subject: conversation.subject || null,
      labels,
      startedAt: fromSeconds(conversation.created_at),
      endedAt:
        isClosed && conversation.updated_at != null ? fromSeconds(conversation.updated_at) : null,
    },
    ...(bring.has("labels") ? labels.map((name): Imported => ({ kind: "label", name })) : []),
  ];
}

function contactItem(contact: z.infer<typeof Contact>): Imported {
  const handle = (source: string) => contact.handles.find((one) => one.source === source)?.handle;
  return {
    kind: "contact",
    sourceId: contact.id,
    email: handle("email") ?? null,
    name: contact.name ?? null,
    appUserId: handle("custom") ?? null,
    attributes: {},
    createdAt: null,
  };
}

const FIRST = {
  labels: { stage: "labels", url: `/tags?limit=${LIST_LIMIT}` },
  savedReplies: { stage: "savedReplies", url: "/message_templates" },
  contacts: { stage: "contacts", url: `/contacts?limit=${LIST_LIMIT}` },
  conversations: {
    stage: "conversations",
    url: `/conversations?limit=${CONVERSATIONS_PER_PAGE}`,
    ids: [],
    index: 0,
    part: "messages",
    partUrl: null,
    skip: 0,
  },
} as const;
const ORDER = ["labels", "savedReplies", "contacts", "conversations"] as const;

const ListAt = <S extends string>(stage: S) =>
  z.object({ stage: z.literal(stage), url: z.string() });
const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  url: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  part: z.enum(["messages", "comments"]),
  /** The next page of the part, or null for its first. */
  partUrl: z.string().nullable(),
  /** Comments come in one list, which is written PAGE_MESSAGES_MAX at a time. */
  skip: z.number().int().min(0),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;
const At = z.discriminatedUnion("stage", [
  ListAt("labels"),
  ListAt("savedReplies"),
  ListAt("contacts"),
  ConversationsAt,
]);
type At = z.infer<typeof At>;

function stageAfter(
  stage: (typeof ORDER)[number] | null,
  bring: ReadonlySet<ImportKind>,
): At | null {
  const later = ORDER.slice(stage === null ? 0 : ORDER.indexOf(stage) + 1);
  const found = later.find((one) => bring.has(one));
  return found === undefined ? null : (structuredClone(FIRST[found]) as At);
}

async function conversationsPage(
  http: ImportHttp,
  at: ConversationsAt,
  bring: ReadonlySet<ImportKind>,
) {
  if (at.ids.length === 0) {
    if (at.url === null) return { items: [], next: null };
    const found = await read(http, at.url, list(Conversation));
    const ids = found.items.map((one) => one.id);
    const items = found.items.flatMap((one) => conversationItems(one, bring));
    if (ids.length === 0) return { items, next: null };
    return { items, next: { ...at, ids, index: 0, url: found.next } };
  }
  const id = at.ids[at.index] ?? "";
  const nextConversation = (): ConversationsAt | null =>
    at.index + 1 < at.ids.length
      ? { ...at, index: at.index + 1, part: "messages", partUrl: null, skip: 0 }
      : at.url === null
        ? null
        : { ...at, ids: [], index: 0, part: "messages", partUrl: null, skip: 0 };
  if (at.part === "messages") {
    const messages = await read(
      http,
      at.partUrl ?? `/conversations/${id}/messages?limit=${LIST_LIMIT}&sort_order=asc`,
      list(Message),
    );
    const items = messages.items.map((message) => messageItem(id, message));
    const next: ConversationsAt =
      messages.next === null
        ? { ...at, part: "comments", partUrl: null, skip: 0 }
        : { ...at, partUrl: messages.next };
    return { items, next };
  }
  const comments = await read(http, `/conversations/${id}/comments`, list(Comment));
  const items = comments.items
    .slice(at.skip, at.skip + PAGE_MESSAGES_MAX)
    .map((comment) => commentItem(id, comment));
  const more = at.skip + PAGE_MESSAGES_MAX < comments.items.length;
  return { items, next: more ? { ...at, skip: at.skip + PAGE_MESSAGES_MAX } : nextConversation() };
}

/**
 * Front's Core API, with an API token: contacts, conversations with their messages, comments as
 * notes, and files, tags as labels, message templates as saved replies, and teammates for the
 * match. Front's API has no business hours.
 */
export const frontSource: ImportSource<FrontCredential> = {
  credential: FrontCredential,
  // Front's IDs are unique across all its companies.
  account: () => "front",
  api: (credential) => ({ origin: API, headers: { authorization: `Bearer ${credential.token}` } }),
  async check(_credential, http) {
    const teammates = await read(http, "/teammates", list(Teammate));
    const contacts = await read(http, `/contacts?limit=${LIST_LIMIT}`, list(Contact));
    const tags = await read(
      http,
      `/tags?limit=${LIST_LIMIT}`,
      list(z.object({ name: z.string() })),
    );
    const counted = <T>(page: { items: T[]; next: string | null }) =>
      page.next === null ? page.items.length : null;
    return {
      counts: {
        contacts: counted(contacts),
        conversations: null,
        labels: counted(tags),
        savedReplies: null,
      },
      sampleAppUserIds: contacts.items
        .flatMap((contact) => contact.handles.filter((one) => one.source === "custom"))
        .map((one) => one.handle)
        .slice(0, SAMPLE_IDS),
      teammates: teammates.items.filter(isPerson).map((teammate) => ({
        sourceId: teammate.id,
        name: nameOf(teammate) ?? "",
        email: teammate.email ?? null,
      })),
    };
  },
  async page({ cursor, bring, http }) {
    const at = cursor === null ? stageAfter(null, bring) : At.parse(cursor);
    if (at === null) return { items: [], next: null };
    if (at.stage === "conversations") return conversationsPage(http, at, bring);
    const following = (next: string | null): At | null =>
      next === null ? stageAfter(at.stage, bring) : { stage: at.stage, url: next };
    if (at.stage === "labels") {
      const tags = await read(http, at.url, list(z.object({ name: z.string() })));
      return {
        items: tags.items.map((tag): Imported => ({ kind: "label", name: tag.name })),
        next: following(tags.next),
      };
    }
    if (at.stage === "savedReplies") {
      const templates = await read(http, at.url, list(Template));
      return {
        items: templates.items.map(
          (template): Imported => ({
            kind: "savedReply",
            shortcut: shortcutOf(template.name),
            text: htmlText(template.body ?? ""),
          }),
        ),
        next: following(templates.next),
      };
    }
    const contacts = await read(http, at.url, list(Contact));
    return { items: contacts.items.map(contactItem), next: following(contacts.next) };
  },
};
