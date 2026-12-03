import { createRoute, z } from "@hono/zod-openapi";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { SESSION } from "../api-security.ts";
import type { App } from "../app.ts";
import {
  IMPORTED_SIDES,
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importedParticipant,
  visitor,
} from "../db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  jsonAnswer,
  MEMBER_ERRORS,
  MEMBER_WRITE_ERRORS,
  NOT_FOUND,
  okContent,
} from "../errors.ts";
import { type Live, OPERATORS } from "../live.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "../member.ts";
import { containing } from "../messages.ts";
import { beforeCursor, cursorTime, TimeCursor } from "../pages.ts";
import { allowed } from "../team.ts";
import type { Uploads } from "../uploads.ts";
import { queueDeletions } from "./runner.ts";

const PREFIX = `${WORKSPACE_PREFIX}/{workspaceId}`;
const CONVERSATIONS_SHOWN = 50;
const PREVIEW_MAX = 200;
const PAGE_SIZE_MAX = 100;
/** A thread's messages come this many at a time, the oldest first, with a cursor for the rest. */
const THREAD_PAGE_SIZE = 200;
/** `{position}:{id}` of the last message of a page. */
export const ThreadCursor = z.string().regex(/^-?\d{1,19}:[0-9a-f-]{36}$/);

const ImportedContactSchema = z
  .object({
    id: z.string(),
    source: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    // Set only when the team confirmed that the tool's user IDs are its app's.
    appUserId: z.string().nullable(),
    attributes: z.record(z.string(), z.string()),
    createdAt: z.string(),
  })
  .openapi("ImportedContact");

const ImportedConversationSchema = z
  .object({
    id: z.string(),
    source: z.string(),
    subject: z.string().nullable(),
    labels: z.array(z.string()),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    messageCount: z.number().int(),
    // The first words that were not a note, up to 200 characters.
    preview: z.string().nullable(),
    contactName: z.string().nullable(),
    contactEmail: z.string().nullable(),
  })
  .openapi("ImportedConversation");

const ImportedFileSchema = z.object({
  id: z.string(),
  // Null for an image, which shows in place.
  name: z.string().nullable(),
  contentType: z.string(),
  size: z.number().int(),
  url: z.string(),
});

const ImportedMessageSchema = z
  .object({
    id: z.string(),
    side: z.enum(IMPORTED_SIDES),
    authorName: z.string().nullable(),
    // The member whose email matched the old teammate's.
    operatorId: z.string().nullable(),
    body: z.string(),
    note: z.boolean(),
    createdAt: z.string(),
    files: z.array(ImportedFileSchema),
  })
  .openapi("ImportedMessage");

const contactParams = workspaceParams.extend({ visitorId: z.uuid() });
const importedContactParams = workspaceParams.extend({ importedContactId: z.uuid() });
const conversationParams = workspaceParams.extend({ importedConversationId: z.uuid() });

const HistorySchema = z.object({
  contacts: z.array(ImportedContactSchema),
  conversations: z.array(ImportedConversationSchema),
});

const forContactRoute = createRoute({
  method: "get",
  path: `${PREFIX}/contacts/{visitorId}/imported`,
  security: SESSION,
  summary: "List a contact's earlier conversations from another tool",
  description:
    "The imported contacts with the contact's email, ignoring case, or with its user ID when the team confirmed the tool's user IDs, and their conversations, newest first, at most 50.",
  request: { params: contactParams },
  responses: { 200: jsonAnswer("The matches", HistorySchema), ...MEMBER_ERRORS },
});

const listRoute = createRoute({
  method: "get",
  path: `${PREFIX}/imported-contacts`,
  security: SESSION,
  summary: "List imported contacts who have not visited yet, newest first",
  request: {
    params: workspaceParams,
    query: z.object({
      q: z.string().trim().max(100).optional().openapi({
        description: "Matches the name or email, ignoring case.",
      }),
      before: TimeCursor.optional().openapi({ description: "The `next` of the page before." }),
      limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(50),
    }),
  },
  responses: {
    200: jsonAnswer(
      "A page of imported contacts",
      z.object({ contacts: z.array(ImportedContactSchema), next: z.string().nullable() }),
    ),
    ...MEMBER_ERRORS,
  },
});

