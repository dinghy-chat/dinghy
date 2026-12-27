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

const LIMIT = 100;
const SAMPLE_IDS = 3;

const GorgiasCredential = z.object({
  domain: subdomainOf("gorgias.com"),
  email: z.email().trim().max(320),
  apiKey: z.string().trim().min(1).max(200),
});
type GorgiasCredential = z.infer<typeof GorgiasCredential>;

const origin = (credential: GorgiasCredential) => `https://${credential.domain}.gorgias.com`;

/** Gorgias writes times without a zone. They are UTC. */
const utc = (time: string) => new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(time) ? time : `${time}Z`);

const Person = z.object({
  id: z.number(),
  email: z.string().nullish(),
  name: z.string().nullish(),
});

const Customer = Person.extend({
  external_id: z.string().nullish(),
  created_datetime: z.string().nullish(),
});
type Customer = z.infer<typeof Customer>;

const User = Person.extend({ role: z.object({ name: z.string() }).nullish() });

const Ticket = z.object({
  id: z.number(),
  subject: z.string().nullish(),
  customer: Customer.nullish(),
  tags: z.array(z.object({ name: z.string() })).nullish(),
  created_datetime: z.string(),
  closed_datetime: z.string().nullish(),
});
type Ticket = z.infer<typeof Ticket>;

const Message = z.object({
  id: z.number(),
  channel: z.string().nullish(),
  via: z.string().nullish(),
  from_agent: z.boolean(),
  public: z.boolean().nullish(),
  rule_id: z.number().nullish(),
  sender: Person.nullish(),
  body_text: z.string().nullish(),
  body_html: z.string().nullish(),
  stripped_html: z.string().nullish(),
  attachments: z.array(z.object({ url: z.string(), name: z.string().nullish() })).nullish(),
  created_datetime: z.string(),
});
type Message = z.infer<typeof Message>;

const Macro = z.object({
  name: z.string(),
  actions: z
    .array(
      z.object({
        name: z.string(),
        arguments: z
          .object({ body_text: z.string().nullish(), body_html: z.string().nullish() })
          .nullish(),
      }),
    )
    .nullish(),
});

/** Ways a message comes from Gorgias itself rather than a teammate, such as a rule's reply. */
const AUTOMATED_VIA = new Set(["rule", "self_service"]);
const NOTE_CHANNEL = "internal-note";

/**
 * A list, which Gorgias documents both as `{ data, meta }` with a cursor and as a bare array. A bare
 * array has no cursor, so it is the last page.
 */
const listOf = <T extends z.ZodType>(item: T) =>
  z.union([
    z.array(item).transform((data) => ({ data, next: null as string | null })),
    z
      .object({
        data: z.array(item),
        meta: z.object({ next_cursor: z.string().nullish() }).nullish(),
      })
      .transform(({ data, meta }) => ({ data, next: meta?.next_cursor ?? null })),
  ]);

async function list<T extends z.ZodType>(
  http: ImportHttp,
  url: string,
  item: T,
  cursor: string | null,
) {
  const at = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
  return readAs(http, `${url}${at}`, listOf(item), "Gorgias");
}

const STAGES = ["contacts", "labels", "savedReplies", "conversations"] as const;
type Stage = (typeof STAGES)[number];

const TicketsAt = z.object({
  stage: z.literal("conversations"),
  /** The bots' user IDs, read once, since a message names its sender but not their role. */
  bots: z.array(z.string()).nullable(),
  list: z.string().nullable(),
  tickets: z.array(z.string()),
  index: z.number().int().min(0),
  messages: z.string().nullable(),
});
type TicketsAt = z.infer<typeof TicketsAt>;

function contactItem(customer: Customer): Imported {
  return {
    kind: "contact",
    sourceId: String(customer.id),
    email: customer.email ?? null,
    name: customer.name ?? null,
    appUserId: customer.external_id === undefined ? UNKNOWN : customer.external_id,
    attributes: {},
    createdAt: customer.created_datetime ? utc(customer.created_datetime) : null,
  };
}

function ticketItems(ticket: Ticket): Imported[] {
  const customer = ticket.customer;
  return [
    ...(customer ? [contactItem(customer)] : []),
    {
      kind: "conversation",
      sourceId: String(ticket.id),
      contactSourceId: customer ? String(customer.id) : null,
      participantSourceIds: [],
      subject: ticket.subject ?? null,
      labels: (ticket.tags ?? []).map((tag) => tag.name),
      startedAt: utc(ticket.created_datetime),
      endedAt: ticket.closed_datetime ? utc(ticket.closed_datetime) : null,
    },
  ];
}

function messageItem(ticketId: string, message: Message, bots: ReadonlySet<string>): Imported {
  const sourceId = `${ticketId}/${message.id}`;
  const createdAt = utc(message.created_datetime);
  const senderId = message.sender ? String(message.sender.id) : null;
  const isBot =
    AUTOMATED_VIA.has(message.via ?? "") ||
    message.rule_id != null ||
    (senderId !== null && bots.has(senderId));
  const side = !message.from_agent ? "visitor" : isBot ? "bot" : "teammate";
  const html = message.stripped_html || message.body_html;
  return {
    kind: "message",
    sourceId,
    conversationSourceId: ticketId,
    position: createdAt.getTime(),
    side,
    authorName: message.sender?.name ?? null,
    teammateSourceId: side === "teammate" ? senderId : null,
    body: html ? { html } : { text: message.body_text ?? "" },
    note: message.channel === NOTE_CHANNEL || message.public !== true,
    createdAt,
    files: (message.attachments ?? []).map((file, index) => ({
      sourceId: `${sourceId}/${index}`,
      name: file.name ?? new URL(file.url).pathname.split("/").pop() ?? "file",
      url: file.url,
    })),
  };
}

