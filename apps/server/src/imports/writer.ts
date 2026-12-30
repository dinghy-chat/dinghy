import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  LABEL_NAME_MAX,
  SAVED_REPLY_BODY_MAX,
  SAVED_REPLY_SHORTCUT,
} from "../../../../packages/widget/src/shared.ts";
import { BusinessHoursSchema, saveBusinessHoursUnlessSet } from "../business-hours.ts";
import {
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importedParticipant,
} from "../db/schema.ts";
import type { Transaction } from "../db/tenant.ts";
import { htmlText } from "../inbound-email.ts";
import { addLabel } from "../labels.ts";
import type { Limits } from "../limits.ts";
import { addSavedReply } from "../saved-replies.ts";
import { writeHelpCenter } from "./help-writer.ts";
import { type Imported, type ImportedFileRef, UNKNOWN } from "./source.ts";
import type { ImportCounts, ImportOptions, Skipped } from "./types.ts";

/** An imported message's text is cut here, ten times a live message's limit. */
const BODY_MAX = 100_000;
const TEXT_MAX = 1000;
/** A source ID longer than this is no ID a tool writes, so its item stays out. */
const SOURCE_ID_MAX = 1000;
/** A skipped thing's name in the summary, such as a shortcut, is cut here. */
const SKIPPED_NAME_MAX = 200;
const ATTRIBUTE_NAME_MAX = 100;
const ATTRIBUTES_MAX = 50;

/** Which tool and account a job reads, which scope every source ID. */
export interface JobScope {
  workspaceId: string;
  source: string;
  sourceAccount: string;
  options: ImportOptions;
}

/** A file the worker downloaded, checked and stored before the write. */
export interface StagedFile {
  ref: ImportedFileRef;
  messageSourceId: string;
  storageKey: string;
  contentType: string;
  byteSize: number;
  /** The cleaned file name. An image has none. */
  name: string | null;
}

export interface Written {
  counts: ImportCounts;
  skipped: Skipped[];
  /** Stored objects that no row keeps, for the deletion queue. */
  unused: string[];
}

type Of<K extends Imported["kind"]> = Extract<Imported, { kind: K }>;
const ofKind = <K extends Imported["kind"]>(items: Imported[], kind: K) =>
  items.filter((item): item is Of<K> => item.kind === kind);

/** The last item for each source ID, so one statement never touches a row twice. */
const lastById = <T extends { sourceId: string }>(rows: T[]) => [
  ...new Map(rows.map((row) => [row.sourceId, row])).values(),
];

const clip = (text: string | null, max = TEXT_MAX) =>
  text === null || text.trim() === "" ? null : text.trim().slice(0, max);

const isSourceId = (sourceId: string) => sourceId !== "" && sourceId.length <= SOURCE_ID_MAX;

/** Every source ID an item holds, which the archive and its export keep as keys. */
const sourceIdsOf = (item: Imported): string[] => {
  switch (item.kind) {
    case "contact":
      return [item.sourceId];
    case "conversation":
      return [
        item.sourceId,
        ...(item.contactSourceId === null ? [] : [item.contactSourceId]),
        ...item.participantSourceIds,
      ];
    case "message":
      return [item.sourceId, item.conversationSourceId, ...item.files.map((file) => file.sourceId)];
    case "removedFile":
    case "removedMessage":
      return [item.sourceId];
    default:
      return [];
  }
};

/** Items whose source IDs fit the archive. Others are no ID a tool writes, and stay out. */
const withValidIds = (items: Imported[]) =>
  items.filter((item) => sourceIdsOf(item).every(isSourceId));

export const skippedEntry = (name: string, reason: Skipped["reason"]): Skipped => ({
  name: name.slice(0, SKIPPED_NAME_MAX),
  reason,
});

const cappedAttributes = (attributes: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(attributes)
      .filter(([name]) => name !== "")
      .slice(0, ATTRIBUTES_MAX)
      .map(([name, value]) => [name.slice(0, ATTRIBUTE_NAME_MAX), value.slice(0, TEXT_MAX)]),
  );

const inScope = (
  table:
    | typeof importedContact
    | typeof importedConversation
    | typeof importedMessage
    | typeof importedFile,
  scope: JobScope,
  sourceIds: string[],
) =>
  and(
    eq(table.workspaceId, scope.workspaceId),
    eq(table.source, scope.source),
    eq(table.sourceAccount, scope.sourceAccount),
    inArray(table.sourceId, sourceIds),
  );