const getContactRoute = createRoute({
  method: "get",
  path: `${PREFIX}/imported-contacts/{importedContactId}`,
  security: SESSION,
  summary: "Get an imported contact and its conversations",
  request: { params: importedContactParams },
  responses: { 200: jsonAnswer("The contact", HistorySchema), ...MEMBER_ERRORS },
});

const deleteContactRoute = createRoute({
  method: "delete",
  path: `${PREFIX}/imported-contacts/{importedContactId}`,
  security: SESSION,
  summary: "Delete an imported contact, the conversations it started and their files",
  request: { params: importedContactParams },
  responses: {
    200: { description: "Deleted", content: okContent },
    ...MEMBER_WRITE_ERRORS,
    403: errorAnswer("forbidden: only owners and admins delete contacts"),
  },
});

const threadRoute = createRoute({
  method: "get",
  path: `${PREFIX}/imported-conversations/{importedConversationId}`,
  security: SESSION,
  summary: "Read an imported conversation, with its notes and files",
  request: {
    params: conversationParams,
    query: z.object({
      after: ThreadCursor.optional().openapi({ description: "The `next` of the page before." }),
    }),
  },
  responses: {
    200: jsonAnswer(
      "The conversation and up to 200 of its messages, oldest first",
      z.object({
        conversation: ImportedConversationSchema,
        messages: z.array(ImportedMessageSchema),
        next: z.string().nullable().openapi({ description: "Null after the last message." }),
      }),
    ),
    ...MEMBER_ERRORS,
  },
});

const contactColumns = {
  id: importedContact.id,
  source: importedContact.source,
  name: importedContact.name,
  email: importedContact.email,
  appUserId: importedContact.appUserId,
  attributes: importedContact.attributes,
  createdAt: importedContact.createdAt,
};
type ContactRow = { createdAt: Date } & Omit<z.infer<typeof ImportedContactSchema>, "createdAt">;
const contactView = (row: ContactRow) => ({ ...row, createdAt: row.createdAt.toISOString() });

/**
 * An imported contact is this person by a confirmed user ID, or by the same email unless both have
 * user IDs that differ.
 */
function matching(person: { email: string | null; userId: string | null }): SQL | null {
  const sameEmail = sql`lower(${importedContact.email}) = lower(${person.email})`;
  const rules = [
    ...(person.email === null
      ? []
      : [
          person.userId === null
            ? sameEmail
            : and(
                sameEmail,
                or(isNull(importedContact.appUserId), eq(importedContact.appUserId, person.userId)),
              ),
        ]),
    ...(person.userId === null ? [] : [eq(importedContact.appUserId, person.userId)]),
  ];
  return rules.length === 0 ? null : (or(...rules) ?? null);
}

/** The imported contacts that are this visitor, for the history panel and the contact's delete. */
async function matchedContacts(tx: Transaction, workspaceId: string, visitorId: string) {
  const [person] = await tx
    .select({ email: visitor.email, userId: visitor.userId })
    .from(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId)));
  if (person === undefined) return null;
  const rule = matching(person);
  if (rule === null) return [];
  return tx
    .select(contactColumns)
    .from(importedContact)
    .where(and(eq(importedContact.workspaceId, workspaceId), rule))
    .orderBy(desc(importedContact.createdAt));
}

const conversationColumns = (workspaceId: string) => ({
  id: importedConversation.id,
  source: importedConversation.source,
  subject: importedConversation.subject,
  labels: importedConversation.labels,
  startedAt: importedConversation.startedAt,
  endedAt: importedConversation.endedAt,
  contactName: importedContact.name,
  contactEmail: importedContact.email,
  messageCount: sql<number>`(select count(*)::int from ${importedMessage} m
    where m.workspace_id = ${workspaceId} and m.conversation_id = ${importedConversation.id})`,
  preview: sql<string | null>`(select left(m.body, ${PREVIEW_MAX}) from ${importedMessage} m
    where m.workspace_id = ${workspaceId} and m.conversation_id = ${importedConversation.id}
      and not m.note and m.body <> ''
    order by m.position limit 1)`,
});