function savedReplyItem(macro: z.infer<typeof Macro>): Imported | null {
  const response = macro.actions?.find((action) => action.name === "setResponseText")?.arguments;
  const text = response?.body_text || htmlText(response?.body_html ?? "");
  return text.trim() === "" ? null : { kind: "savedReply", shortcut: shortcutOf(macro.name), text };
}

const allUsers = (http: ImportHttp, url: string) =>
  roster(async (cursor: string | null) => {
    const { data, next } = await list(http, url, User, cursor);
    return { items: data, next };
  });

async function ticketsPage(http: ImportHttp, base: string, at: TicketsAt): Promise<SourcePage> {
  if (at.bots === null) {
    const bots = await allUsers(http, `${base}/api/users?roles=bot&limit=${LIMIT}`);
    return { items: [], next: { ...at, bots: bots.map((bot) => String(bot.id)) } };
  }
  if (at.tickets.length === 0) {
    const tickets = await list(
      http,
      `${base}/api/tickets?limit=${LIMIT}&order_by=created_datetime:asc`,
      Ticket,
      at.list,
    );
    const next = {
      ...at,
      list: tickets.next,
      index: 0,
      messages: null,
    };
    const ids = tickets.data.map((ticket) => String(ticket.id));
    const items = tickets.data.flatMap(ticketItems);
    if (ids.length > 0) return { items, next: { ...next, tickets: ids } };
    return { items, next: next.list === null ? null : next };
  }
  const ticketId = at.tickets[at.index] ?? "";
  const page = await list(
    http,
    `${base}/api/messages?ticket_id=${ticketId}&limit=${LIMIT}&order_by=created_datetime:asc`,
    Message,
    at.messages,
  );
  const bots = new Set(at.bots);
  const items = page.data.map((message) => messageItem(ticketId, message, bots));
  if (page.next !== null) return { items, next: { ...at, messages: page.next } };
  if (at.index + 1 < at.tickets.length) {
    return { items, next: { ...at, index: at.index + 1, messages: null } };
  }
  return {
    items,
    next: at.list === null ? null : { ...at, tickets: [], index: 0, messages: null },
  };
}

async function stagePage(
  http: ImportHttp,
  base: string,
  stage: Exclude<Stage, "conversations">,
  cursor: string | null,
): Promise<{ items: Imported[]; after: string | null }> {
  if (stage === "contacts") {
    const page = await list(
      http,
      `${base}/api/customers?limit=${LIMIT}&order_by=created_datetime:asc`,
      Customer,
      cursor,
    );
    return { items: page.data.map(contactItem), after: page.next };
  }
  if (stage === "savedReplies") {
    const page = await list(http, `${base}/api/macros?limit=${LIMIT}`, Macro, cursor);
    return { items: page.data.flatMap((macro) => savedReplyItem(macro) ?? []), after: page.next };
  }
  // The most used tags come first.
  const tags = await list(
    http,
    `${base}/api/tags?limit=${LIMIT}&order_by=usage:desc,name:desc`,
    z.object({ name: z.string() }),
    null,
  );
  return { items: tags.data.map(({ name }) => ({ kind: "label", name })), after: null };
}

const firstOf = (stage: Stage | null): SourceCursor | null =>
  stage === null
    ? null
    : stage === "conversations"
      ? { stage, bots: null, list: null, tickets: [], index: 0, messages: null }
      : { stage, after: null };

/**
 * Gorgias's REST API, with an account's email and API key: customers, tickets with their messages,
 * internal notes and files, tags as labels and macros as saved replies. Gorgias has no read for
 * business hours.
 */
export const gorgiasSource: ImportSource<GorgiasCredential> = {
  credential: GorgiasCredential,
  account: (credential) => credential.domain,
  api: (credential) => ({
    origin: origin(credential),
    headers: { authorization: basicAuth(credential.email, credential.apiKey) },
  }),
  async check(credential, http) {
    const base = origin(credential);
    const users = await allUsers(http, `${base}/api/users?limit=${LIMIT}`);
    const customers = await list(
      http,
      `${base}/api/customers?limit=${LIMIT}&order_by=created_datetime:asc`,
      Customer,
      null,
    );
    return {
      counts: {
        contacts: customers.next === null ? customers.data.length : null,
        conversations: null,
      },
      sampleAppUserIds: customers.data
        .flatMap((customer) => customer.external_id || [])
        .slice(0, SAMPLE_IDS),
      teammates: users
        .filter((user) => user.role?.name !== "bot")
        .map((user) => ({
          sourceId: String(user.id),
          name: user.name || (user.email ?? ""),
          email: user.email ?? null,
        })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    const base = origin(credential);
    const wants = (stage: Stage) => bring.has(stage);
    const stage =
      cursor === null ? nextStage(STAGES, null, wants) : z.enum(STAGES).parse(cursor.stage);
    if (stage === null) return { items: [], next: null };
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
