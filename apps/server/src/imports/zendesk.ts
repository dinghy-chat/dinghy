import { z } from "@hono/zod-openapi";
import { htmlText } from "../inbound-email.ts";
import { basicAuth, nextStage, readAs, roster, shortcutOf, subdomainOf } from "./read.ts";
import type { Imported, ImportHttp, ImportSource, SourcePage } from "./source.ts";
import type { SourceCursor } from "./types.ts";
import { checkZendeskHelp, HelpAt, zendeskHelpPage } from "./zendesk-help.ts";

const PAGE_SIZE = 100;
const SAMPLE_IDS = 3;

const ZendeskCredential = z.object({
  subdomain: subdomainOf("zendesk.com"),
  email: z.email().trim().max(320),
  token: z.string().trim().min(1).max(200),
});
type ZendeskCredential = z.infer<typeof ZendeskCredential>;

const origin = (credential: ZendeskCredential) => `https://${credential.subdomain}.zendesk.com`;

const User = z.object({
  id: z.number(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  external_id: z.string().nullish(),
  created_at: z.string().nullish(),
});
type User = z.infer<typeof User>;

const CursorMeta = z.object({ has_more: z.boolean(), after_cursor: z.string().nullish() });
const Count = z.object({ count: z.object({ value: z.number() }) });

const Ticket = z.object({
  id: z.number(),
  subject: z.string().nullish(),
  requester_id: z.number().nullish(),
  tags: z.array(z.string()).nullish(),
  status: z.string(),
  created_at: z.string(),
  updated_at: z.string().nullish(),
});

const Attachment = z.union([
  z.object({ id: z.number(), deleted: z.literal(true) }),
  z.object({
    id: z.number(),
    file_name: z.string(),
    content_url: z.string(),
    deleted: z.literal(false).nullish(),
  }),
]);
const Event = z.object({
  id: z.string(),
  type: z.string(),
  author: z
    .object({
      type: z.string(),
      display_name: z.string().nullish(),
      "zen:support:user_id": z.number().nullish(),
    })
    .nullish(),
  content: z
    .object({ type: z.string(), body: z.string().nullish(), text: z.string().nullish() })
    .nullish(),
  attachments: z.array(Attachment).nullish(),
  metadata: z.object({ public: z.boolean().nullish() }).nullish(),
  /** `zen:ticket_event:{comment ID}` for a Comment. */
  reference: z.string().nullish(),
  created_at: z.string(),
});
type Event = z.infer<typeof Event>;

/** An audit's event. A CommentPrivacyChange names the comment an agent made private or public. */
const AuditEvent = z.object({
  type: z.string(),
  comment_id: z.number().nullish(),
  public: z.boolean().nullish(),
});
/** An archived ticket's audits come in one answer, without `meta`. */
const Audits = z.object({
  audits: z.array(z.object({ events: z.array(AuditEvent) })),
  meta: CursorMeta.nullish(),
});

const Macro = z.object({
  title: z.string(),
  actions: z.array(z.object({ field: z.string(), value: z.unknown() })),
});

/** The ticket events that hold what someone wrote. The others are changes to fields. */
const MESSAGE_EVENTS = new Set(["Comment", "Messaging::ConversationMessage"]);
/** A Messaging message is the chat with the customer, so it is public unless Zendesk says not. */
const MESSAGING = "Messaging::ConversationMessage";
const COMMENT_REFERENCE = /^zen:ticket_event:(\d+)$/;
const SIDES = { user: "visitor", agent: "teammate", bot: "bot" } as const;
const ENDED = new Set(["solved", "closed"]);

const read = <T extends z.ZodType>(http: ImportHttp, url: string, schema: T) =>
  readAs(http, url, schema, "Zendesk");

const after = (cursor: string | null) =>
  cursor === null ? "" : `&page[after]=${encodeURIComponent(cursor)}`;

const STAGES = ["helpCenter", "contacts", "labels", "savedReplies", "conversations"] as const;
type Stage = (typeof STAGES)[number];
const StageOf = z.enum(STAGES);

const TicketsAt = z.object({
  stage: z.literal("conversations"),
  /** The export's cursor for the next list, or null for the first. */
  list: z.string().nullable(),
  isListDone: z.boolean(),
  tickets: z.array(z.string()),
  index: z.number().int().min(0),
  /** The Conversation Log's cursor in the current ticket. */
  log: z.string().nullable(),
  /** The current ticket's comments that an agent made private after they were sent. */
  hidden: z.array(z.string()).default([]),
});
type TicketsAt = z.infer<typeof TicketsAt>;

function contactItem(user: User): Imported {
  return {
    kind: "contact",
    sourceId: String(user.id),
    email: user.email ?? null,
    name: user.name ?? null,
    appUserId: user.external_id ?? null,
    attributes: {},
    createdAt: user.created_at ? new Date(user.created_at) : null,
  };
}

/** The words of a Comment (HTML) or a Messaging message (text). */
function eventBody(event: Event): { html: string } | { text: string } {
  const content = event.content;
  if (content?.type === "html") return { html: content.body ?? "" };
  return { text: content?.text ?? content?.body ?? "" };
}

/** A comment is public only when Zendesk says so and no agent made it private since. */
function isPublic(event: Event, hidden: ReadonlySet<string>) {
  if (event.type === MESSAGING) return event.metadata?.public !== false;
  const commentId = COMMENT_REFERENCE.exec(event.reference ?? "")?.[1];
  return event.metadata?.public === true && commentId !== undefined && !hidden.has(commentId);
}

function messageItem(ticketId: string, event: Event, hidden: ReadonlySet<string>): Imported | null {
  const author = event.author;
  const side = author ? SIDES[author.type as keyof typeof SIDES] : undefined;
  if (!MESSAGE_EVENTS.has(event.type) || side === undefined) return null;
  const sourceId = `${ticketId}/${event.id}`;
  const createdAt = new Date(event.created_at);
  const userId = author?.["zen:support:user_id"];
  return {
    kind: "message",
    sourceId,
    conversationSourceId: ticketId,
    position: createdAt.getTime(),
    side,
    authorName: author?.display_name ?? null,
    teammateSourceId: side === "teammate" && userId != null ? String(userId) : null,
    body: eventBody(event),
    note: !isPublic(event, hidden),
    createdAt,
    files: (event.attachments ?? []).flatMap((file) =>
      file.deleted
        ? []
        : [
            {
              sourceId: `${sourceId}/${file.id}`,
              name: file.file_name,
              url: file.content_url,
            },
          ],
    ),
  };
}

/** A saved reply from a macro that sets a comment. Its value may be the text, or [channel, text]. */
function savedReplyItem(macro: z.infer<typeof Macro>): Imported | null {
  const actionText = (field: string) => {
    const value = macro.actions.find((one) => one.field === field)?.value;
    const last = Array.isArray(value) ? value.at(-1) : value;
    return typeof last === "string" ? last : "";
  };
  const text = actionText("comment_value") || htmlText(actionText("comment_value_html"));
  return text.trim() === ""
    ? null
    : { kind: "savedReply", shortcut: shortcutOf(macro.title), text };
}

async function ticketList(http: ImportHttp, base: string, at: TicketsAt): Promise<SourcePage> {
  const from = at.list === null ? "start_time=0" : `cursor=${encodeURIComponent(at.list)}`;
  const list = await read(
    http,
    `${base}/api/v2/incremental/tickets/cursor?${from}&per_page=${PAGE_SIZE}&include=users`,
    z.object({
      tickets: z.array(Ticket),
      users: z.array(User).nullish(),
      after_cursor: z.string().nullish(),
      end_of_stream: z.boolean(),
    }),
  );
  const tickets = list.tickets.filter((ticket) => ticket.status !== "deleted");
  const requesters = new Set(tickets.map((ticket) => ticket.requester_id));
  const items: Imported[] = [
    ...(list.users ?? []).filter((user) => requesters.has(user.id)).map(contactItem),
    ...tickets.map(
      (ticket): Imported => ({
        kind: "conversation",
        sourceId: String(ticket.id),
        contactSourceId: ticket.requester_id == null ? null : String(ticket.requester_id),
        participantSourceIds: [],
        subject: ticket.subject ?? null,
        labels: ticket.tags ?? [],
        startedAt: new Date(ticket.created_at),
        endedAt: ENDED.has(ticket.status) && ticket.updated_at ? new Date(ticket.updated_at) : null,
      }),
    ),
  ];
  const isListDone = list.end_of_stream || !list.after_cursor;
  const next = {
    ...at,
    list: list.after_cursor ?? null,
    isListDone,
    index: 0,
    log: null,
    hidden: [],
  };
  if (tickets.length > 0)
    return { items, next: { ...next, tickets: tickets.map((t) => String(t.id)) } };
  return { items, next: isListDone ? null : { ...next, tickets: [] } };
}

/**
 * The ticket's comments that are private now, from its audits. The Conversation Log has no event
 * for a comment made private after it was sent.
 */
async function hiddenComments(http: ImportHttp, base: string, ticketId: string) {
  const hidden = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: z.infer<typeof Audits> = await read(
      http,
      `${base}/api/v2/tickets/${ticketId}/audits?page[size]=${PAGE_SIZE}&include_boundary_indicators=true${after(cursor)}`,
      Audits,
    );
    for (const change of page.audits.flatMap((audit) => audit.events)) {
      if (change.type !== "CommentPrivacyChange" || change.comment_id == null) continue;
      if (change.public === true) hidden.delete(String(change.comment_id));
      else hidden.add(String(change.comment_id));
    }
    cursor = page.meta?.has_more ? (page.meta.after_cursor ?? null) : null;
  } while (cursor !== null);
  return [...hidden];
}