type ConversationRow = { startedAt: Date; endedAt: Date | null } & Omit<
  z.infer<typeof ImportedConversationSchema>,
  "startedAt" | "endedAt"
>;
const conversationView = (row: ConversationRow) => ({
  ...row,
  startedAt: row.startedAt.toISOString(),
  endedAt: row.endedAt?.toISOString() ?? null,
});

/** Conversations that these contacts started or took part in, newest first. */
async function conversationsOf(tx: Transaction, workspaceId: string, contactIds: string[]) {
  if (contactIds.length === 0) return [];
  const joined = tx
    .select({ id: importedParticipant.conversationId })
    .from(importedParticipant)
    .where(
      and(
        eq(importedParticipant.workspaceId, workspaceId),
        inArray(importedParticipant.contactId, contactIds),
      ),
    );
  return tx
    .select(conversationColumns(workspaceId))
    .from(importedConversation)
    .leftJoin(
      importedContact,
      and(
        eq(importedContact.workspaceId, workspaceId),
        eq(importedContact.id, importedConversation.contactId),
      ),
    )
    .where(
      and(
        eq(importedConversation.workspaceId, workspaceId),
        or(
          inArray(importedConversation.contactId, contactIds),
          inArray(importedConversation.id, joined),
        ),
      ),
    )
    .orderBy(desc(importedConversation.startedAt))
    .limit(CONVERSATIONS_SHOWN);
}

/** No visitor has this imported contact's email or confirmed user ID yet. */
const withoutVisitor = (workspaceId: string) =>
  not(
    sql`exists (select 1 from ${visitor} v where v.workspace_id = ${workspaceId} and (
      (${importedContact.email} is not null and lower(v.email) = ${importedContact.email})
      or (${importedContact.appUserId} is not null and v.user_id = ${importedContact.appUserId})))`,
  );

/**
 * Deletes imported contacts and the conversations they started, with their messages, and queues
 * their files. A thread they only took part in stays, without them.
 */
async function deleteImportedContacts(
  tx: Transaction,
  workspaceId: string,
  contactIds: string[],
): Promise<number> {
  if (contactIds.length === 0) return 0;
  await tx
    .update(importedConversation)
    .set({ visitorVisible: false })
    .where(
      and(
        eq(importedConversation.workspaceId, workspaceId),
        inArray(
          importedConversation.id,
          tx
            .select({ id: importedParticipant.conversationId })
            .from(importedParticipant)
            .where(
              and(
                eq(importedParticipant.workspaceId, workspaceId),
                inArray(importedParticipant.contactId, contactIds),
              ),
            ),
        ),
      ),
    );
  const files = await tx
    .select({ storageKey: importedFile.storageKey })
    .from(importedFile)
    .innerJoin(
      importedMessage,
      and(
        eq(importedMessage.workspaceId, workspaceId),
        eq(importedMessage.id, importedFile.messageId),
      ),
    )
    .innerJoin(
      importedConversation,
      and(
        eq(importedConversation.workspaceId, workspaceId),
        eq(importedConversation.id, importedMessage.conversationId),
      ),
    )
    .where(
      and(
        eq(importedFile.workspaceId, workspaceId),
        inArray(importedConversation.contactId, contactIds),
      ),
    );
  await queueDeletions(
    tx,
    workspaceId,
    files.map((row) => row.storageKey),
  );
  const deleted = await tx
    .delete(importedContact)
    .where(
      and(eq(importedContact.workspaceId, workspaceId), inArray(importedContact.id, contactIds)),
    )
    .returning({ id: importedContact.id });
  return deleted.length;
}

/** The imported contacts a contact's delete takes too: the same person, by the match rule. */
export async function deleteMatchedImported(
  tx: Transaction,
  workspaceId: string,
  visitorIds: string[],
): Promise<void> {
  for (const visitorId of visitorIds) {
    const matches = await matchedContacts(tx, workspaceId, visitorId);
    await deleteImportedContacts(
      tx,
      workspaceId,
      (matches ?? []).map((one) => one.id),
    );
  }
}

