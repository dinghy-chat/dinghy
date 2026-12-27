import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { SESSION, SESSION_OR_KEY } from "./api-security.ts";
import type { App } from "./app.ts";
import { ConditionSchema, conversationCount, hasChatted, toSql } from "./conditions.ts";
import { upsertContactAndRecheck } from "./contact-checks.ts";
import { CHAT_KINDS, conversation, outboundMessage, visitor, welcomeLink } from "./db/schema.ts";
import { type Database, readSlowly, type Transaction, withWorkspace } from "./db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  INVALID,
  KEY_LIMITED,
  MEMBER_ERRORS,
  MEMBER_WRITE_ERRORS,
  NOT_FOUND,
  okContent,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { listImportedContacts } from "./imports/history.ts";
import { deleteMatchedImported } from "./imports/index.ts";
import type { FounderPicture } from "./inbox.ts";
import { ContactFields, UserId, VisitorEmail } from "./inputs.ts";
import {
  forgetVisitor,
  PageContextSchema,
  StoredPageContextSchema,
  visitorPages,
} from "./journey.ts";
import { type Live, OPERATORS } from "./live.ts";
import { WORKSPACE_PREFIX as PREFIX, workspaceParams } from "./member.ts";
import { containing, isChat, previewBody } from "./messages.ts";
import { deleteConversations } from "./moderation.ts";
import { beforeCursor, cursorTime, TimeCursor } from "./pages.ts";
import type { VisitorPresence } from "./presence.ts";
import { allowed } from "./team.ts";
import { isEmailOnly } from "./visitor-email.ts";

/** The attribute a host site signs for a person's company, which the list shows. */
const COMPANY_ATTRIBUTE = "company";
const PAGE_SIZE_MAX = 100;
/** Rows read for each part of a CSV export, so a large export never holds them all at once. */
const EXPORT_BATCH = 500;
const NOTE_MAX = 5000;

const SIGNED_IN = failure("signed_in", "The host site sets this person's name and email.");
const EMAIL_ONLY = failure(
  "email_only",
  "This person writes by email, so replies go to the address they write from.",
);

const contactParams = workspaceParams.extend({ visitorId: z.uuid() });

const ContactSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    userId: z.string().nullable(),
    // The host site signed who this is, so the name and email are read-only here.
    signedIn: z.boolean(),
    // They write to the support address, and replies go back there, so the email is read-only.
    emailOnly: z.boolean(),
    // The signed `company` attribute, when it is text.
    company: z.string().nullable(),
    // ISO 3166-1 alpha-2, from the widget's last beat.
    country: z.string().nullable(),
    // IANA, from the browser's last beat.
    timeZone: z.string().nullable(),
    device: z.string().nullable(),
    lastPage: z.string().nullable(),
    lastSeenAt: z.string().nullable(),
    // When the visitor first came: the first seen.
    createdAt: z.string(),
    conversationCount: z.number().int(),
    blocked: z.boolean(),
    // Only the founder of Dinghy Cloud has one, in a new workspace's welcome chat.
    pictureUrl: z.string().nullable(),
  })
  .openapi("Contact");