/** One page of a ticket's Conversation Log, then the next ticket, then the next list. */
async function ticketsPage(http: ImportHttp, base: string, at: TicketsAt): Promise<SourcePage> {
  if (at.tickets.length === 0) return ticketList(http, base, at);
  const ticketId = at.tickets[at.index] ?? "";
  // Side by side, but one ticket at a time: Zendesk answers 100 Conversation Logs a minute for an
  // account, and this comes close to that.
  const [hidden, log] = await Promise.all([
    at.log === null ? hiddenComments(http, base, ticketId) : at.hidden,
    read(
      http,
      `${base}/api/v2/tickets/${ticketId}/conversation_log?page[size]=${PAGE_SIZE}${after(at.log)}`,
      z.object({ events: z.array(Event), meta: CursorMeta }),
    ),
  ]);
  const hiddenSet = new Set(hidden);
  const items: Imported[] = [];
  for (const event of log.events) {
    const message = messageItem(ticketId, event, hiddenSet);
    if (message) items.push(message);
    for (const file of event.attachments ?? []) {
      if (file.deleted)
        items.push({ kind: "removedFile", sourceId: `${ticketId}/${event.id}/${file.id}` });
    }
  }
  if (log.meta.has_more && log.meta.after_cursor) {
    return { items, next: { ...at, log: log.meta.after_cursor, hidden } };
  }
  const nextTicket = { log: null, hidden: [] };
  if (at.index + 1 < at.tickets.length) {
    return { items, next: { ...at, ...nextTicket, index: at.index + 1 } };
  }
  return { items, next: at.isListDone ? null : { ...at, ...nextTicket, tickets: [], index: 0 } };
}