/** The archive IDs of these source IDs, from earlier pages or this one. */
async function idsOf(
  tx: Transaction,
  table: typeof importedContact | typeof importedConversation,
  scope: JobScope,
  sourceIds: string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: table.id, sourceId: table.sourceId })
    .from(table)
    .where(inScope(table, scope, [...new Set(sourceIds)]));
  return new Map(rows.map((row) => [row.sourceId, row.id]));
}

const keyOf = (scope: JobScope) => ({
  workspaceId: scope.workspaceId,
  source: scope.source,
  sourceAccount: scope.sourceAccount,
});

/**
 * Contacts come in, or update their fields. A confirmed job writes the tool's app user ID as it
 * comes, and keeps the stored one only where the tool does not report it. Answers how many are new.
 */
async function writeContacts(tx: Transaction, scope: JobScope, items: Of<"contact">[]) {
  const known = lastById(items.filter((item) => item.appUserId !== UNKNOWN));
  const knownIds = new Set(known.map((item) => item.sourceId));
  const unknown = lastById(items.filter((item) => !knownIds.has(item.sourceId)));
  const confirmed = scope.options.appUserIdsConfirmed;
  return (
    (await upsertContacts(tx, scope, known, confirmed ? sql`excluded.app_user_id` : sql`null`)) +
    (await upsertContacts(tx, scope, unknown, confirmed ? importedContact.appUserId : sql`null`))
  );
}

async function upsertContacts(
  tx: Transaction,
  scope: JobScope,
  items: Of<"contact">[],
  appUserId: SQL | typeof importedContact.appUserId,
) {
  if (items.length === 0) return 0;
  const rows = items.map((item) => ({
    ...keyOf(scope),
    sourceId: item.sourceId,
    email: clip(item.email, 320)?.toLowerCase() ?? null,
    name: clip(item.name, 200),
    appUserId:
      scope.options.appUserIdsConfirmed && item.appUserId !== UNKNOWN
        ? clip(item.appUserId, 512)
        : null,
    attributes: cappedAttributes(item.attributes),
    ...(item.createdAt !== null && { createdAt: item.createdAt }),
  }));
  const written = await tx
    .insert(importedContact)
    .values(rows)
    .onConflictDoUpdate({
      target: [
        importedContact.workspaceId,
        importedContact.source,
        importedContact.sourceAccount,
        importedContact.sourceId,
      ],
      set: {
        email: sql`coalesce(excluded.email, ${importedContact.email})`,
        name: sql`coalesce(excluded.name, ${importedContact.name})`,
        appUserId,
        attributes: sql`${importedContact.attributes} || excluded.attributes`,
      },
    })
    .returning({ isNew: sql<boolean>`xmax = 0` });
  return written.filter((row) => row.isNew).length;
}

/** Conversations come in, or update their labels, end, contact and people. Answers how many are new. */
async function writeConversations(tx: Transaction, scope: JobScope, items: Of<"conversation">[]) {
  if (items.length === 0) return 0;
  const unique = lastById(items);
  const contacts = await idsOf(
    tx,
    importedContact,
    scope,
    unique.flatMap((item) => [
      ...(item.contactSourceId === null ? [] : [item.contactSourceId]),
      ...item.participantSourceIds,
    ]),
  );
  const written = await tx
    .insert(importedConversation)
    .values(
      unique.map((item) => {
        const contactId =
          item.contactSourceId === null ? null : (contacts.get(item.contactSourceId) ?? null);
        return {
          ...keyOf(scope),
          sourceId: item.sourceId,
          contactId,
          subject: clip(item.subject),
          labels: [...new Set(item.labels.map((name) => name.slice(0, LABEL_NAME_MAX)))],
          startedAt: item.startedAt,
          endedAt: item.endedAt,
        };
      }),
    )
    .onConflictDoUpdate({
      target: [
        importedConversation.workspaceId,
        importedConversation.source,
        importedConversation.sourceAccount,
        importedConversation.sourceId,
      ],
      set: {
        subject: sql`coalesce(excluded.subject, ${importedConversation.subject})`,
        labels: sql`excluded.labels`,
        endedAt: sql`excluded.ended_at`,
        contactId: sql`excluded.contact_id`,
      },
    })
    .returning({
      id: importedConversation.id,
      sourceId: importedConversation.sourceId,
      isNew: sql<boolean>`xmax = 0`,
    });
  const ids = new Map(written.map((row) => [row.sourceId, row.id]));
  await tx
    .delete(importedParticipant)
    .where(
      and(
        eq(importedParticipant.workspaceId, scope.workspaceId),
        inArray(importedParticipant.conversationId, [...ids.values()]),
      ),
    );
  const participants = unique.flatMap((item) =>
    item.participantSourceIds.flatMap((sourceId) => {
      const contactId = contacts.get(sourceId);
      const conversationId = ids.get(item.sourceId);
      return contactId === undefined || conversationId === undefined
        ? []
        : [{ workspaceId: scope.workspaceId, conversationId, contactId }];
    }),
  );
  if (participants.length > 0) {
    await tx.insert(importedParticipant).values(participants).onConflictDoNothing();
  }
  return written.filter((row) => row.isNew).length;
}