const ContactConversationSchema = z.object({
  id: z.string(),
  status: z.enum(["open", "closed"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  // The newest message's text, or a file's name. Null for an image, and for a removed file.
  lastBody: z.string().nullable(),
  // The newest message's kind. Null with no message.
  lastKind: z.enum(CHAT_KINDS).nullable(),
  // Messages people wrote, not counting deleted ones.
  messageCount: z.number().int(),
  assigneeName: z.string().nullable(),
  // The member or API key that wrote the newest close. Null while open, or when the visitor
  // closed it.
  closedBy: z.string().nullable(),
  // From the start to the first reply from a member or an API key. Null with no reply.
  firstReplySeconds: z.number().int().nullable(),
});

const ContactDetailSchema = ContactSchema.extend({
  // A widget stream of the visitor's is open now. Null when the server cannot tell.
  online: z.boolean().nullable(),
  attributes: z.record(z.string(), z.unknown()).nullable(),
  pageContext: PageContextSchema.nullable(),
  // Private to the team.
  note: z.string().nullable(),
  conversations: z.array(ContactConversationSchema),
  sameEmail: z
    .array(
      ContactConversationSchema.extend({
        visitorId: z.string(),
        // The host site signed who that visitor is. Otherwise the email was typed in the chat.
        signedIn: z.boolean(),
      }),
    )
    .openapi({
      description:
        "The conversations of the workspace's other visitors with this contact's email, ignoring case, newest activity first. Empty when the contact has no email. The same person may have chatted signed out and signed in, but a typed email proves nothing.",
    }),
  // The newest pages, newest first, at most 20.
  pages: z.array(
    z.object({ path: z.string(), title: z.string().nullable(), viewedAt: z.string() }),
  ),
}).openapi("ContactDetail");

const SORTS = ["lastSeen", "firstSeen"] as const;
type Sort = (typeof SORTS)[number];

/** A page of the contact list, as the route's query and MCP's `list_contacts` share it. */
const ContactPage = z.object({
  q: z.string().trim().max(100).optional().openapi({
    description: "Matches the name, email, company or user ID, ignoring case.",
  }),
  sort: z.enum(SORTS).default("lastSeen"),
  before: TimeCursor.optional().openapi({
    description: "The `next` of the page before.",
  }),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(50),
});

const HAS_CHATTED_TEXT =
  "True by default: only people who have a conversation. False adds the people your server created or sent an outbound message to.";

/** MCP's `list_contacts` arguments. */
export const ContactListQuery = ContactPage.extend({
  hasChatted: z.boolean().default(true).describe(HAS_CHATTED_TEXT),
  filter: ConditionSchema.optional().describe("Only the contacts that match this condition."),
});

/** The route's query: the same, with the condition as JSON text. */
const ContactListParams = ContactPage.extend({
  hasChatted: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true")
    .openapi({ description: HAS_CHATTED_TEXT }),
  filter: z
    .string()
    .max(10_000)
    .transform((text, context) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        context.addIssue("Not JSON");
        return z.NEVER;
      }
    })
    .pipe(ConditionSchema)
    .optional()
    .openapi({
      type: "string",
      description: "Only the contacts that match this condition, as JSON text.",
      example: '{"field":"attributes.plan","op":"eq","value":"pro"}',
    }),
});

const listRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/contacts`,
  security: SESSION,
  summary: "List contacts, newest first",
  request: { params: workspaceParams, query: ContactListParams },
  responses: {
    200: {
      description: "A page of contacts",
      content: {
        "application/json": {
          schema: z.object({
            contacts: z.array(ContactSchema),
            next: z.string().nullable(),
            total: z.number().int().optional().openapi({
              description: "Matching contacts on all pages. Included on the first page.",
            }),
            chattedTotal: z
              .number()
              .int()
              .optional()
              .openapi({ description: "All contacts who chatted. Included on the first page." }),
          }),
        },
      },
    },
    ...MEMBER_ERRORS,
    ...INVALID,
  },
});

const exportRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/contacts/export`,
  security: SESSION,
  summary: "Download all matching contacts as CSV",
  request: {
    params: workspaceParams,
    query: ContactListParams.omit({ before: true, limit: true, sort: true })
      .extend({
        imported: z.literal("true").optional().openapi({
          description:
            "Only imported contacts who have not visited yet. Accepts a name or email search.",
        }),
      })
      .strict()
      .refine((query) => !query.imported || (query.hasChatted && query.filter === undefined)),
  },
  responses: {
    200: { description: "The CSV file", content: { "text/csv": { schema: z.string() } } },
    ...MEMBER_ERRORS,
    ...INVALID,
  },
});

const readRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/contacts/{visitorId}`,
  security: SESSION,
  summary: "Get one contact with their conversations, pages and note",
  description:
    "`sameEmail` holds the conversations of other visitors in the workspace with the same email, ignoring case: often the same person, who chatted signed out before signing in. Nothing is merged, and a visitor never sees them.",
  request: { params: contactParams },
  responses: {
    200: {
      description: "The contact",
      content: { "application/json": { schema: ContactDetailSchema } },
    },
    ...MEMBER_ERRORS,
  },
});

/** One line, as a name is everywhere else. */
const oneLine = z
  .string()
  .trim()
  .max(100)
  .regex(/^[^\p{Cc}]*$/u);

const changeRoute = createRoute({
  method: "patch",
  path: `${PREFIX}/{workspaceId}/contacts/{visitorId}`,
  security: SESSION,
  summary: "Change a contact's note, or a signed-out contact's name and email",
  request: {
    params: contactParams,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            note: z
              .string()
              .max(NOTE_MAX)
              .regex(/^[^\0]*$/)
              .nullable()
              .optional(),
            name: oneLine.nullable().optional(),
            email: VisitorEmail.nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The contact after the change",
      content: { "application/json": { schema: ContactDetailSchema } },
    },
    ...MEMBER_WRITE_ERRORS,
    409: errorAnswer(
      "signed_in: the host site sets this person's name and email. email_only: this person writes by email, so their address cannot change",
    ),
  },
});

const upsertRoute = createRoute({
  method: "put",
  path: `${PREFIX}/{workspaceId}/contacts/by-user/{userId}`,
  security: SESSION_OR_KEY,
  summary: "Create or update a signed-in contact by your user ID, before or after any chat",
  description:
    "Sets the name and email, and merges the attributes key by key. Each write carries its time, from this route or from a host token, and the later write wins for each field and each attribute. A change cancels the person's scheduled outbound messages whose `unless` now matches.",
  request: {
    params: workspaceParams.extend({ userId: UserId }),
    body: { required: true, content: { "application/json": { schema: ContactFields } } },
  },
  responses: {
    ...KEY_LIMITED,
    200: {
      description: "The contact after the change",
      content: { "application/json": { schema: ContactDetailSchema } },
    },
    201: {
      description: "The new contact",
      content: { "application/json": { schema: ContactDetailSchema } },
    },
    ...MEMBER_WRITE_ERRORS,
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: `${PREFIX}/{workspaceId}/contacts/{visitorId}`,
  security: SESSION,
  summary: "Delete a contact with all their conversations, messages and images",
  request: { params: contactParams },
  responses: { 200: { description: "Deleted", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const contactColumns = {
  id: visitor.id,
  name: visitor.name,
  email: visitor.email,
  userId: visitor.userId,
  emailOnly: sql<boolean>`coalesce(${isEmailOnly()}, false)`,
  company: sql<string | null>`"visitor"."attributes"->>${COMPANY_ATTRIBUTE}`,
  country: visitor.country,
  timeZone: visitor.timeZone,
  device: visitor.device,
  lastPage: visitor.lastPage,
  lastSeenAt: visitor.lastSeenAt,
  createdAt: visitor.createdAt,
  blockedAt: visitor.blockedAt,
  conversationCount,
};

interface ContactRow {
  id: string;
  name: string | null;
  email: string | null;
  userId: string | null;
  emailOnly: boolean;
  company: string | null;
  country: string | null;
  timeZone: string | null;
  device: string | null;
  lastPage: string | null;
  lastSeenAt: Date | null;
  createdAt: Date;
  blockedAt: Date | null;
  conversationCount: number;
}

const contactView = ({ blockedAt, lastSeenAt, createdAt, ...row }: ContactRow) => ({
  ...row,
  signedIn: row.userId !== null,
  blocked: blockedAt !== null,
  lastSeenAt: lastSeenAt?.toISOString() ?? null,
  createdAt: createdAt.toISOString(),
});

/** The sort key, which an index of each sort holds in this exact form. */
const sortKey = (sort: Sort) =>
  sort === "lastSeen"
    ? sql`coalesce(${visitor.lastSeenAt}, ${visitor.createdAt})`
    : sql`${visitor.createdAt}`;

const wasSentTo = sql`exists (select 1 from ${outboundMessage} where ${outboundMessage.workspaceId} = ${visitor.workspaceId} and ${outboundMessage.visitorId} = ${visitor.id})`;

type ContactQuery = z.infer<typeof ContactListQuery>;

function contactPage(tx: Transaction, workspaceId: string, options: ContactQuery) {
  const key = sortKey(options.sort);
  const pattern = options.q ? containing(options.q) : null;
  const people = and(eq(visitor.workspaceId, workspaceId), eq(visitor.isTest, false));
  const matches = and(
    options.hasChatted ? hasChatted : or(hasChatted, isNotNull(visitor.userId), wasSentTo),
    options.filter === undefined ? undefined : toSql(options.filter),
    pattern === null
      ? undefined
      : sql`(${visitor.name} ilike ${pattern} or ${visitor.email} ilike ${pattern} or ${visitor.userId} ilike ${pattern} or ${contactColumns.company} ilike ${pattern})`,
  );
  const rows = tx
    .select({
      ...contactColumns,
      emailOnly: contactColumns.emailOnly.as("email_only"),
      company: contactColumns.company.as("company"),
      conversationCount: conversationCount.as("conversation_count"),
      sortedAt: cursorTime(key).as("sorted_at"),
    })
    .from(visitor)
    .where(and(people, matches, beforeCursor(options.before, key, visitor.id)))
    .orderBy(desc(key), desc(visitor.id))
    .limit(options.limit + 1);
  return { rows, people, matches };
}

function contactResults(rows: (ContactRow & { sortedAt: string })[], limit: number) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    contacts: page.map(({ sortedAt: _, ...row }) => contactView(row)),
    next: rows.length > limit && last !== undefined ? `${last.sortedAt},${last.id}` : null,
  };
}

/** MCP and the CSV stream only need the page, without recounting on every batch. */
export async function listContacts(tx: Transaction, workspaceId: string, options: ContactQuery) {
  const { rows } = contactPage(tx, workspaceId, options);
  return contactResults(await rows, options.limit);
}

/** Count before applying the cursor. Keep both counts even if the page is empty. */
async function countedContacts(tx: Transaction, workspaceId: string, options: ContactQuery) {
  const { rows, people, matches } = contactPage(tx, workspaceId, options);
  // Keep the search in WHERE so the trigram indexes can serve it. An unfiltered list needs just one count.
  const allChatted = options.hasChatted && !options.q && !options.filter;
  const totals = tx
    .select({
      total: sql<number>`count(*)::int`.as("total"),
      chattedTotal: (allChatted
        ? sql<number>`count(*)::int`
        : sql<number>`(${tx.select({ count: sql`count(*)::int` }).from(visitor).where(and(people, hasChatted))})`
      ).as("chatted_total"),
    })
    .from(visitor)
    .where(and(people, matches))
    .as("totals");
  const page = rows.as("page");
  const result = await tx
    .select()
    .from(totals)
    .leftJoin(page, sql`true`)
    .orderBy(desc(page.sortedAt), desc(page.id));
  return {
    total: result[0]?.totals.total ?? 0,
    chattedTotal: result[0]?.totals.chattedTotal ?? 0,
    ...contactResults(
      result.flatMap((row) => row.page ?? []),
      options.limit,
    ),
  };
}

// An ISO time in UTC to the millisecond, as a JSON date writes it. A raw statement reads a time as
// Postgres's own text.
const ISO_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type ConversationRow = {
  id: string;
  welcome: boolean;
  status: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  lastBody: string | null;
  lastKind: (typeof CHAT_KINDS)[number] | null;
  messageCount: number;
  assigneeName: string | null;
  closedBy: string | null;
  firstReplySeconds: number | null;
  visitorId: string;
  signedIn: boolean;
};

/**
 * The conversations of the visitors that match a condition on `v`, newest activity first, each
 * with its preview and numbers, in one statement: each lateral reads one conversation's run of the
 * message index.
 */
const visitorConversations = (tx: Transaction, workspaceId: string, visitors: SQL) =>
  tx.execute<ConversationRow>(sql`
    SELECT c.id, c.status, c.welcome, c.visitor_id AS "visitorId", v.user_id IS NOT NULL AS "signedIn",
           to_char(c.created_at AT TIME ZONE 'UTC', ${ISO_FORMAT}) AS "createdAt",
           to_char(c.updated_at AT TIME ZONE 'UTC', ${ISO_FORMAT}) AS "updatedAt",
           newest.body AS "lastBody", newest.kind AS "lastKind",
           stats.message_count AS "messageCount",
           assignee.name AS "assigneeName", closer.name AS "closedBy",
           extract(epoch FROM stats.first_reply_at - c.created_at)::int AS "firstReplySeconds"
    FROM conversation AS c
    JOIN visitor AS v ON v.workspace_id = c.workspace_id AND v.id = c.visitor_id
    LEFT JOIN operator AS assignee ON assignee.id = c.assignee_operator_id
    LEFT JOIN LATERAL (
      SELECT ${previewBody(sql`m.body`, sql`m.metadata`)} AS body, m.kind FROM message AS m
      WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
        AND ${isChat(sql`m.kind`)} AND m.deleted_at IS NULL
      ORDER BY m.seq DESC LIMIT 1
    ) AS newest ON true
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE m.deleted_at IS NULL)::int AS message_count,
             min(m.created_at) FILTER (WHERE m.author_visitor_id IS NULL) AS first_reply_at
      FROM message AS m
      WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
        AND ${isChat(sql`m.kind`)}
    ) AS stats ON true
    LEFT JOIN LATERAL (
      SELECT coalesce(o.name, k.name) AS name FROM message AS m
      LEFT JOIN operator AS o ON o.id = m.author_operator_id
      LEFT JOIN api_key AS k ON k.workspace_id = m.workspace_id AND k.id = m.author_api_key_id
      WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id AND m.kind = 'closed'
      ORDER BY m.seq DESC LIMIT 1
    ) AS closer ON c.status = 'closed'
    WHERE c.workspace_id = ${workspaceId} AND ${visitors}
    ORDER BY c.updated_at DESC`);

/** One contact with everything the contact page shows, or null. */
export async function readContact(tx: Transaction, workspaceId: string, visitorId: string) {
  const [row] = await tx
    .select({
      ...contactColumns,
      attributes: visitor.attributes,
      pageContext: visitor.pageContext,
      note: visitor.note,
    })
    .from(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId)));
  if (row === undefined) return null;
  const own = await visitorConversations(tx, workspaceId, sql`v.id = ${visitorId}`);
  const sameEmail =
    row.email === null
      ? []
      : (
          await visitorConversations(
            tx,
            workspaceId,
            sql`v.id IN (SELECT visitor_ids_with_email(${row.email})) AND v.id <> ${visitorId}`,
          )
        ).rows;
  const pages = await visitorPages(tx, workspaceId, visitorId);
  const { attributes, pageContext, note, ...fields } = row;
  const contact = {
    ...contactView(fields),
    attributes: (attributes as Record<string, unknown> | null) ?? null,
    pageContext: StoredPageContextSchema.parse(pageContext),
    note,
    conversations: own.rows.map(
      ({ visitorId: _visitor, signedIn: _signedIn, welcome: _welcome, ...one }) => one,
    ),
    sameEmail: sameEmail.map(({ welcome: _welcome, ...one }) => one),
    pages: pages.map((page) => ({ ...page, viewedAt: page.viewedAt.toISOString() })),
  };
  return { contact, hasWelcomeChat: own.rows.some((one) => one.welcome) };
}

const CSV_COLUMNS = [
  "name",
  "email",
  "user_id",
  "company",
  "country",
  "time_zone",
  "device",
  "last_page",
  "last_seen",
  "first_seen",
  "conversations",
] as const;

/**
 * One CSV cell. A cell that a spreadsheet would read as a formula starts with a quote mark, so a
 * visitor's name cannot run in the team's spreadsheet.
 */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const csvLine = (contact: ReturnType<typeof contactView>) =>
  `${[
    contact.name,
    contact.email,
    contact.userId,
    contact.company,
    contact.country,
    contact.timeZone,
    contact.device,
    contact.lastPage,
    contact.lastSeenAt,
    contact.createdAt,
    contact.conversationCount,
  ]
    .map(csvCell)
    .join(",")}\r\n`;

/** Deletes visitors with their conversations, messages and images. Answers how many there were. */
export async function deleteContacts(
  tx: Transaction,
  workspaceId: string,
  visitorIds: string[],
): Promise<number> {
  if (visitorIds.length === 0) return 0;
  const conversations = await tx
    .select({ id: conversation.id, visitorId: conversation.visitorId })
    .from(conversation)
    .where(
      and(eq(conversation.workspaceId, workspaceId), inArray(conversation.visitorId, visitorIds)),
    );
  await deleteConversations(tx, workspaceId, conversations);
  await deleteMatchedImported(tx, workspaceId, visitorIds);
  await forgetVisitor(tx, workspaceId, visitorIds);
  const deleted = await tx
    .delete(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), inArray(visitor.id, visitorIds)))
    .returning({ id: visitor.id });
  return deleted.length;
}

/**
 * The founder's contact in a new workspace, from its welcome chat, and their picture. Null on a
 * server without the cloud, in a workspace without a welcome chat, or with no picture.
 */
async function founderFace(
  tx: Transaction,
  workspaceId: string,
  founderPicture: FounderPicture | undefined,
) {
  // A server without the cloud has no welcome chats to look for.
  if (founderPicture === undefined) return null;
  const [found] = await tx
    .select({ visitorId: conversation.visitorId })
    .from(welcomeLink)
    .innerJoin(
      conversation,
      and(
        eq(conversation.workspaceId, welcomeLink.customerWorkspaceId),
        eq(conversation.id, welcomeLink.customerConversationId),
      ),
    )
    .where(eq(welcomeLink.customerWorkspaceId, workspaceId))
    .limit(1);
  if (found === undefined) return null;
  const url = await founderPicture(tx);
  return url === null ? null : { visitorId: found.visitorId, url };
}

/** Adds each contact's picture: the founder's, or none. */
const withPicture =
  (face: Awaited<ReturnType<typeof founderFace>>) =>
  <T extends { id: string }>(contact: T) => ({
    ...contact,
    pictureUrl: face?.visitorId === contact.id ? face.url : null,
  });

export function registerContactRoutes(
  app: App,
  {
    db,
    live,
    visitorPresence,
    founderPicture,
  }: {
    db: Database;
    live: Live;
    visitorPresence: VisitorPresence;
    founderPicture?: FounderPicture | undefined;
  },
): void {
  /** One contact as the API shows it, or null when it is gone. */
  const readShown = async (tx: Transaction, workspaceId: string, visitorId: string) => {
    const found = await readContact(tx, workspaceId, visitorId);
    if (found === null) return null;
    // Both sides have a welcome chat. Only the customer side shows the founder's picture.
    const face = found.hasWelcomeChat ? await founderFace(tx, workspaceId, founderPicture) : null;
    return withPicture(face)(found.contact);
  };

  /** The contact with whether they are on the site now, which Valkey knows, not Postgres. */
  const withPresence = async (
    workspaceId: string,
    found: NonNullable<Awaited<ReturnType<typeof readShown>>>,
  ) => ({ ...found, online: await visitorPresence.online(workspaceId, found.id) });

  app.openapi(listRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const options = c.req.valid("query");
    const page = await withWorkspace(db, id, async (tx) => {
      const listed =
        options.before === undefined
          ? await countedContacts(tx, id, options)
          : await listContacts(tx, id, options);
      const face = await founderFace(tx, id, founderPicture);
      return { ...listed, contacts: listed.contacts.map(withPicture(face)) };
    });
    return c.json(page, 200);
  });

  app.openapi(exportRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const options = c.req.valid("query");
    const columns = options.imported
      ? ["name", "email", "user_id", "source", "imported_at"]
      : CSV_COLUMNS;
    const encoder = new TextEncoder();
    let before: string | undefined;
    let started = false;
    // A page at a time, each in its own short transaction, so a large export holds no connection
    // between pages.
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(`${columns.join(",")}\r\n`));
        }
        const page = await readSlowly(
          db,
          id,
          async (tx) => {
            if (options.imported) {
              const { contacts, next } = await listImportedContacts(
                tx,
                id,
                options.q,
                before,
                EXPORT_BATCH,
                false,
              );
              const lines = contacts.map(
                (one) =>
                  `${[one.name, one.email, one.appUserId, one.source, one.createdAt]
                    .map(csvCell)
                    .join(",")}\r\n`,
              );
              return { lines, next };
            }
            const { contacts, next } = await listContacts(tx, id, {
              sort: "firstSeen",
              before,
              limit: EXPORT_BATCH,
              ...options,
            });
            return { lines: contacts.map(csvLine), next };
          },
          { signal: c.req.raw.signal },
        );
        controller.enqueue(encoder.encode(page.lines.join("")));
        if (page.next === null) controller.close();
        else before = page.next;
      },
    });
    return c.body(body, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="contacts.csv"',
    });
  });

  app.openapi(readRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { visitorId } = c.req.valid("param");
    const found = await withWorkspace(db, id, (tx) => readShown(tx, id, visitorId));
    if (found === null) return c.json(NOT_FOUND, 404);
    return c.json(await withPresence(id, found), 200);
  });

  app.openapi(changeRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { visitorId } = c.req.valid("param");
    const { note, name, email } = c.req.valid("json");
    const result = await withWorkspace(db, id, async (tx) => {
      const [row] = await tx
        .select({
          userId: visitor.userId,
          email: visitor.email,
          emailOnly: contactColumns.emailOnly,
        })
        .from(visitor)
        .where(and(eq(visitor.workspaceId, id), eq(visitor.id, visitorId)));
      if (row === undefined) return "missing" as const;
      const identity = name !== undefined || email !== undefined;
      if (identity && row.userId !== null) return "signed_in" as const;
      // The form sends both fields, so an unchanged email passes.
      if (row.emailOnly && email !== undefined && email !== row.email) return "email_only" as const;
      const change = {
        ...(note !== undefined && { note: note?.trim() === "" ? null : note }),
        ...(name !== undefined && { name: name === "" ? null : name }),
        ...(email !== undefined && { email }),
      };
      if (Object.keys(change).length > 0) {
        await tx
          .update(visitor)
          .set(change)
          .where(and(eq(visitor.workspaceId, id), eq(visitor.id, visitorId)));
      }
      return readShown(tx, id, visitorId);
    });
    if (result === "missing" || result === null) return c.json(NOT_FOUND, 404);
    if (result === "signed_in") return c.json(SIGNED_IN, 409);
    if (result === "email_only") return c.json(EMAIL_ONLY, 409);
    return c.json(await withPresence(id, result), 200);
  });

  app.openapi(upsertRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { userId } = c.req.valid("param");
    const { visitorId, created } = await withWorkspace(db, id, (tx) =>
      upsertContactAndRecheck(tx, id, userId, c.req.valid("json"), Date.now()),
    );
    const found = await withWorkspace(db, id, (tx) => readShown(tx, id, visitorId));
    if (found === null) return c.json(NOT_FOUND, 404);
    live.wake(id, OPERATORS);
    return c.json(await withPresence(id, found), created ? 201 : 200);
  });

  app.openapi(deleteRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { visitorId } = c.req.valid("param");
    const deleted = await withWorkspace(db, id, (tx) => deleteContacts(tx, id, [visitorId]));
    if (deleted === 0) return c.json(NOT_FOUND, 404);
    live.wake(id, OPERATORS);
    // Their open chats end: the token now names nobody.
    live.revoke(id, visitorId);
    return c.json({ ok: true as const }, 200);
  });
}