/** A list read with Zendesk's cursor paging, such as users or macros. */
const UsersPage = z.object({ users: z.array(User), meta: CursorMeta });
const Users = UsersPage.transform(({ users, meta }) => ({ rows: users, meta }));
const Agents = UsersPage.extend({ meta: CursorMeta.optional() }).transform(({ users, meta }) => ({
  rows: users,
  meta: meta ?? { has_more: false },
}));
const Macros = z
  .object({ macros: z.array(Macro), meta: CursorMeta })
  .transform(({ macros, meta }) => ({ rows: macros, meta }));

async function cursorPage<Row>(
  http: ImportHttp,
  url: string,
  schema: z.ZodType<{ rows: Row[]; meta: z.infer<typeof CursorMeta> }>,
  cursor: string | null,
) {
  const page = await read(http, `${url}&page[size]=${PAGE_SIZE}${after(cursor)}`, schema);
  return { rows: page.rows, next: page.meta.has_more ? (page.meta.after_cursor ?? null) : null };
}

const firstOf = (stage: Stage | null): SourceCursor | null =>
  stage === null
    ? null
    : stage === "conversations"
      ? { stage, list: null, isListDone: false, tickets: [], index: 0, log: null, hidden: [] }
      : { stage, after: null };

async function stagePage(
  http: ImportHttp,
  base: string,
  stage: Exclude<Stage, "conversations" | "helpCenter">,
  cursor: string | null,
): Promise<{ items: Imported[]; after: string | null }> {
  if (stage === "contacts") {
    const page = await cursorPage(http, `${base}/api/v2/users?role=end-user`, Users, cursor);
    return { items: page.rows.map(contactItem), after: page.next };
  }
  if (stage === "savedReplies") {
    const page = await cursorPage(http, `${base}/api/v2/macros?active=true`, Macros, cursor);
    return { items: page.rows.flatMap((macro) => savedReplyItem(macro) ?? []), after: page.next };
  }
  // The most used tags come first.
  const tags = await read(
    http,
    `${base}/api/v2/tags?page[size]=${PAGE_SIZE}`,
    z.object({ tags: z.array(z.object({ name: z.string() })) }),
  );
  return { items: tags.tags.map(({ name }) => ({ kind: "label", name })), after: null };
}