/** Imported conversations whose text holds `text`, for inbox search, newest first. */
export async function searchImported(
  tx: Transaction,
  workspaceId: string,
  text: string,
  limit: number,
) {
  const pattern = containing(text);
  const hits = tx
    .select({ id: importedMessage.conversationId })
    .from(importedMessage)
    .where(and(eq(importedMessage.workspaceId, workspaceId), ilike(importedMessage.body, pattern)));
  const rows = await tx
    .select({
      ...conversationColumns(workspaceId),
      preview: sql<string | null>`(select left(m.body, ${PREVIEW_MAX}) from ${importedMessage} m
        where m.workspace_id = ${workspaceId} and m.conversation_id = ${importedConversation.id}
          and m.body ilike ${pattern}
        order by m.position desc limit 1)`,
    })
    .from(importedConversation)
    .leftJoin(
      importedContact,
      and(
        eq(importedContact.workspaceId, workspaceId),
        eq(importedContact.id, importedConversation.contactId),
      ),
    )
    .where(
      and(
        eq(importedConversation.workspaceId, workspaceId),
        or(
          inArray(importedConversation.id, hits),
          ilike(importedContact.name, pattern),
          ilike(importedContact.email, pattern),
        ),
      ),
    )
    .orderBy(desc(importedConversation.startedAt))
    .limit(limit);
  return rows.map(conversationView);
}

export const SearchImportedSchema = z.array(ImportedConversationSchema).openapi({
  description:
    "Conversations imported from another tool whose text, or whose contact's name or email, holds the search, newest first, at most 20. They open read-only.",
});

type FileUrl = (workspaceId: string, fileId: string) => string;

interface ThreadQuery {
  conversationIds: string[];
  fileUrl: FileUrl | undefined;
  /** Leaves notes out. */
  publicOnly: boolean;
  /** Only for one conversation: its messages after this cursor. */
  after?: string | undefined;
}

const cursorOf = (one: { position: number; id: string }) => `${one.position}:${one.id}`;

/**
 * Each conversation's first page of messages after the cursor, oldest first, with signed file URLs,
 * and its `next` cursor, or null after its last message.
 */
async function threadPages(tx: Transaction, workspaceId: string, query: ThreadQuery) {
  const { conversationIds, fileUrl, publicOnly, after } = query;
  const pages = new Map<string, { messages: ThreadMessage[]; next: string | null }>();
  if (conversationIds.length === 0) return pages;
  const [afterPosition, afterId] = after?.split(":") ?? [];
  const ranked = tx
    .select({
      id: importedMessage.id,
      conversationId: importedMessage.conversationId,
      position: importedMessage.position,
      side: importedMessage.side,
      authorName: importedMessage.authorName,
      operatorId: importedMessage.operatorId,
      body: importedMessage.body,
      note: importedMessage.note,
      createdAt: importedMessage.createdAt,
      rank: sql<number>`(row_number() over (partition by ${importedMessage.conversationId}
        order by ${importedMessage.position}, ${importedMessage.id}))::int`.as("rank"),
    })
    .from(importedMessage)
    .where(
      and(
        eq(importedMessage.workspaceId, workspaceId),
        inArray(importedMessage.conversationId, conversationIds),
        ...(publicOnly ? [eq(importedMessage.note, false)] : []),
        ...(afterPosition === undefined || afterId === undefined
          ? []
          : [
              sql`(${importedMessage.position}, ${importedMessage.id}) > (${afterPosition}::bigint, ${afterId}::uuid)`,
            ]),
      ),
    )
    .as("ranked");
  const rows = await tx
    .select()
    .from(ranked)
    .where(lte(ranked.rank, THREAD_PAGE_SIZE + 1))
    .orderBy(asc(ranked.position), asc(ranked.id));
  const shown = rows.filter((row) => row.rank <= THREAD_PAGE_SIZE);
  const hasMore = new Set(
    rows.filter((row) => row.rank > THREAD_PAGE_SIZE).map((row) => row.conversationId),
  );
  const files =
    shown.length === 0
      ? []
      : await tx
          .select()
          .from(importedFile)
          .where(
            and(
              eq(importedFile.workspaceId, workspaceId),
              inArray(
                importedFile.messageId,
                shown.map((one) => one.id),
              ),
            ),
          );
  for (const id of conversationIds) pages.set(id, { messages: [], next: null });
  for (const { rank, position, ...one } of shown) {
    const page = pages.get(one.conversationId);
    if (page === undefined) continue;
    if (rank === THREAD_PAGE_SIZE && hasMore.has(one.conversationId)) {
      page.next = cursorOf({ position, id: one.id });
    }
    page.messages.push({
      ...one,
      createdAt: one.createdAt.toISOString(),
      files:
        fileUrl === undefined
          ? []
          : files
              .filter((file) => file.messageId === one.id)
              .map((file) => ({
                id: file.id,
                name: file.name,
                contentType: file.contentType,
                size: file.byteSize,
                url: fileUrl(workspaceId, file.id),
              })),
    });
  }
  return pages;
}