/** A known message whose content the tool removed loses its text and files. */
async function clearRemoved(
  tx: Transaction,
  scope: JobScope,
  items: Of<"removedMessage">[],
  out: Written,
) {
  if (items.length === 0) return;
  const cleared = await tx
    .update(importedMessage)
    .set({ body: "" })
    .where(
      inScope(
        importedMessage,
        scope,
        items.map((item) => item.sourceId),
      ),
    )
    .returning({ id: importedMessage.id });
  if (cleared.length === 0) return;
  const files = await tx
    .delete(importedFile)
    .where(
      and(
        eq(importedFile.workspaceId, scope.workspaceId),
        inArray(
          importedFile.messageId,
          cleared.map((row) => row.id),
        ),
      ),
    )
    .returning({ storageKey: importedFile.storageKey });
  out.unused.push(...files.map((file) => file.storageKey));
}

const bodyText = (body: Of<"message">["body"]) =>
  ("html" in body ? htmlText(body.html) : body.text).trim().slice(0, BODY_MAX);

/**
 * New messages come in, and a known one takes the tool's current text and privacy. Answers every
 * written message's ID by source ID, and how many are new.
 */
async function writeMessages(tx: Transaction, scope: JobScope, items: Of<"message">[]) {
  const conversations = await idsOf(
    tx,
    importedConversation,
    scope,
    items.map((item) => item.conversationSourceId),
  );
  const rows = items.flatMap((item) => {
    const conversationId = conversations.get(item.conversationSourceId);
    const body = bodyText(item.body);
    if (conversationId === undefined || (body === "" && item.files.length === 0)) return [];
    const member =
      item.teammateSourceId === null ? undefined : scope.options.teammates[item.teammateSourceId];
    return [
      {
        ...keyOf(scope),
        sourceId: item.sourceId,
        conversationId,
        position: item.position,
        side: item.side,
        authorName: clip(item.authorName, 200),
        operatorId: member ?? null,
        body,
        note: item.note,
        createdAt: item.createdAt,
      },
    ];
  });
  if (rows.length === 0) return { ids: new Map<string, string>(), added: 0 };
  const written = await tx
    .insert(importedMessage)
    .values(lastById(rows))
    .onConflictDoUpdate({
      target: [
        importedMessage.workspaceId,
        importedMessage.source,
        importedMessage.sourceAccount,
        importedMessage.sourceId,
      ],
      set: { note: sql`excluded.note`, body: sql`excluded.body` },
    })
    .returning({
      id: importedMessage.id,
      sourceId: importedMessage.sourceId,
      isNew: sql<boolean>`xmax = 0`,
    });
  return {
    ids: new Map(written.map((row) => [row.sourceId, row.id])),
    added: written.filter((row) => row.isNew).length,
  };
}

/**
 * The files of the page's messages, each within the storage limit, which counts the ones before it in
 * this transaction. The others' objects go back to the caller to delete.
 */
async function writeFiles(
  tx: Transaction,
  scope: JobScope,
  staged: StagedFile[],
  messages: Map<string, string>,
  limits: Limits,
  out: Written,
) {
  for (const file of staged) {
    const messageId = messages.get(file.messageSourceId);
    if (messageId === undefined) {
      out.unused.push(file.storageKey);
      continue;
    }
    if (!(await limits.mayStore(tx, scope.workspaceId, file.byteSize))) {
      out.unused.push(file.storageKey);
      out.skipped.push(skippedEntry(file.ref.name, "storage_full"));
      continue;
    }
    const kept = await tx
      .insert(importedFile)
      .values({
        ...keyOf(scope),
        sourceId: file.ref.sourceId,
        messageId,
        name: file.name,
        contentType: file.contentType,
        byteSize: file.byteSize,
        storageKey: file.storageKey,
      })
      .onConflictDoNothing()
      .returning({ id: importedFile.id });
    if (kept.length === 0) out.unused.push(file.storageKey);
    else out.counts.files = (out.counts.files ?? 0) + 1;
  }
}