/**
 * Zendesk Support's API, with an admin's API token: end users, every ticket from the incremental
 * export with its Conversation Log (comments, notes, files and Messaging transcripts), tags as
 * labels, macros as saved replies, and the help center. Messaging chats that never became a ticket,
 * and Classic Chat, are not reachable with a Support token.
 */
export const zendeskSource: ImportSource<ZendeskCredential> = {
  credential: ZendeskCredential,
  account: (credential) => credential.subdomain,
  api: (credential) => ({
    origin: origin(credential),
    headers: { authorization: basicAuth(`${credential.email}/token`, credential.token) },
  }),
  async check(credential, http) {
    const base = origin(credential);
    const agents = await roster(async (cursor: string | null) => {
      const { rows, next } = await cursorPage(
        http,
        `${base}/api/v2/users?role[]=agent&role[]=admin`,
        Agents,
        cursor,
      );
      return { items: rows, next };
    });
    const endUsers = await read(
      http,
      `${base}/api/v2/users?role=end-user&page[size]=${PAGE_SIZE}`,
      z.object({ users: z.array(User) }),
    );
    const people = await read(http, `${base}/api/v2/users/count?role=end-user`, Count);
    const tickets = await read(http, `${base}/api/v2/tickets/count`, Count);
    const help = await checkZendeskHelp(http, base, credential.subdomain);
    return {
      counts: {
        contacts: people.count.value,
        conversations: tickets.count.value,
        ...(help !== null && { helpCenter: help.articles }),
      },
      ...(help !== null && { helpCenter: help.helpCenter }),
      sampleAppUserIds: endUsers.users
        .flatMap((user) => user.external_id ?? [])
        .slice(0, SAMPLE_IDS),
      teammates: agents.map((user) => ({
        sourceId: String(user.id),
        name: user.name || (user.email ?? ""),
        email: user.email ?? null,
      })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const base = origin(credential);
    const wants = (stage: Stage) => bring.has(stage);
    const stage = cursor === null ? nextStage(STAGES, null, wants) : StageOf.parse(cursor.stage);
    if (stage === null) return { items: [], next: null };
    if (stage === "helpCenter") {
      const at = cursor === null ? null : HelpAt.parse(cursor);
      const page = await zendeskHelpPage(http, base, credential.subdomain, at);
      return { ...page, next: page.next ?? firstOf(nextStage(STAGES, stage, wants)) };
    }
    if (stage === "conversations") {
      return ticketsPage(http, base, TicketsAt.parse(cursor ?? firstOf(stage)));
    }
    const at = typeof cursor?.after === "string" ? cursor.after : null;
    const page = await stagePage(http, base, stage, at);
    const next =
      page.after !== null ? { stage, after: page.after } : firstOf(nextStage(STAGES, stage, wants));
    return { items: page.items, next };
  },
};
