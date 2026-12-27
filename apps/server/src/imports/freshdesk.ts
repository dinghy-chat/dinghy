import { z } from "@hono/zod-openapi";
import { htmlText } from "../inbound-email.ts";
import { basicAuth, nextStage, readAs, roster, shortcutOf, subdomainOf } from "./read.ts";
import {
  type Imported,
  type ImportHttp,
  type ImportSource,
  type SourcePage,
  UNKNOWN,
} from "./source.ts";
import type { SourceCursor } from "./types.ts";

const PER_PAGE = 100;
/** Freshdesk lists at most 300 pages of tickets for one filter, so a window ends there. */
const TICKET_PAGES_MAX = 300;
/** Before any ticket, so the first window holds them all. */
const FIRST_UPDATE = "2000-01-01T00:00:00Z";
const SAMPLE_IDS = 3;
/** Ticket statuses that mean the work is done: 4 resolved and 5 closed. */
const ENDED = new Set([4, 5]);
/** A ticket the team sent first, as an outbound email. */
const OUTBOUND_EMAIL = 10;

const FreshdeskCredential = z.object({
  domain: subdomainOf("freshdesk.com"),
  apiKey: z.string().trim().min(1).max(200),
});
type FreshdeskCredential = z.infer<typeof FreshdeskCredential>;

const origin = (credential: FreshdeskCredential) => `https://${credential.domain}.freshdesk.com`;