type ThreadMessage = z.infer<typeof ImportedMessageSchema> & { conversationId: string };

const widgetMessage = ({ id, side, authorName, body, createdAt, files }: ThreadMessage) => ({
  id,
  side,
  authorName,
  body,
  createdAt,
  files,
});

/**
 * The conversations a confirmed user ID may read in the widget: the tool said that person was its
 * only customer, and at least one message is public. An email never shows them.
 */
function widgetVisible(tx: Transaction, workspaceId: string, userId: string) {
  const owners = tx
    .select({ id: importedContact.id })
    .from(importedContact)
    .where(
      and(
        eq(importedContact.workspaceId, workspaceId),
        isNotNull(importedContact.appUserId),
        eq(importedContact.appUserId, userId),
      ),
    );
  const publicMessage = tx
    .select({ id: importedMessage.id })
    .from(importedMessage)
    .where(
      and(
        eq(importedMessage.workspaceId, workspaceId),
        eq(importedMessage.conversationId, importedConversation.id),
        eq(importedMessage.note, false),
      ),
    );
  return and(
    eq(importedConversation.workspaceId, workspaceId),
    eq(importedConversation.visitorVisible, true),
    inArray(importedConversation.contactId, owners),
    exists(publicMessage),
  );
}

/** The widget's earlier conversations, newest first, each with its first page of public messages. */
export async function widgetHistory(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  fileUrl: FileUrl | undefined,
) {
  const conversations = await tx
    .select({
      id: importedConversation.id,
      source: importedConversation.source,
      subject: importedConversation.subject,
      startedAt: importedConversation.startedAt,
      endedAt: importedConversation.endedAt,
    })
    .from(importedConversation)
    .where(widgetVisible(tx, workspaceId, userId))
    .orderBy(desc(importedConversation.startedAt))
    .limit(CONVERSATIONS_SHOWN);
  const pages = await threadPages(tx, workspaceId, {
    conversationIds: conversations.map((one) => one.id),
    fileUrl,
    publicOnly: true,
  });
  return conversations.map((one) => {
    const page = pages.get(one.id);
    return {
      id: one.id,
      source: one.source,
      subject: one.subject,
      startedAt: one.startedAt.toISOString(),
      endedAt: one.endedAt?.toISOString() ?? null,
      messages: (page?.messages ?? []).map(widgetMessage),
      next: page?.next ?? null,
    };
  });
}

/** The public messages after `after` of one earlier conversation the widget may show, or null. */
export async function widgetThread(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  conversationId: string,
  after: string,
  fileUrl: FileUrl | undefined,
) {
  const [found] = await tx
    .select({ id: importedConversation.id })
    .from(importedConversation)
    .where(
      and(eq(importedConversation.id, conversationId), widgetVisible(tx, workspaceId, userId)),
    );
  if (found === undefined) return null;
  const pages = await threadPages(tx, workspaceId, {
    conversationIds: [found.id],
    fileUrl,
    publicOnly: true,
    after,
  });
  const page = pages.get(found.id);
  return { messages: (page?.messages ?? []).map(widgetMessage), next: page?.next ?? null };
}

