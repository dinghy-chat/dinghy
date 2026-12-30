import { z } from "@hono/zod-openapi";
import { checkIntercomHelp, HelpAt, intercomHelpPage } from "./intercom-help.ts";
import { fromSeconds, nextStage, readAs } from "./read.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
  type SourcePage,
  UNKNOWN,
} from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api.intercom.io";
/** 2.18 is the first version that pages a conversation's parts. */
const API_VERSION = "2.18";
const CONTACTS_PER_PAGE = 150;
const CONVERSATIONS_PER_PAGE = 20;
/** A thread's first page also holds its opening message, so a page stays within PAGE_MESSAGES_MAX. */
const PARTS_PER_PAGE = PAGE_MESSAGES_MAX - 1;
/**
 * Threads read at once. At 400 ms a request this takes about a tenth of the 10,000 requests a minute
 * that Intercom gives a workspace's own apps together, so it leaves room for the team's others.
 */
const THREADS_AT_ONCE = 10;
const SAMPLE_IDS = 3;

const IntercomCredential = z.object({
  workspaceId: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{4,64}$/i),
  token: z.string().trim().min(1).max(500),
});
type IntercomCredential = z.infer<typeof IntercomCredential>;

const Pages = z.object({ next: z.object({ starting_after: z.string() }).nullish() }).nullish();

const Contact = z.object({
  id: z.string(),
  external_id: z.string().nullish(),
  email: z.string().nullish(),
  name: z.string().nullish(),
  role: z.string().nullish(),
  created_at: z.number().nullish(),
});
const Contacts = z.object({
  data: z.array(Contact),
  total_count: z.number().nullish(),
  pages: Pages,
});

const Author = z.object({
  type: z.string(),
  id: z.string().nullish(),
  name: z.string().nullish(),
});
const Attachment = z.object({ name: z.string().nullish(), url: z.string() });
const Part = z.object({
  id: z.string(),
  part_type: z.string(),
  body: z.string().nullish(),
  created_at: z.number(),
  author: Author.nullish(),
  attachments: z.array(Attachment).nullish(),
  redacted: z.boolean().nullish(),
});
type Part = z.infer<typeof Part>;

const Conversation = z.object({
  id: z.string(),
  title: z.string().nullish(),
  created_at: z.number(),
  updated_at: z.number().nullish(),
  state: z.string().nullish(),
  source: z.object({
    subject: z.string().nullish(),
    body: z.string().nullish(),
    author: Author.nullish(),
    attachments: z.array(Attachment).nullish(),
    redacted: z.boolean().nullish(),
  }),
  contacts: z
    .object({
      contacts: z.array(
        z.object({
          id: z.string(),
          external_id: z.string().nullish(),
          email: z.string().nullish(),
        }),
      ),
    })
    .nullish(),
  tags: z.object({ tags: z.array(z.object({ name: z.string() })) }).nullish(),
});
type Conversation = z.infer<typeof Conversation>;
const Conversations = z.object({
  conversations: z.array(z.object({ id: z.string() })),
  total_count: z.number().nullish(),
  pages: Pages,
});
const Thread = Conversation.extend({
  conversation_parts: z.object({
    conversation_parts: z.array(Part),
    pages: z.object({ next: z.string().nullish() }).nullish(),
  }),
});

const Admins = z.object({
  admins: z.array(
    z.object({ id: z.string(), name: z.string().nullish(), email: z.string().nullish() }),
  ),
});
const Tags = z.object({ data: z.array(z.object({ name: z.string() })) });
const Me = z.object({ app: z.object({ id_code: z.string() }) });

const read = <T extends z.ZodType>(http: ImportHttp, path: string, schema: T) =>
  readAs(http, `${API}${path}`, schema, "Intercom");

const after = (cursor: string | null) =>
  cursor === null ? "" : `&starting_after=${encodeURIComponent(cursor)}`;

const VISITOR_AUTHORS = new Set(["user", "lead", "contact"]);
/** The part types the customer saw. Any other, such as `note_and_unsnooze`, stays a note. */
const PUBLIC_PARTS = new Set(["comment"]);

/** Intercom's author types: people, admins, and Fin or other bots. A team stands for no one member. */
function authorOf(author: z.infer<typeof Author> | null | undefined) {
  const type = author?.type ?? "bot";
  if (VISITOR_AUTHORS.has(type)) {
    return { side: "visitor" as const, teammateSourceId: null, authorName: author?.name ?? null };
  }
  if (type === "admin" || type === "team") {
    return {
      side: "teammate" as const,
      teammateSourceId: type === "admin" ? (author?.id ?? null) : null,
      authorName: author?.name ?? null,
    };
  }
  return { side: "bot" as const, teammateSourceId: null, authorName: author?.name ?? null };
}