const Contact = z.object({
  id: z.number(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  unique_external_id: z.string().nullish(),
  created_at: z.string().nullish(),
});
type Contact = z.infer<typeof Contact>;

const Agent = z.object({
  id: z.number(),
  contact: z.object({ name: z.string().nullish(), email: z.string().nullish() }),
});

const Attachment = z.object({ id: z.number(), name: z.string(), attachment_url: z.string() });
type Attachment = z.infer<typeof Attachment>;

const Ticket = z.object({
  id: z.number(),
  subject: z.string().nullish(),
  requester_id: z.number().nullish(),
  requester: z
    .object({ id: z.number(), name: z.string().nullish(), email: z.string().nullish() })
    .nullish(),
  tags: z.array(z.string()).nullish(),
  status: z.number(),
  source: z.number().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
});
type Ticket = z.infer<typeof Ticket>;

const TicketView = Ticket.extend({
  description: z.string().nullish(),
  attachments: z.array(Attachment).nullish(),
});

const Conversation = z.object({
  id: z.number(),
  body: z.string().nullish(),
  body_text: z.string().nullish(),
  incoming: z.boolean(),
  private: z.boolean(),
  user_id: z.number().nullish(),
  created_at: z.string(),
  attachments: z.array(Attachment).nullish(),
});

const read = <T extends z.ZodType>(http: ImportHttp, url: string, schema: T) =>
  readAs(http, url, schema, "Freshdesk");

const STAGES = ["contacts", "savedReplies", "conversations"] as const;
type Stage = (typeof STAGES)[number];

const TicketsAt = z.object({
  stage: z.literal("conversations"),
  since: z.string(),
  page: z.number().int().min(1),
  isListDone: z.boolean(),
  tickets: z.array(z.string()),
  index: z.number().int().min(0),
  /** 0 for the ticket itself, then the page of its conversations. */
  part: z.number().int().min(0),
});
type TicketsAt = z.infer<typeof TicketsAt>;

const SavedRepliesAt = z.object({
  stage: z.literal("savedReplies"),
  folders: z.array(z.string()),
  index: z.number().int().min(0),
});

const filesOf = (sourceId: string, attachments: Attachment[] | null | undefined) =>
  (attachments ?? []).map((file) => ({
    sourceId: `${sourceId}/${file.id}`,
    name: file.name,
    url: file.attachment_url,
  }));

function contactItem(
  contact: Contact,
  appUserId: string | null | typeof UNKNOWN = contact.unique_external_id ?? null,
): Imported {
  return {
    kind: "contact",
    sourceId: String(contact.id),
    email: contact.email ?? null,
    name: contact.name ?? null,
    appUserId,
    attributes: {},
    createdAt: contact.created_at ? new Date(contact.created_at) : null,
  };
}

function ticketItems(ticket: Ticket, withLabels: boolean): Imported[] {
  const requester = ticket.requester;
  const labels = ticket.tags ?? [];
  return [
    ...(requester ? [contactItem(requester, UNKNOWN)] : []),
    {
      kind: "conversation",
      sourceId: String(ticket.id),
      contactSourceId: ticket.requester_id == null ? null : String(ticket.requester_id),
      participantSourceIds: [],
      subject: ticket.subject ?? null,
      labels,
      startedAt: new Date(ticket.created_at),
      endedAt: ENDED.has(ticket.status) ? new Date(ticket.updated_at) : null,
    },
    ...(withLabels ? labels.map((name): Imported => ({ kind: "label", name })) : []),
  ];
}

/** The ticket's description, its first message, from the requester or the team. */
async function descriptionPage(http: ImportHttp, base: string, ticketId: string) {
  const ticket = await read(http, `${base}/api/v2/tickets/${ticketId}`, TicketView);
  const sourceId = `${ticketId}/description`;
  const createdAt = new Date(ticket.created_at);
  const isOutbound = ticket.source === OUTBOUND_EMAIL;
  const item: Imported = {
    kind: "message",
    sourceId,
    conversationSourceId: ticketId,
    position: createdAt.getTime(),
    side: isOutbound ? "teammate" : "visitor",
    authorName: null,
    teammateSourceId: null,
    body: { html: ticket.description ?? "" },
    note: false,
    createdAt,
    files: filesOf(sourceId, ticket.attachments),
  };
  return [item];
}

async function conversationsPage(http: ImportHttp, base: string, ticketId: string, page: number) {
  const list = await read(
    http,
    `${base}/api/v2/tickets/${ticketId}/conversations?per_page=${PER_PAGE}&page=${page}`,
    z.array(Conversation),
  );
  const items = list.map((entry): Imported => {
    const sourceId = `${ticketId}/${entry.id}`;
    const createdAt = new Date(entry.created_at);
    const isTeam = !entry.incoming || entry.private;
    return {
      kind: "message",
      sourceId,
      conversationSourceId: ticketId,
      position: createdAt.getTime(),
      side: isTeam ? "teammate" : "visitor",
      authorName: null,
      teammateSourceId: isTeam && entry.user_id != null ? String(entry.user_id) : null,
      body: entry.body ? { html: entry.body } : { text: entry.body_text ?? "" },
      note: entry.private,
      createdAt,
      files: filesOf(sourceId, entry.attachments),
    };
  });
  return { items, isFull: list.length === PER_PAGE };
}

/**
 * A list of tickets by update time. A window holds TICKET_PAGES_MAX pages, and the next one starts
 * at the last ticket's update, so an account of any size comes in. A ticket on the edge of two
 * windows comes twice, and the writer keeps one.
 */
async function ticketList(http: ImportHttp, base: string, at: TicketsAt, withLabels: boolean) {
  const list = await read(
    http,
    `${base}/api/v2/tickets?updated_since=${encodeURIComponent(at.since)}&order_by=updated_at&order_type=asc&include=requester&per_page=${PER_PAGE}&page=${at.page}`,
    z.array(Ticket),
  );
  const items = list.flatMap((ticket) => ticketItems(ticket, withLabels));
  const last = list.at(-1);
  const isFull = list.length === PER_PAGE && last !== undefined;
  const after: TicketsAt | null = !isFull
    ? null
    : at.page < TICKET_PAGES_MAX
      ? { ...at, page: at.page + 1, tickets: [] }
      : { ...at, since: last.updated_at, page: 1, tickets: [] };
  return { items, tickets: list.map((ticket) => String(ticket.id)), after };
}

/** One step of the tickets: a list, a ticket's description, or a page of its conversations. */
async function ticketsPage(
  http: ImportHttp,
  base: string,
  at: TicketsAt,
  bring: { messages: boolean; labels: boolean },
): Promise<SourcePage> {
  if (at.tickets.length === 0 || !bring.messages) {
    const list = await ticketList(http, base, at, bring.labels);
    if (!bring.messages) {
      return { items: list.items.filter((item) => item.kind === "label"), next: list.after };
    }
    if (list.tickets.length === 0) return { items: list.items, next: list.after };
    // The list after this one waits in `since` and `page` until these tickets are read.
    const next = list.after ?? { ...at, isListDone: true };
    return { items: list.items, next: { ...next, tickets: list.tickets, index: 0, part: 0 } };
  }
  const ticketId = at.tickets[at.index] ?? "";
  if (at.part === 0) {
    return { items: await descriptionPage(http, base, ticketId), next: { ...at, part: 1 } };
  }
  const page = await conversationsPage(http, base, ticketId, at.part);
  if (page.isFull) return { items: page.items, next: { ...at, part: at.part + 1 } };
  if (at.index + 1 < at.tickets.length) {
    return { items: page.items, next: { ...at, index: at.index + 1, part: 0 } };
  }
  return {
    items: page.items,
    next: at.isListDone ? null : { ...at, tickets: [], index: 0, part: 0 },
  };
}

async function savedRepliesPage(http: ImportHttp, base: string, cursor: SourceCursor | null) {
  if (cursor?.folders === undefined) {
    const folders = await read(
      http,
      `${base}/api/v2/canned_response_folders`,
      z.array(z.object({ id: z.number() })),
    );
    const ids = folders.map((folder) => String(folder.id));
    return {
      items: [],
      next: ids.length === 0 ? null : { stage: "savedReplies", folders: ids, index: 0 },
    };
  }
  const at = SavedRepliesAt.parse(cursor);
  const responses = await read(
    http,
    `${base}/api/v2/canned_response_folders/${at.folders[at.index] ?? ""}/responses`,
    z.array(
      z.object({
        title: z.string(),
        content: z.string().nullish(),
        content_html: z.string().nullish(),
      }),
    ),
  );
  const items = responses.map(
    (response): Imported => ({
      kind: "savedReply",
      shortcut: shortcutOf(response.title),
      text: response.content ?? htmlText(response.content_html ?? ""),
    }),
  );
  const isLast = at.index + 1 >= at.folders.length;
  return { items, next: isLast ? null : { ...at, index: at.index + 1 } };
}

async function contactsPage(http: ImportHttp, base: string, page: number) {
  const contacts = await read(
    http,
    `${base}/api/v2/contacts?per_page=${PER_PAGE}&page=${page}`,
    z.array(Contact),
  );
  const next = contacts.length === PER_PAGE ? { stage: "contacts", page: page + 1 } : null;
  return { items: contacts.map((contact) => contactItem(contact)), next };
}

const firstOf = (stage: Stage | null): SourceCursor | null =>
  stage === null
    ? null
    : stage === "conversations"
      ? { stage, since: FIRST_UPDATE, page: 1, isListDone: false, tickets: [], index: 0, part: 0 }
      : { stage };

/**
 * Freshdesk's API, with an agent's API key: contacts, tickets with their description and
 * conversations (replies, notes and files), tags as labels and canned responses as saved replies.
 * Freshdesk does not mark a bot's reply, so it comes in as a teammate's.
 */
export const freshdeskSource: ImportSource<FreshdeskCredential> = {
  credential: FreshdeskCredential,
  account: (credential) => credential.domain,
  api: (credential) => ({
    origin: origin(credential),
    headers: { authorization: basicAuth(credential.apiKey, "X") },
  }),
  async check(credential, http) {
    const base = origin(credential);
    const agents = await roster(async (at: number | null) => {
      const page = at ?? 1;
      const items = await read(
        http,
        `${base}/api/v2/agents?per_page=${PER_PAGE}${page === 1 ? "" : `&page=${page}`}`,
        z.array(Agent),
      );
      return { items, next: items.length === PER_PAGE ? page + 1 : null };
    });
    const contacts = await read(
      http,
      `${base}/api/v2/contacts?per_page=${PER_PAGE}&page=1`,
      z.array(Contact),
    );
    const folders = await read(
      http,
      `${base}/api/v2/canned_response_folders`,
      z.array(z.object({ responses_count: z.number().nullish() })),
    );
    return {
      counts: {
        contacts: contacts.length < PER_PAGE ? contacts.length : null,
        conversations: null,
        savedReplies: folders.reduce((sum, folder) => sum + (folder.responses_count ?? 0), 0),
      },
      sampleAppUserIds: contacts
        .flatMap((one) => one.unique_external_id ?? [])
        .slice(0, SAMPLE_IDS),
      teammates: agents.map((agent) => ({
        sourceId: String(agent.id),
        name: agent.contact.name || (agent.contact.email ?? ""),
        email: agent.contact.email ?? null,
      })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const base = origin(credential);
    const wants = (stage: Stage) =>
      stage === "conversations"
        ? bring.has("conversations") || bring.has("labels")
        : bring.has(stage);
    const stage =
      cursor === null ? nextStage(STAGES, null, wants) : z.enum(STAGES).parse(cursor.stage);
    const page =
      stage === null
        ? { items: [], next: null }
        : stage === "contacts"
          ? await contactsPage(http, base, Number(cursor?.page ?? 1))
          : stage === "savedReplies"
            ? await savedRepliesPage(http, base, cursor)
            : await ticketsPage(http, base, TicketsAt.parse(cursor ?? firstOf(stage)), {
                messages: bring.has("conversations"),
                labels: bring.has("labels"),
              });
    if (page.next !== null || stage === null) return page;
    return { items: page.items, next: firstOf(nextStage(STAGES, stage, wants)) };
  },
};