/** Labels, saved replies and business hours go to their real tables, through their own checks. */
async function writeSettings(tx: Transaction, scope: JobScope, items: Imported[], out: Written) {
  const { workspaceId } = scope;
  for (const name of new Set(ofKind(items, "label").map((item) => item.name.trim()))) {
    if (name === "") continue;
    const added = await addLabel(tx, workspaceId, { name: name.slice(0, LABEL_NAME_MAX) });
    if (!("error" in added)) out.counts.labels = (out.counts.labels ?? 0) + 1;
    else if (added.error.code === "label_limit")
      out.skipped.push(skippedEntry(name, "label_limit"));
  }
  for (const { shortcut, text } of ofKind(items, "savedReply")) {
    const body = text.trim().slice(0, SAVED_REPLY_BODY_MAX);
    if (!SAVED_REPLY_SHORTCUT.test(shortcut) || body === "") {
      out.skipped.push(skippedEntry(shortcut, "shortcut_invalid"));
      continue;
    }
    const added = await addSavedReply(tx, workspaceId, { shortcut, body });
    if (!("error" in added)) {
      out.counts.savedReplies = (out.counts.savedReplies ?? 0) + 1;
    } else {
      const reason =
        added.error.code === "saved_reply_limit" ? "saved_reply_limit" : "shortcut_taken";
      out.skipped.push(skippedEntry(shortcut, reason));
    }
  }
  for (const { timeZone, week } of ofKind(items, "businessHours")) {
    const hours = BusinessHoursSchema.safeParse({ enabled: true, timeZone, week });
    if (hours.success && (await saveBusinessHoursUnlessSet(tx, workspaceId, hours.data))) {
      out.counts.businessHours = 1;
    } else {
      out.skipped.push(skippedEntry(timeZone, "hours_set"));
    }
  }
}

/**
 * Writes one page in the caller's transaction. `images` are the help articles' stored images, by the
 * address each came from. It writes no conversation, message, visitor or event
 * row, so nothing live sees the import. A rerun updates known rows and counts only new ones.
 */
export async function writePage(
  tx: Transaction,
  scope: JobScope,
  items: Imported[],
  staged: StagedFile[],
  limits: Limits,
  images = new Map<string, string>(),
): Promise<Written> {
  const out: Written = { counts: {}, skipped: [], unused: [] };
  const valid = withValidIds(items);
  const contacts = await writeContacts(tx, scope, ofKind(valid, "contact"));
  const conversations = await writeConversations(tx, scope, ofKind(valid, "conversation"));
  const messages = await writeMessages(tx, scope, ofKind(valid, "message"));
  if (contacts > 0) out.counts.contacts = contacts;
  if (conversations > 0) out.counts.conversations = conversations;
  if (messages.added > 0) out.counts.messages = messages.added;
  await clearRemoved(tx, scope, ofKind(valid, "removedMessage"), out);
  await writeFiles(tx, scope, staged, messages.ids, limits, out);
  const removedFiles = ofKind(valid, "removedFile");
  if (removedFiles.length > 0) {
    const files = await tx
      .delete(importedFile)
      .where(
        inScope(
          importedFile,
          scope,
          removedFiles.map((file) => file.sourceId),
        ),
      )
      .returning({ storageKey: importedFile.storageKey });
    out.unused.push(...files.map((file) => file.storageKey));
  }
  await writeSettings(tx, scope, valid, out);
  await writeHelpCenter(tx, scope, valid, images, out);
  for (const { name, reason } of ofKind(valid, "skipped"))
    out.skipped.push(skippedEntry(name, reason));
  return out;
}

/** The source IDs of these files that are in already, which need no download. */
export async function knownFiles(
  tx: Transaction,
  scope: JobScope,
  sourceIds: string[],
): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const rows = await tx
    .select({ sourceId: importedFile.sourceId })
    .from(importedFile)
    .where(inScope(importedFile, scope, sourceIds));
  return new Set(rows.map((row) => row.sourceId));
}