interface HistoryOptions {
  db: Database;
  live: Live;
  uploads: Uploads | undefined;
}

/** The operator app's earlier conversations: the side panel, the contact page and Contacts. */
export function registerHistoryRoutes(app: App, { db, live, uploads }: HistoryOptions): void {
  const fileUrl = uploads === undefined ? undefined : uploads.importedUrl;

  app.openapi(forContactRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { visitorId } = c.req.valid("param");
    const found = await withWorkspace(db, id, async (tx) => {
      const contacts = await matchedContacts(tx, id, visitorId);
      if (contacts === null) return null;
      const conversations = await conversationsOf(
        tx,
        id,
        contacts.map((one) => one.id),
      );
      return {
        contacts: contacts.map(contactView),
        conversations: conversations.map(conversationView),
      };
    });
    if (found === null) return c.json(NOT_FOUND, 404);
    return c.json(found, 200);
  });

  app.openapi(listRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { q, before, limit } = c.req.valid("query");
    const rows = await withWorkspace(db, id, (tx) =>
      tx
        .select({ ...contactColumns, cursor: cursorTime(importedContact.createdAt) })
        .from(importedContact)
        .where(
          and(
            eq(importedContact.workspaceId, id),
            withoutVisitor(id),
            q === undefined || q === ""
              ? undefined
              : or(
                  ilike(importedContact.name, containing(q)),
                  ilike(importedContact.email, containing(q)),
                ),
            beforeCursor(before, importedContact.createdAt, importedContact.id),
          ),
        )
        .orderBy(desc(importedContact.createdAt), desc(importedContact.id))
        .limit(limit + 1),
    );
    const shown = rows.slice(0, limit);
    const last = shown.at(-1);
    const next = rows.length > limit && last !== undefined ? `${last.cursor},${last.id}` : null;
    return c.json(
      { contacts: shown.map(({ cursor: _cursor, ...row }) => contactView(row)), next },
      200,
    );
  });

  app.openapi(getContactRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { importedContactId } = c.req.valid("param");
    const found = await withWorkspace(db, id, async (tx) => {
      const [contact] = await tx
        .select(contactColumns)
        .from(importedContact)
        .where(and(eq(importedContact.workspaceId, id), eq(importedContact.id, importedContactId)));
      if (contact === undefined) return null;
      const conversations = await conversationsOf(tx, id, [contact.id]);
      return {
        contacts: [contactView(contact)],
        conversations: conversations.map(conversationView),
      };
    });
    if (found === null) return c.json(NOT_FOUND, 404);
    return c.json(found, 200);
  });

  app.openapi(deleteContactRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { importedContactId } = c.req.valid("param");
    const deleted = await withWorkspace(db, id, (tx) =>
      deleteImportedContacts(tx, id, [importedContactId]),
    );
    if (deleted === 0) return c.json(NOT_FOUND, 404);
    live.wake(id, OPERATORS);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(threadRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { importedConversationId } = c.req.valid("param");
    const { after } = c.req.valid("query");
    const found = await withWorkspace(db, id, async (tx) => {
      const [row] = await tx
        .select(conversationColumns(id))
        .from(importedConversation)
        .leftJoin(
          importedContact,
          and(
            eq(importedContact.workspaceId, id),
            eq(importedContact.id, importedConversation.contactId),
          ),
        )
        .where(
          and(
            eq(importedConversation.workspaceId, id),
            eq(importedConversation.id, importedConversationId),
          ),
        );
      if (row === undefined) return null;
      const pages = await threadPages(tx, id, {
        conversationIds: [row.id],
        fileUrl,
        publicOnly: false,
        after,
      });
      const page = pages.get(row.id);
      return {
        conversation: conversationView(row),
        messages: (page?.messages ?? []).map(({ conversationId: _conversation, ...one }) => one),
        next: page?.next ?? null,
      };
    });
    if (found === null) return c.json(NOT_FOUND, 404);
    return c.json(found, 200);
  });
}
