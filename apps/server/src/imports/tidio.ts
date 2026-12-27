import { z } from "@hono/zod-openapi";
import { readAs, roster } from "./read.ts";
import { type Imported, type ImportHttp, type ImportSource, PAGE_MESSAGES_MAX } from "./source.ts";

const API = "https://api.tidio.com";

const TidioCredential = z.object({
  clientId: z
    .string()
    .trim()
    .regex(/^ci_[\w-]{1,200}$/),
  clientSecret: z
    .string()
    .trim()
    .regex(/^cs_[\w-]{1,200}$/),
});
type TidioCredential = z.infer<typeof TidioCredential>;

const Meta = z.object({ cursor: z.string().nullish() });
const Contact = z.object({
  id: z.string(),
  distinct_id: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  country: z.string().nullish(),
  created_at: z.string().nullish(),
  properties: z.array(z.object({ name: z.string(), value: z.string() })).nullish(),
});
const Contacts = z.object({ contacts: z.array(Contact), meta: Meta });
const Message = z.object({
  id: z.string(),
  author_type: z.enum(["operator", "contact", "bot"]),
  author_id: z.string().nullish(),
  message: z.string().nullish(),
  created_at: z.string(),
});
const Messages = z.object({ messages: z.array(Message), meta: Meta });
const Operators = z.object({
  meta: Meta.nullish(),
  operators: z.array(z.object({ id: z.string(), name: z.string().nullish(), email: z.string() })),
});

const read = <T extends z.ZodType>(http: ImportHttp, path: string, schema: T) =>
  readAs(http, `${API}${path}`, schema, "Tidio");

const withCursor = (path: string, cursor: string | null) =>
  cursor === null ? path : `${path}?cursor=${encodeURIComponent(cursor)}`;

function contactItem(contact: z.infer<typeof Contact>): Imported {
  const name = [contact.first_name, contact.last_name].filter(Boolean).join(" ");
  const attributes: Record<string, string> = {};
  if (contact.phone) attributes.phone = contact.phone;
  if (contact.country) attributes.country = contact.country;
  for (const property of contact.properties ?? []) attributes[property.name] = property.value;
  return {
    kind: "contact",
    sourceId: contact.id,
    email: contact.email || null,
    name: name || null,
    appUserId: contact.distinct_id || null,
    attributes,
    createdAt: contact.created_at ? new Date(contact.created_at) : null,
  };
}

const SIDES = { contact: "visitor", operator: "teammate", bot: "bot" } as const;

function messageItem(contactId: string, message: z.infer<typeof Message>): Imported {
  const createdAt = new Date(message.created_at);
  return {
    kind: "message",
    sourceId: message.id,
    conversationSourceId: contactId,
    position: createdAt.getTime(),
    side: SIDES[message.author_type],
    authorName: null,
    teammateSourceId: message.author_type === "operator" ? (message.author_id ?? null) : null,
    body: { text: message.message ?? "" },
    note: false,
    createdAt,
    files: [],
  };
}

const ContactsAt = z.object({ stage: z.literal("contacts"), list: z.string().nullable() });
const MessagesAt = z.object({
  stage: z.literal("messages"),
  /** The contact list's next page, read after these contacts. */
  list: z.string().nullable(),
  ids: z.array(z.string()),
  index: z.number().int().min(0),
  messages: z.string().nullable(),
  skip: z.number().int().min(0),
});
type MessagesAt = z.infer<typeof MessagesAt>;

async function contactsPage(http: ImportHttp, list: string | null, withMessages: boolean) {
  const page = await read(http, withCursor("/contacts", list), Contacts);
  const after = page.meta.cursor ?? null;
  const ids = page.contacts.map((contact) => contact.id);
  const next =
    withMessages && ids.length > 0
      ? { stage: "messages", list: after, ids, index: 0, messages: null, skip: 0 }
      : after === null
        ? null
        : { stage: "contacts", list: after };
  return { items: page.contacts.map(contactItem), next };
}

/**
 * One contact's history, the only thread Tidio's API gives. A page of it longer than
 * PAGE_MESSAGES_MAX is read again with `skip`.
 */
async function messagesPage(http: ImportHttp, at: MessagesAt) {
  const contactId = at.ids[at.index] ?? "";
  const page = await read(
    http,
    withCursor(`/contacts/${encodeURIComponent(contactId)}/messages`, at.messages),
    Messages,
  );
  const sorted = page.messages.toSorted(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );
  const slice = sorted.slice(at.skip, at.skip + PAGE_MESSAGES_MAX);
  const first = slice[0];
  const items: Imported[] =
    first !== undefined && at.messages === null && at.skip === 0
      ? [
          {
            kind: "conversation",
            sourceId: contactId,
            contactSourceId: contactId,
            participantSourceIds: [],
            subject: null,
            labels: [],
            startedAt: new Date(first.created_at),
            endedAt: null,
          },
        ]
      : [];
  items.push(...slice.map((message) => messageItem(contactId, message)));
  const after = page.meta.cursor ?? null;
  const next =
    at.skip + PAGE_MESSAGES_MAX < sorted.length
      ? { ...at, skip: at.skip + PAGE_MESSAGES_MAX }
      : after !== null
        ? { ...at, messages: after, skip: 0 }
        : at.index + 1 < at.ids.length
          ? { ...at, index: at.index + 1, messages: null, skip: 0 }
          : at.list === null
            ? null
            : { stage: "contacts", list: at.list };
  return { items, next };
}

/**
 * Tidio's OpenAPI, on the Plus and Premium plans: contacts with their distinct ID, and each
 * contact's message history from the contact messages endpoint, as one conversation per contact.
 * The API has no threads, notes, files, tags, saved replies or hours.
 */
export const tidioSource: ImportSource<TidioCredential> = {
  credential: TidioCredential,
  account: (credential) => credential.clientId,
  api: (credential) => ({
    origin: API,
    headers: {
      "x-tidio-openapi-client-id": credential.clientId,
      "x-tidio-openapi-client-secret": credential.clientSecret,
      accept: "application/json; version=1",
    },
  }),
  async check(_credential, http) {
    const operators = await roster(async (cursor: string | null) => {
      const page = await read(http, withCursor("/operators", cursor), Operators);
      return { items: page.operators, next: page.meta?.cursor ?? null };
    });
    const contacts = await read(http, "/contacts", Contacts);
    return {
      counts: {
        contacts: contacts.meta.cursor == null ? contacts.contacts.length : null,
        conversations: null,
      },
      sampleAppUserIds: contacts.contacts.flatMap((one) => one.distinct_id || []).slice(0, 3),
      teammates: operators.map((operator) => ({
        sourceId: operator.id,
        name: operator.name || operator.email,
        email: operator.email,
      })),
    };
  },
  async page({ cursor, bring, http }) {
    const withMessages = bring.has("conversations");
    if (!withMessages && !bring.has("contacts")) return { items: [], next: null };
    if (cursor === null) return contactsPage(http, null, withMessages);
    if (cursor.stage === "contacts") {
      return contactsPage(http, ContactsAt.parse(cursor).list, withMessages);
    }
    return messagesPage(http, MessagesAt.parse(cursor));
  },
};