function messageItem(conversationId: string, part: Part): Imported | null {
  const sourceId = `${conversationId}/${part.id}`;
  if (part.redacted) return { kind: "removedMessage", sourceId };
  const attachments = part.attachments ?? [];
  if (!part.body && attachments.length === 0) return null;
  return {
    kind: "message",
    sourceId,
    conversationSourceId: conversationId,
    position: part.created_at * 1000,
    ...authorOf(part.author),
    body: { html: part.body ?? "" },
    note: !PUBLIC_PARTS.has(part.part_type),
    createdAt: fromSeconds(part.created_at),
    files: attachments.map((file, index) => ({
      sourceId: `${sourceId}/${index}`,
      name: file.name ?? "file",
      url: file.url,
    })),
  };
}

function conversationItems(conversation: Conversation, bring: ReadonlySet<ImportKind>): Imported[] {
  const people = conversation.contacts?.contacts ?? [];
  const labels = conversation.tags?.tags.map((tag) => tag.name) ?? [];
  const { source } = conversation;
  const first = messageItem(conversation.id, {
    id: "source",
    part_type: "comment",
    body: source.body,
    created_at: conversation.created_at,
    author: source.author,
    attachments: source.attachments,
    redacted: source.redacted,
  });
  return [
    ...people.map(contactItem),
    {
      kind: "conversation",
      sourceId: conversation.id,
      contactSourceId: people[0]?.id ?? null,
      participantSourceIds: people.slice(1).map((person) => person.id),
      subject: conversation.title || source.subject || null,
      labels,
      startedAt: fromSeconds(conversation.created_at),
      endedAt:
        conversation.state === "closed" && conversation.updated_at != null
          ? fromSeconds(conversation.updated_at)
          : null,
    },
    ...(bring.has("labels") ? labels.map((name): Imported => ({ kind: "label", name })) : []),
    ...(first === null ? [] : [first]),
  ];
}

const ContactsAt = z.object({ stage: z.literal("contacts"), after: z.string().nullable() });
const ConversationsAt = z.object({
  stage: z.literal("conversations"),
  after: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  part: z.number().int().min(1),
});
type ConversationsAt = z.infer<typeof ConversationsAt>;
const At = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("tags") }),
  // The help center's first page, which finds where the others are.
  z.object({ stage: z.literal("help") }),
  HelpAt,
  ContactsAt,
  ConversationsAt,
]);
type At = z.infer<typeof At>;

const STAGES = ["help", "tags", "contacts", "conversations"] as const;
type Stage = (typeof STAGES)[number];
const STAGE_KINDS: Record<Stage, ImportKind> = {
  help: "helpCenter",
  tags: "labels",
  contacts: "contacts",
  conversations: "conversations",
};

/** The first stage after `stage` that the team chose to bring. */
function stageAfter(stage: Stage | null, bring: ReadonlySet<ImportKind>): At | null {
  const found = nextStage(STAGES, stage, (one) => bring.has(STAGE_KINDS[one]));
  if (found === "help") return { stage: "help" };
  if (found === "tags") return { stage: "tags" };
  if (found === "contacts") return { stage: "contacts", after: null };
  if (found === "conversations") {
    return {
      stage: "conversations",
      after: null,
      ids: [],
      index: 0,
      part: 1,
    };
  }
  return null;
}

/** One page of a thread as items, and whether the thread has more. */
async function threadPage(
  http: ImportHttp,
  id: string,
  part: number,
  bring: ReadonlySet<ImportKind>,
) {
  const thread = await read(
    http,
    `/conversations/${encodeURIComponent(id)}?page=${part}&per_page=${PARTS_PER_PAGE}`,
    Thread,
  );
  const { conversation_parts: parts, pages } = thread.conversation_parts;
  const items = [
    ...(part === 1 ? conversationItems(thread, bring) : []),
    ...parts.flatMap((one) => messageItem(id, one) ?? []),
  ];
  const messages = items.filter((item) => item.kind === "message");
  return {
    items,
    messages: messages.length,
    hasFiles: messages.some((message) => message.files.length > 0),
    hasMore: Boolean(pages?.next),
  };
}

/**
 * A page of conversation IDs, then the threads, THREADS_AT_ONCE side by side. A thread's contacts and
 * fields come from its own first page, which is newer than the list. The page ends before the thread
 * that would pass PAGE_MESSAGES_MAX, before a second one with files, because a page brings only so
 * many, and before one that failed. The next page reads that one first.
 */
async function conversationsPage(
  http: ImportHttp,
  at: ConversationsAt,
  bring: ReadonlySet<ImportKind>,
): Promise<SourcePage> {
  if (at.ids.length === 0) {
    const list = await read(
      http,
      `/conversations?per_page=${CONVERSATIONS_PER_PAGE}${after(at.after)}`,
      Conversations,
    );
    const nextAfter = list.pages?.next?.starting_after ?? null;
    const ids = list.conversations.map((one) => one.id);
    if (ids.length === 0) return { items: [], next: null };
    return { items: [], next: { ...at, ids, after: nextAfter } };
  }
  // A later page of a long thread comes alone.
  const ids = at.ids.slice(at.index, at.index + (at.part === 1 ? THREADS_AT_ONCE : 1));
  const answers = await Promise.allSettled(ids.map((id) => threadPage(http, id, at.part, bring)));
  const items: Imported[] = [];
  let index = at.index;
  let messages = 0;
  let hasFiles = false;
  for (const answer of answers) {
    const isFirst = index === at.index;
    if (answer.status === "rejected") {
      if (isFirst) throw answer.reason;
      break;
    }
    const thread = answer.value;
    messages += thread.messages;
    if (!isFirst && (messages > PAGE_MESSAGES_MAX || (hasFiles && thread.hasFiles))) break;
    hasFiles ||= thread.hasFiles;
    items.push(...thread.items);
    if (thread.hasMore) return { items, next: { ...at, index, part: at.part + 1 } };
    index += 1;
  }
  if (index < at.ids.length) return { items, next: { ...at, part: 1, index } };
  return { items, next: at.after !== null ? { ...at, part: 1, ids: [], index: 0 } : null };
}

/**
 * Intercom's REST API, with an access token from a Developer Hub app: contacts with their
 * `external_id`, conversations with every part, notes and files, tags as labels, admins for the
 * teammate match, and the help center. The API has no read for macros or office hours.
 */
export const intercomSource: ImportSource<IntercomCredential> = {
  credential: IntercomCredential,
  account: (credential) => credential.workspaceId.toLowerCase(),
  api: (credential) => ({
    origin: API,
    headers: {
      authorization: `Bearer ${credential.token}`,
      accept: "application/json",
      "intercom-version": API_VERSION,
    },
  }),
  async check(credential, http) {
    const me = await read(http, "/me", Me);
    if (me.app.id_code.toLowerCase() !== credential.workspaceId.toLowerCase()) {
      throw new SourceError(`This token belongs to workspace ${me.app.id_code}.`);
    }
    const admins = await read(http, "/admins", Admins);
    const contacts = await read(http, `/contacts?per_page=${CONTACTS_PER_PAGE}`, Contacts);
    const conversations = await read(http, "/conversations?per_page=1", Conversations);
    const tags = await read(http, "/tags", Tags);
    const help = await checkIntercomHelp((path, schema) => read(http, path, schema), http);
    return {
      ...(help !== null && { helpCenter: help.helpCenter }),
      counts: {
        ...(help !== null && { helpCenter: help.articles }),
        contacts: contacts.total_count ?? null,
        conversations: conversations.total_count ?? null,
        labels: tags.data.length,
      },
      sampleAppUserIds: contacts.data
        .flatMap((contact) => contact.external_id ?? [])
        .slice(0, SAMPLE_IDS),
      teammates: admins.admins.map((admin) => ({
        sourceId: admin.id,
        name: admin.name || (admin.email ?? ""),
        email: admin.email ?? null,
      })),
    };
  },
  async page({ cursor, bring, http }) {
    const at = cursor === null ? stageAfter(null, bring) : At.parse(cursor);
    if (at === null) return { items: [], next: null };
    if (at.stage === "help" || at.stage === "helpCenter") {
      const page = await intercomHelpPage(
        (path, schema) => read(http, path, schema),
        http,
        at.stage === "help" ? null : at,
      );
      return { ...page, next: page.next ?? stageAfter("help", bring) };
    }
    if (at.stage === "tags") {
      const tags = await read(http, "/tags", Tags);
      return {
        items: tags.data.map((tag): Imported => ({ kind: "label", name: tag.name })),
        next: stageAfter("tags", bring),
      };
    }
    if (at.stage === "contacts") {
      const list = await read(
        http,
        `/contacts?per_page=${CONTACTS_PER_PAGE}${after(at.after)}`,
        Contacts,
      );
      const nextAfter = list.pages?.next?.starting_after;
      return {
        items: list.data.map(contactItem),
        next: nextAfter ? { stage: "contacts", after: nextAfter } : stageAfter("contacts", bring),
      };
    }
    return conversationsPage(http, at, bring);
  },
};

function contactItem(contact: z.infer<typeof Contact>): Imported {
  return {
    kind: "contact",
    sourceId: contact.id,
    email: contact.email ?? null,
    name: contact.name ?? null,
    appUserId: contact.external_id === undefined ? UNKNOWN : contact.external_id,
    attributes: contact.role ? { role: contact.role } : {},
    createdAt: contact.created_at == null ? null : fromSeconds(contact.created_at),
  };
}
