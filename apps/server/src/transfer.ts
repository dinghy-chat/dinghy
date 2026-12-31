import { randomBytes, randomUUID } from "node:crypto";
import { type FileHandle, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { firstBareLink } from "../../../packages/widget/src/markdown.ts";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  CAMPAIGN_GAP_HOURS_DEFAULT,
  CAMPAIGN_GAP_HOURS_MAX,
  DEFAULT_REPLY_EMAIL_DELAY_MINUTES,
  LABEL_NAME_MAX,
  LOCALES,
  PINNED_DETAILS_MAX,
  REPLY_EMAIL_DELAYS_MINUTES,
  SAVED_REPLY_BODY_MAX,
  SAVED_REPLY_SHORTCUT,
} from "../../../packages/widget/src/shared.ts";
import { FORMER_MEMBER_NAME } from "./account-delete.ts";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import {
  BadArchiveError,
  entryBytes,
  MAX_ENTRY_BYTES,
  type TarEntry,
  tarEnd,
  tarEntries,
  tarEntry,
  tarHeader,
  tarPadding,
} from "./archive.ts";
import { recordAudit } from "./audit.ts";
import { AutomationsSchema, readAutomations, saveAutomations } from "./automations.ts";
import { BusinessHoursSchema, readBusinessHours, saveBusinessHours } from "./business-hours.ts";
import { variantMessage } from "./campaign-parts.ts";
import { CampaignDefinitionSchema, type CampaignMessage } from "./campaign-schemas.ts";
import { saveTriggerFields } from "./campaigns.ts";
import { ConditionSchema, EVENT_NAME } from "./conditions.ts";
import { newGeneration } from "./db/migrate.ts";
import {
  apiKey,
  article,
  articleVote,
  attachment,
  CAMPAIGN_STATUSES,
  CONVERSATION_STARTERS,
  campaign,
  campaignDay,
  campaignRun,
  contactEvent,
  conversation,
  conversationLabel,
  emailStop,
  HELP_PAGE_PROBLEMS,
  helpCenter,
  helpCollection,
  helpDeleted,
  helpImage,
  helpMiss,
  helpOldPage,
  helpRedirect,
  IF_CONVERSATION_OPEN,
  IMPORT_STATUSES,
  IMPORTED_SIDES,
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importedParticipant,
  importJob,
  LABEL_COLORS,
  label,
  MESSAGE_KINDS,
  message,
  OUTBOUND_SHOWS,
  OUTBOUND_STATUS_REASONS,
  OUTBOUND_STATUSES,
  operator,
  outboundDedupe,
  outboundMessage,
  pageView,
  SENDER_KINDS,
  START_CONVERSATION,
  savedReply,
  visitor,
  widgetLanguage,
  widgetSettings,
  workspace,
  workspaceLogo,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, readSlowly, type Transaction, withWorkspace } from "./db/tenant.ts";
import { errorAnswer, failure, MEMBER_ERRORS } from "./errors.ts";
import { allowedFileName, FILE_TYPE, FILENAME_INPUT_MAX } from "./files.ts";
import { FolderUrl, Hostname, Locale, PATH_MAX, Slug } from "./help/addresses.ts";
import { ensureCenter, newHostnameToken, readCenter } from "./help/center.ts";
import { changedDesign, DesignChange, readDesign } from "./help/design.ts";
import { checkImage } from "./help/images.ts";
import { sha256Hex } from "./identity.ts";
import { IMPORT_KINDS, SKIP_REASONS } from "./imports/types.ts";
import { ClientId, CONTACT_ATTRIBUTES_MAX_BYTES, DedupeKey, PINNED_NAME_MAX } from "./inputs.ts";
import {
  PAGE_PATH_MAX,
  PAGE_TITLE_MAX,
  PageContextSchema,
  StoredPageContextSchema,
} from "./journey.ts";
import { BadJsonError, type JsonPart, readJsonObject } from "./json-stream.ts";
import { workspaceParams } from "./member.ts";
import { markHistoryRead } from "./messages.ts";
import { ButtonSchema, ChosenButtonSchema, OutboundMetadataSchema } from "./outbound-schemas.ts";
import { type RateLimit, tooManyRequests } from "./rate-limit.ts";
import type { ObjectStore } from "./storage.ts";
import {
  PUBLIC_IMAGE_MAX_BYTES,
  processImage,
  processLogo,
  putWithSmall,
  smallCopy,
} from "./uploads.ts";
import { WidgetSettingsSchema } from "./widget-settings.ts";

const VERSION = 1;
const JSON_NAME = "export.json";
// Files too, under the name archives had when they held only images.
const UPLOAD_PREFIX = "images/";
/** The files of imported history. */
const IMPORTED_PREFIX = "imported-files/";
/** The images of help articles. */
const HELP_PREFIX = "help-images/";
const INSERT_BATCH = 500;
/** An export reads this many rows at a time, so no page keeps the server from its chats for long. */
const EXPORT_PAGE = 500;
// Dates stay as ISO text and sequences as decimal text, because JSON numbers cannot hold a bigint.
const date = z.iso.datetime({ offset: true });
const nullableDate = date.nullable();
const seq = z.string().regex(/^\d{1,18}$/);
const id = z.uuid();
const memberEmail = z.email();
// Account deletion retains an author row. Its placeholder must match the ID on that row.
const erasedEmail = (operatorId: string) => `deleted-${operatorId.toLowerCase()}@invalid`;

/** A row's free JSON. Four times what the API lets a contact hold, for rows from before that limit. */
const ROW_JSON_MAX_BYTES = 4 * CONTACT_ATTRIBUTES_MAX_BYTES;
const rowJson = z
  .unknown()
  .refine((value) => Buffer.byteLength(JSON.stringify(value) ?? "") <= ROW_JSON_MAX_BYTES);

const SOURCE_TEXT_MAX = 1000;
const sourceText = z.string().min(1).max(SOURCE_TEXT_MAX);
/** An imported row's own ID and its key in the tool it came from. */
const sourceKey = { id, source: sourceText, sourceAccount: sourceText, sourceId: sourceText };

/** An address of the help center, with no domain. */
const helpPath = z
  .string()
  .max(PATH_MAX)
  .regex(/^\/(?!\/)\S*$/);
/** What a help article and a category share. */
const helpEntry = {
  locale: Locale.default("en"),
  groupId: id.optional(),
  position: z.number().int().default(0),
  code: z
    .string()
    .regex(/^[a-z0-9]{1,100}$/)
    .nullable()
    .default(null),
  path: helpPath.nullable().default(null),
  sourceId: sourceText.nullable().default(null),
  importedHash: z.string().max(128).nullable().default(null),
};

/** An import may come from another machine, so nothing in the file is trusted. */
const ExportFile = z.strictObject({
  version: z.literal(VERSION),
  workspace: z.strictObject({
    id,
    name: z.string().min(1).max(200),
    publicKey: z.string().regex(/^wk_[A-Za-z0-9_-]{1,128}$/),
    allowedOrigins: z.array(z.string().max(300)).max(200),
    eventSeq: seq,
    feedGeneration: z.number().int().min(1).max(999_999_999),
    // A file from before the typing preview, the sound or files in the chat has no key, and each
    // starts on.
    widget: WidgetSettingsSchema.extend({
      typingPreview: z.boolean().default(true),
      sound: z.boolean().default(true),
      transcript: z.boolean().default(true),
      visitorFiles: z.boolean().default(true),
      // Off, as a workspace from before ratings keeps on upgrade.
      rating: z.boolean().default(false),
      // English, as a workspace from before languages keeps on upgrade.
      language: z.enum(widgetLanguage.enumValues).default("en"),
    }),
    // A file from before business hours has none, and an install that never saved them has null.
    businessHours: BusinessHoursSchema.nullable().default(null),
    replyEmailDelayMinutes: z
      .literal(REPLY_EMAIL_DELAYS_MINUTES)
      .default(DEFAULT_REPLY_EMAIL_DELAY_MINUTES),
    // A file from before campaigns has none of these: they run, with the default gap.
    campaignsPausedAt: nullableDate.default(null),
    campaignsPausedBy: z.string().max(200).nullable().default(null),
    campaignGapHours: z
      .number()
      .int()
      .min(0)
      .max(CAMPAIGN_GAP_HOURS_MAX)
      .default(CAMPAIGN_GAP_HOURS_DEFAULT),
    // A file from before pinned details has none.
    pinnedDetails: z
      .array(z.string().min(1).max(PINNED_NAME_MAX))
      .max(PINNED_DETAILS_MAX)
      .default([]),
    // In base64, or null with no logo. A file from a release before logos has no key at all.
    logo: z
      .base64()
      .max(Math.ceil(PUBLIC_IMAGE_MAX_BYTES / 3) * 4)
      .nullable()
      .default(null),
    createdAt: date,
  }),
  members: z.array(
    z
      .strictObject({
        id,
        name: z.string().min(1).max(200),
        email: z.string().max(320),
        role: z.enum(["owner", "admin", "member"]),
        removedAt: nullableDate,
        alertEmail: z.boolean(),
        createdAt: date,
      })
      .refine(
        (member) =>
          (member.removedAt !== null && member.email === erasedEmail(member.id)) ||
          memberEmail.safeParse(member.email).success,
      )
      .transform((member) => ({ ...member, email: member.email.toLowerCase() })),
  ),
  // Without their tokens, which never leave the server, so an import has them revoked. They stay
  // so that the replies they sent keep their author name.
  apiKeys: z.array(
    z.strictObject({
      id,
      name: z.string().min(1).max(60),
      createdBy: id,
      lastUsedAt: nullableDate,
      revokedAt: nullableDate,
      createdAt: date,
    }),
  ),
  visitors: z.array(
    z.strictObject({
      id,
      userId: z.string().max(512).nullable(),
      tokenHash: z.string().max(128).nullable(),
      email: z.string().max(320).nullable(),
      name: z.string().max(100).nullable(),
      attributes: rowJson,
      pageContext: PageContextSchema.nullable(),
      lastReadSeq: seq,
      // A file from before support email has none.
      emailedSeq: seq.default("0"),
      blockedAt: nullableDate,
      device: z.string().max(100).nullable(),
      lastPage: z.string().max(PAGE_PATH_MAX).nullable(),
      lastSeenAt: nullableDate,
      // A file from before contacts has none of these.
      note: z.string().max(5000).nullable().default(null),
      country: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .nullable()
        .default(null),
      timeZone: z.string().max(64).nullable().default(null),
      // A file from before languages has none.
      locale: z.enum(LOCALES).nullable().default(null),
      // A file from before test visitors has none.
      isTest: z.boolean().default(false),
      createdAt: date,
    }),
  ),
  conversations: z.array(
    z.strictObject({
      id,
      visitorId: id,
      status: z.enum(["open", "closed"]),
      assigneeOperatorId: id.nullable(),
      snoozedAt: nullableDate.default(null),
      snoozedUntil: nullableDate.default(null),
      startedPage: z.string().max(PAGE_PATH_MAX).nullable(),
      // A file from before bot handoffs has neither.
      humanSince: nullableDate.default(null),
      handoffByApiKeyId: id.nullable().default(null),
      startedBy: z.enum(CONVERSATION_STARTERS),
      // A file from before transcripts started at the last sent one has none.
      transcriptSentSeq: seq.nullable().default(null),
      visitorReadSeq: seq.default("0"),
      createdAt: date,
      updatedAt: date,
    }),
  ),
  messages: z.array(
    z.strictObject({
      id,
      conversationId: id,
      seq,
      kind: z.enum(MESSAGE_KINDS),
      authorOperatorId: id.nullable(),
      authorVisitorId: id.nullable(),
      authorApiKeyId: id.nullable(),
      clientId: z.string().max(128),
      body: z.string().max(100_000).nullable(),
      metadata: rowJson,
      // Missing from files made before quotes, edits and deletes.
      replyToMessageId: id.nullable().optional(),
      editedAt: date.nullable().optional(),
      deletedAt: date.nullable().optional(),
      readAt: date.nullable().optional(),
      createdAt: date,
    }),
  ),
  attachments: z.array(
    z.union([
      // A file from before files in the chat has no kind, and holds only images.
      z.strictObject({
        id,
        messageId: id,
        createdAt: date,
        kind: z.literal("image").default("image"),
      }),
      z.strictObject({
        id,
        messageId: id,
        createdAt: date,
        kind: z.literal("file"),
        filename: z.string().max(FILENAME_INPUT_MAX),
      }),
    ]),
  ),
  emailStops: z.array(z.strictObject({ addressHash: z.string().max(128), createdAt: date })),
  // A file from before saved replies has none.
  savedReplies: z
    .array(
      z.strictObject({
        id,
        shortcut: z.string().regex(SAVED_REPLY_SHORTCUT),
        body: z.string().max(SAVED_REPLY_BODY_MAX),
        updatedAt: date,
      }),
    )
    .default([]),
  // A file from before help articles has none.
  articles: z
    .array(
      z.strictObject({
        id,
        // A file from before the public help center has only the title, the body and the dates.
        ...helpEntry,
        collectionId: id.nullable().default(null),
        title: z.string().max(ARTICLE_TITLE_MAX),
        description: z.string().max(1000).default(""),
        body: z.string().max(ARTICLE_BODY_MAX),
        publishedAt: date.nullable(),
        updatedAt: date,
      }),
    )
    .default([]),
  // Null in a file from before the public help center, and for a workspace that never set one up.
  helpCenter: z
    .strictObject({
      slug: Slug,
      name: z.string().min(1).max(200),
      isPublic: z.boolean(),
      isIndexed: z.boolean(),
      defaultLocale: Locale,
      hostname: Hostname.nullable(),
      folderUrl: FolderUrl.nullable(),
      formerOrigin: z
        .url({ protocol: /^https$/ })
        .max(500)
        .nullable(),
      // A file from before the templates has none.
      design: DesignChange.default({}),
      createdAt: date,
    })
    .nullable()
    .default(null),
  helpCategories: z
    .array(
      z.strictObject({
        id,
        ...helpEntry,
        parentId: id.nullable(),
        name: z.string().min(1).max(200),
        description: z.string().max(1000),
        createdAt: date,
        updatedAt: date,
      }),
    )
    .default([]),
  helpRedirects: z
    .array(
      z.strictObject({
        path: helpPath,
        target: z
          .string()
          .max(PATH_MAX)
          .regex(/^(?:\/(?!\/)|https?:\/\/)\S*$/i),
        createdAt: date,
      }),
    )
    .default([]),
  helpImages: z
    .array(z.strictObject({ id, sourceUrl: z.string().max(4000).nullable(), createdAt: date }))
    .default([]),
  articleVotes: z
    .array(
      z.strictObject({
        articleId: id,
        helped: z.number().int().min(0),
        notHelped: z.number().int().min(0),
      }),
    )
    .default([]),
  helpSearches: z
    .array(
      z.strictObject({
        locale: Locale,
        query: z.string().min(1).max(200),
        times: z.number().int().min(1),
        lastAt: date,
      }),
    )
    .default([]),
  helpOldPages: z
    .array(
      z.strictObject({
        path: helpPath,
        title: z.string().max(ARTICLE_TITLE_MAX),
        problems: z.array(z.enum(HELP_PAGE_PROBLEMS)).nullable(),
        checkedAt: nullableDate,
      }),
    )
    .default([]),
  helpDeleted: z
    .array(z.strictObject({ sourceId: z.string().max(1000), path: helpPath.nullable() }))
    .default([]),
  // Null in a file from before them, and for a workspace that never set any.
  automations: AutomationsSchema.nullable().default(null),
  // A file from before labels has neither.
  labels: z
    .array(
      z.strictObject({
        id,
        name: z.string().min(1).max(LABEL_NAME_MAX),
        color: z.enum(LABEL_COLORS),
        createdAt: date,
      }),
    )
    .default([]),
  conversationLabels: z
    .array(z.strictObject({ conversationId: id, labelId: id, createdAt: date }))
    .default([]),
  outboundMessages: z.array(
    z.strictObject({
      id,
      visitorId: id,
      authorOperatorId: id.nullable(),
      authorApiKeyId: id.nullable(),
      via: z.literal("mcp").nullable(),
      senderKind: z.enum(SENDER_KINDS),
      senderOperatorId: id.nullable(),
      body: z.string().max(100_000).nullable(),
      buttons: z.array(ButtonSchema),
      chosenButton: ChosenButtonSchema.nullable(),
      metadata: OutboundMetadataSchema,
      startConversation: z.enum(START_CONVERSATION),
      show: z.enum(OUTBOUND_SHOWS),
      ifConversationOpen: z.enum(IF_CONVERSATION_OPEN),
      assignOnReply: z.boolean(),
      sendEmail: z.boolean(),
      dedupeKey: DedupeKey.nullable(),
      clientId: ClientId,
      status: z.enum(OUTBOUND_STATUSES),
      statusReason: z.enum(OUTBOUND_STATUS_REASONS).nullable(),
      sendAt: date,
      unless: ConditionSchema.nullable(),
      expiresAt: nullableDate,
      dueAt: nullableDate,
      deliveredAt: nullableDate,
      readAt: nullableDate,
      repliedAt: nullableDate,
      dismissedAt: nullableDate,
      cancelledAt: nullableDate,
      conversationId: id.nullable(),
      messageId: id.nullable(),
      // A file from before campaigns has none of these.
      campaignId: id.nullable().default(null),
      campaignRunId: id.nullable().default(null),
      variant: z.string().max(64).nullable().default(null),
      fromCode: z.boolean().default(false),
      sentAt: nullableDate.default(null),
      goalReachedAt: nullableDate.default(null),
      emailIfUnreadAt: nullableDate.default(null),
      createdAt: date,
    }),
  ),
  outboundDedupe: z.array(
    z.strictObject({ visitorId: id, dedupeKey: DedupeKey, outboundMessageId: id }),
  ),
  campaigns: z
    .array(
      z.strictObject({
        id,
        status: z.enum(CAMPAIGN_STATUSES),
        definition: CampaignDefinitionSchema,
        version: z.number().int().min(1),
        authorOperatorId: id.nullable(),
        authorApiKeyId: id.nullable(),
        createdAt: date,
        updatedAt: date,
        liveAt: nullableDate,
        endedAt: nullableDate,
      }),
    )
    .default([]),
  campaignRuns: z
    .array(
      z.strictObject({
        id,
        campaignId: id,
        occurrence: date,
        cursor: id.nullable(),
        finishedAt: nullableDate,
        createdAt: date,
      }),
    )
    .default([]),
  campaignDays: z
    .array(
      z.strictObject({
        campaignId: id,
        day: z.iso.date(),
        variant: z.string().max(64),
        entered: z.number().int().min(0),
        sent: z.number().int().min(0),
        delivered: z.number().int().min(0),
        read: z.number().int().min(0),
        replied: z.number().int().min(0),
        dismissed: z.number().int().min(0),
        goalReached: z.number().int().min(0),
        conversationsStarted: z.number().int().min(0),
        clicks: z.record(z.string(), z.number().int().min(0)),
      }),
    )
    .default([]),
  contactEvents: z
    .array(
      z.strictObject({
        visitorId: id,
        name: z.string().regex(EVENT_NAME),
        count: z.number().int().min(0),
        firstAt: date,
        lastAt: date,
        recentIds: z.array(z.string().max(100)).max(20),
      }),
    )
    .default([]),
  pageViews: z.array(
    z.strictObject({
      visitorId: id,
      path: z.string().max(PAGE_PATH_MAX),
      title: z.string().max(PAGE_TITLE_MAX).nullable(),
      viewedAt: date,
    }),
  ),
  importJobs: z
    .array(
      z.strictObject({
        id,
        source: sourceText,
        sourceAccount: sourceText,
        status: z.enum(IMPORT_STATUSES).exclude(["running"]),
        options: z.strictObject({
          bring: z.array(z.enum(IMPORT_KINDS)),
          teammates: z.record(z.string().max(SOURCE_TEXT_MAX), id),
          appUserIdsConfirmed: z.boolean(),
        }),
        counts: z.record(z.string().max(40), z.number().int().min(0)),
        skipped: z.array(
          z.strictObject({ name: z.string().max(1000), reason: z.enum(SKIP_REASONS) }),
        ),
        error: z.string().max(1000).nullable(),
        createdBy: id,
        createdAt: date,
        finishedAt: nullableDate,
      }),
    )
    .default([]),
  importedContacts: z
    .array(
      z.strictObject({
        ...sourceKey,
        email: z.string().max(320).nullable(),
        name: z.string().max(1000).nullable(),
        appUserId: z.string().max(512).nullable(),
        attributes: z.record(z.string().max(100), z.string().max(1000)),
        createdAt: date,
      }),
    )
    .default([]),
  importedConversations: z
    .array(
      z.strictObject({
        ...sourceKey,
        contactId: id.nullable(),
        subject: z.string().max(1000).nullable(),
        labels: z.array(z.string().max(LABEL_NAME_MAX)),
        startedAt: date,
        endedAt: nullableDate,
      }),
    )
    .default([]),
  importedParticipants: z.array(z.strictObject({ conversationId: id, contactId: id })).default([]),
  importedFiles: z
    .array(
      z.strictObject({
        ...sourceKey,
        messageId: id,
        // Null for an image.
        name: z.string().max(FILENAME_INPUT_MAX).nullable(),
        createdAt: date,
      }),
    )
    .default([]),
  importedMessages: z
    .array(
      z.strictObject({
        ...sourceKey,
        conversationId: id,
        position: z.number().int(),
        side: z.enum(IMPORTED_SIDES),
        authorName: z.string().max(1000).nullable(),
        operatorId: id.nullable(),
        body: z.string().max(100_000),
        note: z.boolean(),
        createdAt: date,
      }),
    )
    .default([]),
});

type ExportData = z.infer<typeof ExportFile>;

/**
 * The tables that can hold more rows than fit in memory. An import reads these a batch at a time, in
 * the file's order, so each table comes after the ones it names.
 */
const LargeTables = ExportFile.pick({
  articles: true,
  visitors: true,
  conversations: true,
  messages: true,
  conversationLabels: true,
  outboundMessages: true,
  outboundDedupe: true,
  contactEvents: true,
  pageViews: true,
  importedContacts: true,
  importedConversations: true,
  importedParticipants: true,
  importedMessages: true,
});
type LargeData = z.infer<typeof LargeTables>;
type LargeTable = keyof LargeData;
/** The rest of the file, which an import holds whole. */
type SmallData = Omit<ExportData, LargeTable>;

const iso = (value: Date) => value.toISOString();
const isoOrNull = (value: Date | null) => (value === null ? null : value.toISOString());
const dateOrNull = (value: string | null | undefined) => (value == null ? null : new Date(value));

type MessageRow = typeof message.$inferSelect;

/** A note's metadata with the members it mentions named by their IDs on this server. */
type OperatorRefs = {
  mentions?: unknown;
  handoff?: unknown;
  outbound?: { sender?: unknown };
};

const Handoff = z.looseObject({ operatorId: id.nullable() });

/** A message's metadata with every operator it names moved to the operator's ID here. */
function withMappedOperators(metadata: unknown, mapOperator: (exported: string) => string | null) {
  const { mentions, handoff: rawHandoff, outbound, ...rest } = metadata as OperatorRefs;
  const handoff = rawHandoff === undefined ? undefined : checked(Handoff, rawHandoff);
  const sender = outbound?.sender;
  return {
    ...rest,
    ...(Array.isArray(mentions) && { mentions: mentions.map((one) => mapOperator(String(one))) }),
    ...(handoff !== undefined && {
      handoff: {
        ...handoff,
        operatorId: handoff.operatorId === null ? null : mapOperator(handoff.operatorId),
      },
    }),
    ...(outbound !== undefined && {
      outbound: {
        ...outbound,
        sender:
          typeof sender === "object" && sender !== null && "operatorId" in sender
            ? { operatorId: mapOperator(String(sender.operatorId)) }
            : sender,
      },
    }),
  };
}

const ImportedLink = z.object({
  url: z.string(),
  title: z.string(),
  image: z.object({ attachmentId: id }).nullable(),
});

const ImportedImage = z.looseObject({ attachmentId: id });

/** A message's metadata whose image says if this server has its small copy. An export holds none. */
function withOwnSmallCopy(metadata: Record<string, unknown>, smallCopies: ReadonlySet<string>) {
  const { data: image } = ImportedImage.safeParse(metadata.image);
  if (image === undefined) return metadata;
  const { hasSmall: _theirs, ...rest } = image;
  const hasSmall = smallCopies.has(image.attachmentId);
  return { ...metadata, image: { ...rest, ...(hasSmall && { hasSmall }) } };
}

/**
 * A message's metadata with its link's card only when the card is for the body's first bare link,
 * as a reply's is, so the apps open only a web address. Its thumbnail stays only when it is one of
 * the message's own imported images, keyed by `messageId/attachmentId`.
 */
function withCheckedLink(
  { link, ...metadata }: Record<string, unknown>,
  row: { id: string; body: string | null },
  images: Map<string, { width: number; height: number }>,
) {
  const card = ImportedLink.safeParse(link);
  const isFirstLink = card.success && firstBareLink(row.body ?? "") === card.data.url;
  if (!isFirstLink || !URL.canParse(card.data.url)) return metadata;
  const { image, ...shown } = card.data;
  const size = image === null ? undefined : images.get(`${row.id}/${image.attachmentId}`);
  return {
    ...metadata,
    link: { ...shown, image: image && size ? { attachmentId: image.attachmentId, ...size } : null },
  };
}

const messageJson = (row: MessageRow): LargeData["messages"][number] => ({
  id: row.id,
  conversationId: row.conversationId,
  seq: row.seq.toString(),
  kind: row.kind,
  authorOperatorId: row.authorOperatorId,
  authorVisitorId: row.authorVisitorId,
  authorApiKeyId: row.authorApiKeyId,
  clientId: row.clientId,
  body: row.body,
  metadata: row.metadata,
  replyToMessageId: row.replyToMessageId,
  editedAt: isoOrNull(row.editedAt),
  deletedAt: isoOrNull(row.deletedAt),
  readAt: isoOrNull(row.readAt),
  createdAt: iso(row.createdAt),
});

/**
 * A large table's rows, in pages. One cursor reads the whole table in the order of the disk, which
 * takes less than looking each page up in an index. Only messages need an order.
 */
async function* pages<Table extends PgTable & { workspaceId: PgColumn }, View>(
  tx: Transaction,
  workspaceId: string,
  table: Table,
  view: (row: Table["$inferSelect"]) => View,
  order: PgColumn[] = [],
): AsyncGenerator<View[]> {
  const columns = Object.entries(getTableColumns<PgTable>(table));
  const rows = tx
    .select()
    .from(table as PgTable)
    .where(eq(table.workspaceId, workspaceId))
    .orderBy(...order);
  await tx.execute(sql`declare export_rows no scroll cursor for ${rows}`);
  for (;;) {
    const page = await tx.execute(sql`fetch ${sql.raw(String(EXPORT_PAGE))} from export_rows`);
    if (page.rows.length === 0) break;
    yield page.rows.map((raw) =>
      // As the query builder maps its own rows.
      view(
        Object.fromEntries(
          columns.map(([key, column]) => {
            const value = raw[column.name];
            return [key, value === null ? null : column.mapFromDriverValue(value)];
          }),
        ),
      ),
    );
  }
  await tx.execute(sql`close export_rows`);
}

/** Writes one JSON object, as one JSON.stringify of it whole would. */
async function writeJson(
  file: FileHandle,
  parts: SmallData & {
    [Key in LargeTable]: AsyncIterable<LargeData[Key]>;
  },
) {
  let before = "{";
  for (const [key, part] of Object.entries(parts)) {
    await file.appendFile(`${before}${JSON.stringify(key)}:`);
    before = ",";
    if (typeof part !== "object" || part === null || !(Symbol.asyncIterator in part)) {
      await file.appendFile(JSON.stringify(part));
      continue;
    }
    let beforeRows = "[";
    for await (const rows of part) {
      await file.appendFile(`${beforeRows}${JSON.stringify(rows).slice(1, -1)}`);
      beforeRows = ",";
    }
    await file.appendFile(beforeRows === "[" ? "[]" : "]");
  }
  await file.appendFile("}");
}

const helpEntryJson = (
  row: Pick<
    typeof article.$inferSelect,
    "locale" | "groupId" | "position" | "code" | "path" | "sourceId" | "importedHash"
  >,
) => ({
  locale: row.locale,
  groupId: row.groupId,
  position: row.position,
  code: row.code,
  path: row.path,
  sourceId: row.sourceId,
  importedHash: row.importedHash,
});

/** Where the stored files of an export are, by the ID of their row. */
interface StoredKeys {
  storageKeys: Map<string, string>;
  importedKeys: Map<string, string>;
  helpKeys: Map<string, string>;
}

/**
 * Writes one workspace's data at one moment to `file`, as its JSON. The repeatable read means a send
 * cannot split the result. Returns where its images and files are, or null with no such workspace.
 */
async function writeWorkspace(
  db: Database,
  workspaceId: string,
  file: FileHandle,
): Promise<StoredKeys | null> {
  return readSlowly(
    db,
    workspaceId,
    async (tx) => {
      const [space] = await tx.select().from(workspace).where(eq(workspace.id, workspaceId));
      if (space === undefined) return null;
      const [logo] = await tx
        .select({ data: workspaceLogo.data })
        .from(workspaceLogo)
        .where(eq(workspaceLogo.workspaceId, workspaceId));
      const [widget] = await tx
        .select()
        .from(widgetSettings)
        .where(eq(widgetSettings.workspaceId, workspaceId));
      if (widget === undefined) return null;
      const hours = await readBusinessHours(tx, workspaceId);
      const {
        workspaceId: _workspace,
        logoUpdatedAt: _logo,
        customizedAt: _customized,
        ...look
      } = widget;
      const members = await tx
        .select({
          id: operator.id,
          name: operator.name,
          email: operator.email,
          role: workspaceMember.role,
          removedAt: workspaceMember.removedAt,
          alertEmail: workspaceMember.alertEmail,
          createdAt: workspaceMember.createdAt,
        })
        .from(workspaceMember)
        .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
        .where(eq(workspaceMember.workspaceId, workspaceId));
      const keys = await tx.select().from(apiKey).where(eq(apiKey.workspaceId, workspaceId));
      const attachments = await tx
        .select()
        .from(attachment)
        .where(eq(attachment.workspaceId, workspaceId));
      const stops = await tx.select().from(emailStop).where(eq(emailStop.workspaceId, workspaceId));
      const replies = await tx
        .select()
        .from(savedReply)
        .where(eq(savedReply.workspaceId, workspaceId));
      const center = await readCenter(tx, workspaceId);
      const categories = await tx
        .select()
        .from(helpCollection)
        .where(eq(helpCollection.workspaceId, workspaceId))
        // Each category before its sections, which name it.
        .orderBy(sql`${helpCollection.parentId} is not null`);
      const redirects = await tx
        .select()
        .from(helpRedirect)
        .where(eq(helpRedirect.workspaceId, workspaceId));
      const helpImages = await tx
        .select()
        .from(helpImage)
        .where(eq(helpImage.workspaceId, workspaceId));
      const votes = await tx
        .select()
        .from(articleVote)
        .where(eq(articleVote.workspaceId, workspaceId));
      const searches = await tx
        .select()
        .from(helpMiss)
        .where(eq(helpMiss.workspaceId, workspaceId));
      const oldPages = await tx
        .select()
        .from(helpOldPage)
        .where(eq(helpOldPage.workspaceId, workspaceId));
      const deleted = await tx
        .select({ sourceId: helpDeleted.sourceId, path: helpDeleted.path })
        .from(helpDeleted)
        .where(eq(helpDeleted.workspaceId, workspaceId));
      const automations = await readAutomations(tx, workspaceId);
      const labels = await tx.select().from(label).where(eq(label.workspaceId, workspaceId));
      const campaigns = await tx
        .select()
        .from(campaign)
        .where(eq(campaign.workspaceId, workspaceId));
      const runs = await tx
        .select()
        .from(campaignRun)
        .where(eq(campaignRun.workspaceId, workspaceId));
      const days = await tx
        .select()
        .from(campaignDay)
        .where(eq(campaignDay.workspaceId, workspaceId));
      const jobs = await tx.select().from(importJob).where(eq(importJob.workspaceId, workspaceId));
      const files = await tx
        .select()
        .from(importedFile)
        .where(eq(importedFile.workspaceId, workspaceId));
      const exportedAt = new Date();
      await writeJson(file, {
        version: VERSION,
        // The signing secret stays out. An export travels, and that secret signs in any user.
        workspace: {
          id: space.id,
          name: space.name,
          publicKey: space.publicKey,
          allowedOrigins: space.allowedOrigins,
          eventSeq: space.eventSeq.toString(),
          feedGeneration: space.feedGeneration,
          widget: look,
          businessHours: hours ?? null,
          campaignsPausedAt: isoOrNull(space.campaignsPausedAt),
          campaignsPausedBy: space.campaignsPausedBy,
          replyEmailDelayMinutes: space.replyEmailDelayMinutes,
          campaignGapHours: space.campaignGapHours,
          pinnedDetails: space.pinnedDetails,
          logo: logo === undefined ? null : Buffer.from(logo.data).toString("base64"),
          createdAt: iso(space.createdAt),
        },
        members: members.map((row) => ({
          ...row,
          removedAt: isoOrNull(row.removedAt),
          createdAt: iso(row.createdAt),
        })),
        apiKeys: keys.map((row) => ({
          id: row.id,
          name: row.name,
          createdBy: row.createdBy,
          lastUsedAt: isoOrNull(row.lastUsedAt),
          revokedAt: isoOrNull(row.revokedAt),
          createdAt: iso(row.createdAt),
        })),
        visitors: pages(tx, workspaceId, visitor, (row) => ({
          id: row.id,
          userId: row.userId,
          tokenHash: row.tokenHash,
          email: row.email,
          name: row.name,
          attributes: row.attributes,
          pageContext: StoredPageContextSchema.parse(row.pageContext),
          lastReadSeq: row.lastReadSeq.toString(),
          emailedSeq: row.emailedSeq.toString(),
          blockedAt: isoOrNull(row.blockedAt),
          device: row.device,
          lastPage: row.lastPage,
          lastSeenAt: isoOrNull(row.lastSeenAt),
          note: row.note,
          country: row.country,
          timeZone: row.timeZone,
          locale: row.locale,
          isTest: row.isTest,
          createdAt: iso(row.createdAt),
        })),
        conversations: pages(tx, workspaceId, conversation, (row) => ({
          id: row.id,
          visitorId: row.visitorId,
          status: row.status,
          assigneeOperatorId: row.assigneeOperatorId,
          snoozedAt: isoOrNull(row.snoozedAt),
          snoozedUntil: isoOrNull(row.snoozedUntil),
          startedPage: row.startedPage,
          humanSince: isoOrNull(row.humanSince),
          handoffByApiKeyId: row.handoffByApiKeyId,
          startedBy: row.startedBy,
          transcriptSentSeq: row.transcriptSentSeq?.toString() ?? null,
          visitorReadSeq: row.visitorReadSeq.toString(),
          createdAt: iso(row.createdAt),
          updatedAt: iso(row.updatedAt),
        })),
        messages: pages(tx, workspaceId, message, messageJson, [message.seq]),
        attachments: attachments.map((row) => ({
          id: row.id,
          messageId: row.messageId,
          createdAt: iso(row.createdAt),
          ...(row.filename === null
            ? { kind: "image" as const }
            : { kind: "file" as const, filename: row.filename }),
        })),
        emailStops: stops.map((row) => ({
          addressHash: row.addressHash,
          createdAt: iso(row.createdAt),
        })),
        savedReplies: replies.map((row) => ({
          id: row.id,
          shortcut: row.shortcut,
          body: row.body,
          updatedAt: iso(row.updatedAt),
        })),
        articles: pages(tx, workspaceId, article, (row) => ({
          id: row.id,
          ...helpEntryJson(row),
          collectionId: row.collectionId,
          title: row.title,
          description: row.description,
          body: row.body,
          publishedAt: isoOrNull(row.publishedAt),
          updatedAt: iso(row.updatedAt),
        })),
        // Without the proof of its domain, which the next server asks for again.
        helpCenter:
          center === null
            ? null
            : {
                slug: center.slug,
                name: center.name,
                isPublic: center.isPublic,
                isIndexed: center.isIndexed,
                defaultLocale: center.defaultLocale,
                hostname: center.hostname,
                folderUrl: center.folderUrl,
                formerOrigin: center.formerOrigin,
                design: center.design,
                createdAt: iso(center.createdAt),
              },
        helpCategories: categories.map((row) => ({
          id: row.id,
          ...helpEntryJson(row),
          parentId: row.parentId,
          name: row.name,
          description: row.description,
          createdAt: iso(row.createdAt),
          updatedAt: iso(row.updatedAt),
        })),
        helpRedirects: redirects.map(({ workspaceId: _workspace, ...row }) => ({
          ...row,
          createdAt: iso(row.createdAt),
        })),
        helpImages: helpImages.map((row) => ({
          id: row.id,
          sourceUrl: row.sourceUrl,
          createdAt: iso(row.createdAt),
        })),
        articleVotes: votes.map(({ workspaceId: _workspace, ...row }) => row),
        helpSearches: searches.map(({ workspaceId: _workspace, ...row }) => ({
          ...row,
          lastAt: iso(row.lastAt),
        })),
        helpOldPages: oldPages.map(({ workspaceId: _workspace, ...row }) => ({
          ...row,
          checkedAt: isoOrNull(row.checkedAt),
        })),
        helpDeleted: deleted,
        automations,
        labels: labels.map((row) => ({
          id: row.id,
          name: row.name,
          color: row.color,
          createdAt: iso(row.createdAt),
        })),
        conversationLabels: pages(tx, workspaceId, conversationLabel, (row) => ({
          conversationId: row.conversationId,
          labelId: row.labelId,
          createdAt: iso(row.createdAt),
        })),
        outboundMessages: pages(
          tx,
          workspaceId,
          outboundMessage,
          ({ workspaceId: _workspace, ...row }) => ({
            ...row,
            sendAt: iso(row.sendAt),
            expiresAt: isoOrNull(row.expiresAt),
            dueAt: isoOrNull(row.dueAt),
            deliveredAt: isoOrNull(row.deliveredAt),
            readAt: isoOrNull(row.readAt),
            repliedAt: isoOrNull(row.repliedAt),
            dismissedAt: isoOrNull(row.dismissedAt),
            cancelledAt: isoOrNull(row.cancelledAt),
            sentAt: isoOrNull(row.sentAt),
            goalReachedAt: isoOrNull(row.goalReachedAt),
            emailIfUnreadAt: isoOrNull(row.emailIfUnreadAt),
            createdAt: iso(row.createdAt),
          }),
        ),
        outboundDedupe: pages(
          tx,
          workspaceId,
          outboundDedupe,
          ({ workspaceId: _workspace, ...row }) => row,
        ),
        // The key and the name are in the definition.
        campaigns: campaigns.map(({ workspaceId: _workspace, key: _key, name: _name, ...row }) => ({
          ...row,
          createdAt: iso(row.createdAt),
          updatedAt: iso(row.updatedAt),
          liveAt: isoOrNull(row.liveAt),
          endedAt: isoOrNull(row.endedAt),
        })),
        campaignRuns: runs.map(({ workspaceId: _workspace, ...row }) => ({
          ...row,
          occurrence: iso(row.occurrence),
          finishedAt: isoOrNull(row.finishedAt),
          createdAt: iso(row.createdAt),
        })),
        campaignDays: days.map(({ workspaceId: _workspace, ...row }) => row),
        contactEvents: pages(
          tx,
          workspaceId,
          contactEvent,
          ({ workspaceId: _workspace, ...row }) => ({
            ...row,
            firstAt: iso(row.firstAt),
            lastAt: iso(row.lastAt),
          }),
        ),
        pageViews: pages(tx, workspaceId, pageView, (row) => ({
          visitorId: row.visitorId,
          path: row.path,
          title: row.title,
          viewedAt: iso(row.viewedAt),
        })),
        // Without their credentials. A running job goes as cancelled, since its credential stays
        // behind, and it must not hold the restored workspace's running slot.
        importJobs: jobs.map((row) => ({
          id: row.id,
          source: row.source,
          sourceAccount: row.sourceAccount,
          status: row.status === "running" ? "cancelled" : row.status,
          options: row.options,
          counts: row.counts,
          skipped: row.skipped,
          error: row.error,
          createdBy: row.createdBy,
          createdAt: iso(row.createdAt),
          finishedAt: isoOrNull(row.finishedAt ?? (row.status === "running" ? exportedAt : null)),
        })),
        importedContacts: pages(
          tx,
          workspaceId,
          importedContact,
          ({ workspaceId: _workspace, ...row }) => ({ ...row, createdAt: iso(row.createdAt) }),
        ),
        importedConversations: pages(
          tx,
          workspaceId,
          importedConversation,
          ({ workspaceId: _workspace, ...row }) => ({
            ...row,
            startedAt: iso(row.startedAt),
            endedAt: isoOrNull(row.endedAt),
          }),
        ),
        importedParticipants: pages(
          tx,
          workspaceId,
          importedParticipant,
          ({ workspaceId: _workspace, ...row }) => row,
        ),
        importedFiles: files.map((row) => ({
          id: row.id,
          source: row.source,
          sourceAccount: row.sourceAccount,
          sourceId: row.sourceId,
          messageId: row.messageId,
          name: row.name,
          createdAt: iso(row.createdAt),
        })),
        importedMessages: pages(
          tx,
          workspaceId,
          importedMessage,
          ({ workspaceId: _workspace, ...row }) => ({ ...row, createdAt: iso(row.createdAt) }),
        ),
      });
      return {
        storageKeys: new Map(attachments.map((row) => [row.id, row.storageKey])),
        importedKeys: new Map(files.map((row) => [row.id, row.storageKey])),
        helpKeys: new Map(helpImages.map((row) => [row.id, row.storageKey])),
      };
    },
    { isolationLevel: "repeatable read" },
  );
}

/**
 * A private temporary file that no longer has a name, so the disk gets its space back when it closes,
 * also after a crash.
 */
async function temporaryFile(): Promise<FileHandle> {
  const path = join(tmpdir(), `dinghy-export-${randomUUID()}`);
  const file = await open(path, "wx+", 0o600);
  await rm(path);
  return file;
}

/**
 * Writes the archive piece by piece, so no large workspace sits in memory. The JSON goes through a
 * temporary file, because its size comes before it in the archive, and a slow download must not hold
 * a database connection. A store that fails ends the stream with an error, and the missing end marker
 * then makes an import refuse the file.
 */
export async function* exportArchive(
  db: Database,
  store: ObjectStore,
  workspaceId: string,
): AsyncGenerator<Uint8Array> {
  const json = await temporaryFile();
  let read: Awaited<ReturnType<typeof writeWorkspace>>;
  try {
    read = await writeWorkspace(db, workspaceId, json);
    if (read === null) throw new Error("The workspace does not exist");
    const { size } = await json.stat();
    yield tarHeader(JSON_NAME, size);
    yield* json.createReadStream({ start: 0, autoClose: false });
    yield tarPadding(size);
  } finally {
    await json.close();
  }
  const stillThere = (
    table: typeof attachment | typeof importedFile | typeof helpImage,
    rowId: string,
  ) =>
    withWorkspace(db, workspaceId, async (tx) => {
      const rows = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, rowId)));
      return rows.length > 0;
    });
  const files = [
    ...[...read.storageKeys].map(([rowId, key]) => ({
      rowId,
      key,
      table: attachment,
      prefix: UPLOAD_PREFIX,
    })),
    ...[...read.importedKeys].map(([rowId, key]) => ({
      rowId,
      key,
      table: importedFile,
      prefix: IMPORTED_PREFIX,
    })),
    ...[...read.helpKeys].map(([rowId, key]) => ({
      rowId,
      key,
      table: helpImage,
      prefix: HELP_PREFIX,
    })),
  ];
  for (const { rowId, key, table, prefix } of files) {
    const stream = await store.get(key);
    if (stream === null) {
      // Deleted since the read, and then the message simply has none. If its row is still here, the
      // object is missing, as when the store settings are wrong. Going on would lose it.
      if (await stillThere(table, rowId)) {
        throw new Error(
          `The stored file for upload ${rowId} is missing. Check the storage settings, or restore the file, and try again.`,
        );
      }
      continue;
    }
    const parts: Uint8Array[] = [];
    for await (const part of stream) parts.push(part);
    yield* tarEntry(`${prefix}${rowId}`, Buffer.concat(parts));
  }
  yield tarEnd();
}

export class ImportError extends Error {}

interface ImportResult {
  workspaceId: string;
  name: string;
  conversations: number;
  messages: number;
  uploads: number;
  /** Images and files that were deleted while the export ran, so these messages have none. */
  missingUploads: number;
  /** Operators with no account here before this import. They sign in by link. */
  newOperators: string[];
}

/** Postgres class 23 means integrity. The driver's error sits in the cause chain. */
function isConstraintFailure(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as { code?: unknown };
    if (typeof code === "string" && code.startsWith("23")) return true;
  }
  return false;
}

const batches = <T>(rows: T[]): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += INSERT_BATCH) {
    result.push(rows.slice(index, index + INSERT_BATCH));
  }
  return result;
};

/** The file's rows or settings, as this version's format has them. */
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ImportError(`${JSON_NAME} does not match this version's format.`);
}

type Entries = AsyncGenerator<TarEntry>;
type ExportPart = Exclude<JsonPart, { items: unknown[] }> | { key: LargeTable; items: unknown[] };

/** The JSON at the start of the file, with the large tables a few rows at a time. */
async function* exportParts(entries: Entries): AsyncGenerator<ExportPart> {
  const first = await entries.next();
  if (first.done || first.value.name !== JSON_NAME) {
    throw new ImportError(`This file has no ${JSON_NAME} at its start.`);
  }
  const large = new Set(Object.keys(LargeTables.shape));
  try {
    yield* readJsonObject(
      first.value.contents,
      large,
      MAX_ENTRY_BYTES,
    ) as AsyncGenerator<ExportPart>;
  } catch (error) {
    if (error instanceof BadJsonError) throw new ImportError(`${JSON_NAME} ${error.message}`);
    throw error;
  }
}

/** Reads and checks the JSON at the start of the file, before anything is written. */
async function readExportFile(entries: Entries): Promise<SmallData> {
  const small = new Map<string, unknown>();
  let lastSeq = 0n;
  for await (const part of exportParts(entries)) {
    if ("value" in part) {
      small.set(part.key, part.value);
      continue;
    }
    // Checked here, so that a missing table still shows below.
    small.set(part.key, []);
    for (const row of checked<LargeData[LargeTable]>(LargeTables.shape[part.key], part.items)) {
      if ("seq" in row && BigInt(row.seq) > lastSeq) lastSeq = BigInt(row.seq);
    }
  }
  const data = checked(ExportFile, Object.fromEntries(small));
  if (!data.members.some((member) => member.role === "owner" && member.removedAt === null)) {
    throw new ImportError("This export has no active owner.");
  }
  // A counter below an existing sequence would make every later send fail on the unique key.
  if (lastSeq > BigInt(data.workspace.eventSeq)) {
    throw new ImportError("A message's position is past the workspace's counter.");
  }
  return data;
}

/**
 * An entry's bytes as an upload stores them, because this file may have come from anywhere: an
 * image encoded again, and a file as it came, after the same check of its type.
 */
async function checkedUpload(id: string, fileName: string | null, bytes: Uint8Array) {
  if (fileName === null) {
    const processed = await processImage(bytes);
    if (typeof processed === "string") {
      throw new ImportError(`Image ${id} cannot be used: ${processed}.`);
    }
    return processed;
  }
  const filename = allowedFileName(fileName, bytes);
  if (filename === null) throw new ImportError(`File ${id} cannot be used: type_not_allowed.`);
  return { data: bytes, contentType: FILE_TYPE, filename };
}

interface StoredUploads {
  attachments: (typeof attachment.$inferInsert)[];
  importedFiles: (typeof importedFile.$inferInsert)[];
  helpImages: (typeof helpImage.$inferInsert)[];
  /** The attachments whose small copy was made here. */
  smallCopies: Set<string>;
}

/**
 * Stores each image and file the archive holds, and records its key in `stored` at once, so a
 * failure can remove what was stored.
 */
async function storeUploads(
  entries: Entries,
  data: SmallData,
  store: ObjectStore,
  stored: string[],
): Promise<StoredUploads> {
  const workspaceId = data.workspace.id;
  const wanted = new Map(data.attachments.map((row) => [row.id, row]));
  const importedWanted = new Map(data.importedFiles.map((row) => [row.id, row]));
  const helpWanted = new Map(data.helpImages.map((row) => [row.id, row]));
  const uploads: StoredUploads = {
    attachments: [],
    importedFiles: [],
    helpImages: [],
    smallCopies: new Set(),
  };
  const put = async (rowId: string, bytes: Uint8Array, contentType: string) => {
    const storageKey = `${workspaceId}/${rowId}-${randomUUID()}`;
    // Before the write, because a write that failed may have stored something.
    stored.push(storageKey);
    // An imported conversation shows its images in full, so only a chat's image gets a small copy.
    const small = wanted.get(rowId)?.kind === "image" ? await smallCopy(bytes) : null;
    if (await putWithSmall(store, storageKey, bytes, contentType, small)) {
      uploads.smallCopies.add(rowId);
    }
    return storageKey;
  };
  for await (const entry of entries) {
    const { name } = entry;
    const bytes = await entryBytes(entry);
    const imported = name.startsWith(IMPORTED_PREFIX)
      ? importedWanted.get(name.slice(IMPORTED_PREFIX.length))
      : undefined;
    if (imported !== undefined) {
      const { name: fileName, createdAt, ...row } = imported;
      const { data: checked, ...upload } = await checkedUpload(row.id, fileName, bytes);
      uploads.importedFiles.push({
        ...row,
        workspaceId,
        name: "filename" in upload ? upload.filename : null,
        contentType: upload.contentType,
        byteSize: checked.length,
        storageKey: await put(row.id, checked, upload.contentType),
        createdAt: new Date(createdAt),
      });
      continue;
    }
    const helpRow = name.startsWith(HELP_PREFIX)
      ? helpWanted.get(name.slice(HELP_PREFIX.length))
      : undefined;
    if (helpRow !== undefined) {
      const image = await checkImage(bytes);
      if (typeof image === "string") {
        throw new ImportError(`Image ${helpRow.id} cannot be used: ${image}.`);
      }
      const { data: contents, ...about } = image;
      uploads.helpImages.push({
        ...about,
        ...helpRow,
        workspaceId,
        byteSize: contents.length,
        storageKey: await put(helpRow.id, contents, image.contentType),
        createdAt: new Date(helpRow.createdAt),
      });
      continue;
    }
    const attachmentId = name.startsWith(UPLOAD_PREFIX) ? name.slice(UPLOAD_PREFIX.length) : "";
    const row = wanted.get(attachmentId);
    if (row === undefined) {
      throw new ImportError(`This file has an unexpected entry: ${name.slice(0, 100)}`);
    }
    const { data: checked, ...upload } = await checkedUpload(
      row.id,
      row.kind === "image" ? null : row.filename,
      bytes,
    );
    uploads.attachments.push({
      ...upload,
      workspaceId,
      id: attachmentId,
      messageId: row.messageId,
      storageKey: await put(attachmentId, checked, upload.contentType),
      byteSize: checked.length,
      createdAt: new Date(row.createdAt),
    });
  }
  return uploads;
}

/** The file's logo, encoded again as an upload is, because this file may have come from anywhere. */
async function readLogo(data: SmallData): Promise<Buffer | null> {
  if (data.workspace.logo === null) return null;
  const logo = await processLogo(Buffer.from(data.workspace.logo, "base64"));
  if (typeof logo === "string") throw new ImportError(`The logo cannot be used: ${logo}.`);
  return logo;
}

/**
 * Refuses a file whose members have accounts on this server, unless the person who imports it said
 * to link them: the file decides each member's role, and anyone may have written it.
 */
function checkLinkedMembers(data: SmallData, known: Map<string, string>, linkMembers: boolean) {
  const linked = data.members.filter(
    (member) => member.removedAt === null && known.has(member.email),
  );
  if (linked.length === 0 || linkMembers) return;
  const list = linked.map((member) => `${member.email} (${member.role})`).join(", ");
  throw new ImportError(
    `These people have an account on this server, and the file makes them members: ${list}. If that is right, run the import again with --link-members.`,
  );
}

/** How many rows of each large table an import inserted. */
type Counts = Record<LargeTable, number>;

/** Inserts the large tables' rows as it reads them, one batch at a time. */
async function insertLargeTables(
  entries: Entries,
  insert: { [Key in LargeTable]: (rows: LargeData[Key]) => Promise<unknown> },
): Promise<Counts> {
  const counts = Object.fromEntries(
    Object.keys(LargeTables.shape).map((key) => [key, 0]),
  ) as Counts;
  const insertRows = <Key extends LargeTable>(key: Key, items: unknown[]) => {
    counts[key] += items.length;
    const rows = checked<LargeData[LargeTable]>(LargeTables.shape[key], items);
    return insert[key](rows as LargeData[Key]);
  };
  let table: LargeTable = "visitors";
  let batch: unknown[] = [];
  for await (const part of exportParts(entries)) {
    if ("value" in part) continue;
    if (part.key !== table && batch.length > 0) {
      await insertRows(table, batch);
      batch = [];
    }
    table = part.key;
    for (const item of part.items) {
      if (batch.push(item) < INSERT_BATCH) continue;
      await insertRows(table, batch);
      batch = [];
    }
  }
  if (batch.length > 0) await insertRows(table, batch);
  // The uploads that follow are in already, so this closes the file.
  await entries.return(undefined);
  return counts;
}

/** Inserts the workspace and its rows. It reads the large tables from `entries`, the file again. */
async function insertWorkspace(
  tx: Transaction,
  data: SmallData,
  entries: Entries,
  uploads: StoredUploads,
  logo: Buffer | null,
  linkMembers: boolean,
): Promise<{ newOperators: string[]; counts: Counts }> {
  const workspaceId = data.workspace.id;
  await tx.insert(workspace).values({
    id: workspaceId,
    name: data.workspace.name,
    publicKey: data.workspace.publicKey,
    signingSecret: randomBytes(32).toString("base64url"),
    allowedOrigins: data.workspace.allowedOrigins,
    eventSeq: BigInt(data.workspace.eventSeq),
    // New and random, so a client's old cursor gets resync, even when one file is imported onto
    // two servers in turn at the same address. A count from the file would repeat there.
    feedGeneration: newGeneration(data.workspace.feedGeneration),
    campaignsPausedAt: dateOrNull(data.workspace.campaignsPausedAt),
    campaignsPausedBy: data.workspace.campaignsPausedBy,
    replyEmailDelayMinutes: data.workspace.replyEmailDelayMinutes,
    campaignGapHours: data.workspace.campaignGapHours,
    pinnedDetails: data.workspace.pinnedDetails,
    createdAt: new Date(data.workspace.createdAt),
  });
  await tx.insert(widgetSettings).values({
    ...data.workspace.widget,
    workspaceId,
    logoUpdatedAt: logo === null ? null : new Date(),
  });
  if (logo !== null) {
    await tx.insert(workspaceLogo).values({ workspaceId, data: logo });
  }
  if (data.workspace.businessHours !== null) {
    await saveBusinessHours(tx, workspaceId, data.workspace.businessHours);
  }

  // One email has one login on an install, so an existing account keeps its ID.
  const emails = data.members.map((member) => member.email);
  const before = await tx
    .select({ id: operator.id, email: operator.email })
    .from(operator)
    .where(inArray(operator.email, emails));
  const known = new Map(before.map((row) => [row.email, row.id]));
  checkLinkedMembers(data, known, linkMembers);
  const created: string[] = [];
  const operatorIds = new Map<string, string>();
  for (const member of data.members) {
    const { email } = member;
    const erased = email === erasedEmail(member.id);
    // Never link a deleted author to an account here, even with --link-members.
    let operatorId = erased ? undefined : known.get(email);
    if (operatorId === undefined) {
      operatorId = randomUUID();
      await tx.insert(operator).values({
        id: operatorId,
        name: erased ? FORMER_MEMBER_NAME : member.name,
        email: erased ? erasedEmail(operatorId) : email,
        deletedAt: erased ? new Date() : null,
        emailProven: false,
      });
      if (!erased) created.push(email);
    }
    operatorIds.set(member.id, operatorId);
    await tx.insert(workspaceMember).values({
      workspaceId,
      operatorId,
      role: member.role,
      removedAt: dateOrNull(member.removedAt),
      // Each member turns email on here for themselves, so a file cannot send anyone email.
      alertEmail: false,
      createdAt: new Date(member.createdAt),
    });
  }
  const operatorOf = (exported: string) => {
    const mapped = operatorIds.get(exported);
    if (mapped === undefined) throw new ImportError("A row names an unknown operator.");
    return mapped;
  };
  const mapOperator = (exported: string | null) =>
    exported === null ? null : operatorOf(exported);

  // A key's token never travels, so each one comes in revoked, with a hash nothing matches.
  const importedAt = new Date();
  for (const rows of batches(data.apiKeys)) {
    await tx.insert(apiKey).values(
      rows.map((row) => ({
        workspaceId,
        id: row.id,
        name: row.name,
        tokenHash: sha256Hex(`imported:${randomBytes(32).toString("base64url")}`),
        createdBy: operatorOf(row.createdBy),
        lastUsedAt: dateOrNull(row.lastUsedAt),
        revokedAt: row.revokedAt === null ? importedAt : new Date(row.revokedAt),
        createdAt: new Date(row.createdAt),
      })),
    );
  }
  for (const rows of batches(data.savedReplies)) {
    await tx
      .insert(savedReply)
      .values(rows.map((row) => ({ workspaceId, ...row, updatedAt: new Date(row.updatedAt) })));
  }
  await importHelpCenter(tx, workspaceId, data);
  for (const rows of batches(data.labels)) {
    await tx
      .insert(label)
      .values(rows.map((row) => ({ workspaceId, ...row, createdAt: new Date(row.createdAt) })));
  }
  // After the labels that its pages name.
  if (data.automations !== null) await saveAutomations(tx, workspaceId, data.automations);
  await importJobs(tx, workspaceId, data, operatorOf);
  // After the labels, which their triggers may name, and before the messages that they sent.
  await importCampaigns(tx, workspaceId, data, operatorOf);
  for (const rows of batches(data.emailStops)) {
    await tx.insert(emailStop).values(
      rows.map((row) => ({
        workspaceId,
        addressHash: row.addressHash,
        createdAt: new Date(row.createdAt),
      })),
    );
  }
  const importedImages = new Map(
    uploads.attachments.flatMap(({ messageId, id: attachmentId, width, height }) =>
      width == null || height == null ? [] : [[`${messageId}/${attachmentId}`, { width, height }]],
    ),
  );
  const counts = await insertLargeTables(entries, {
    articles: (rows) =>
      tx.insert(article).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          publishedAt: dateOrNull(row.publishedAt),
          updatedAt: new Date(row.updatedAt),
        })),
      ),
    visitors: (rows) =>
      tx.insert(visitor).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          lastReadSeq: BigInt(row.lastReadSeq),
          emailedSeq: BigInt(row.emailedSeq),
          blockedAt: dateOrNull(row.blockedAt),
          lastSeenAt: dateOrNull(row.lastSeenAt),
          createdAt: new Date(row.createdAt),
        })),
      ),
    conversations: (rows) =>
      tx.insert(conversation).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          assigneeOperatorId: mapOperator(row.assigneeOperatorId),
          snoozedAt: dateOrNull(row.snoozedAt),
          snoozedUntil: dateOrNull(row.snoozedUntil),
          humanSince: dateOrNull(row.humanSince),
          transcriptSentSeq: row.transcriptSentSeq === null ? null : BigInt(row.transcriptSentSeq),
          visitorReadSeq: BigInt(row.visitorReadSeq),
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.updatedAt),
        })),
      ),
    messages: (rows) =>
      tx.insert(message).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          seq: BigInt(row.seq),
          authorOperatorId: mapOperator(row.authorOperatorId),
          metadata: withCheckedLink(
            withOwnSmallCopy(
              withMappedOperators(row.metadata ?? {}, mapOperator),
              uploads.smallCopies,
            ),
            row,
            importedImages,
          ),
          // Messages go in commit order, so a quoted one is always in already.
          replyToMessageId: row.replyToMessageId ?? null,
          editedAt: dateOrNull(row.editedAt),
          deletedAt: dateOrNull(row.deletedAt),
          readAt: dateOrNull(row.readAt),
          createdAt: new Date(row.createdAt),
        })),
      ),
    conversationLabels: (rows) =>
      tx
        .insert(conversationLabel)
        .values(rows.map((row) => ({ workspaceId, ...row, createdAt: new Date(row.createdAt) }))),
    outboundMessages: (rows) =>
      tx.insert(outboundMessage).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          authorOperatorId: mapOperator(row.authorOperatorId),
          senderOperatorId: mapOperator(row.senderOperatorId),
          sendAt: new Date(row.sendAt),
          expiresAt: dateOrNull(row.expiresAt),
          dueAt: dateOrNull(row.dueAt),
          deliveredAt: dateOrNull(row.deliveredAt),
          readAt: dateOrNull(row.readAt),
          repliedAt: dateOrNull(row.repliedAt),
          dismissedAt: dateOrNull(row.dismissedAt),
          cancelledAt: dateOrNull(row.cancelledAt),
          sentAt: dateOrNull(row.sentAt),
          goalReachedAt: dateOrNull(row.goalReachedAt),
          emailIfUnreadAt: dateOrNull(row.emailIfUnreadAt),
          createdAt: new Date(row.createdAt),
        })),
      ),
    outboundDedupe: (rows) =>
      tx.insert(outboundDedupe).values(rows.map((row) => ({ workspaceId, ...row }))),
    contactEvents: (rows) =>
      tx.insert(contactEvent).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          firstAt: new Date(row.firstAt),
          lastAt: new Date(row.lastAt),
        })),
      ),
    pageViews: (rows) =>
      tx.insert(pageView).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          viewedAt: new Date(row.viewedAt),
        })),
      ),
    importedContacts: (rows) =>
      tx.insert(importedContact).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          email: row.email?.toLowerCase() ?? null,
          createdAt: new Date(row.createdAt),
        })),
      ),
    importedConversations: (rows) =>
      tx.insert(importedConversation).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          startedAt: new Date(row.startedAt),
          endedAt: dateOrNull(row.endedAt),
        })),
      ),
    importedParticipants: (rows) =>
      tx.insert(importedParticipant).values(rows.map((row) => ({ workspaceId, ...row }))),
    importedMessages: (rows) =>
      tx.insert(importedMessage).values(
        rows.map((row) => ({
          workspaceId,
          ...row,
          operatorId: mapOperator(row.operatorId),
          createdAt: new Date(row.createdAt),
        })),
      ),
  });
  for (const rows of batches(data.articleVotes)) {
    await tx.insert(articleVote).values(rows.map((row) => ({ workspaceId, ...row })));
  }
  for (const rows of batches(uploads.attachments)) await tx.insert(attachment).values(rows);
  for (const rows of batches(uploads.importedFiles)) {
    await tx.insert(importedFile).values(rows);
  }
  for (const rows of batches(uploads.helpImages)) await tx.insert(helpImage).values(rows);
  return { newOperators: created, counts };
}

/** The public help center and its categories, which the articles name. */
async function importHelpCenter(tx: Transaction, workspaceId: string, data: SmallData) {
  if (data.helpCenter !== null) {
    const { slug, name, defaultLocale, hostname, design, createdAt, ...rest } = data.helpCenter;
    await ensureCenter(tx, workspaceId, { slug, name, defaultLocale });
    await tx
      .update(helpCenter)
      .set({
        ...rest,
        design: changedDesign(readDesign({}), design),
        hostname,
        // A token of its own, because the old one is in a public DNS record that anyone can read.
        hostnameToken: hostname === null ? null : newHostnameToken(),
        createdAt: new Date(createdAt),
      })
      .where(eq(helpCenter.workspaceId, workspaceId));
  }
  for (const rows of batches(data.helpCategories)) {
    await tx.insert(helpCollection).values(
      rows.map((row) => ({
        workspaceId,
        ...row,
        createdAt: new Date(row.createdAt),
        updatedAt: new Date(row.updatedAt),
      })),
    );
  }
  for (const rows of batches(data.helpRedirects)) {
    await tx
      .insert(helpRedirect)
      .values(rows.map((row) => ({ workspaceId, ...row, createdAt: new Date(row.createdAt) })));
  }
  for (const rows of batches(data.helpSearches)) {
    await tx
      .insert(helpMiss)
      .values(rows.map((row) => ({ workspaceId, ...row, lastAt: new Date(row.lastAt) })));
  }
  for (const rows of batches(data.helpOldPages)) {
    await tx
      .insert(helpOldPage)
      .values(rows.map((row) => ({ workspaceId, ...row, checkedAt: dateOrNull(row.checkedAt) })));
  }
  for (const rows of batches(data.helpDeleted)) {
    await tx.insert(helpDeleted).values(rows.map((row) => ({ workspaceId, ...row })));
  }
}

/** The jobs that brought history from another tool, with members mapped here. */
async function importJobs(
  tx: Transaction,
  workspaceId: string,
  data: SmallData,
  operatorOf: (exported: string) => string,
) {
  for (const rows of batches(data.importJobs)) {
    await tx.insert(importJob).values(
      rows.map((row) => ({
        workspaceId,
        ...row,
        options: {
          ...row.options,
          teammates: Object.fromEntries(
            Object.entries(row.options.teammates).map(([teammate, member]) => [
              teammate,
              operatorOf(member),
            ]),
          ),
        },
        createdBy: operatorOf(row.createdBy),
        createdAt: new Date(row.createdAt),
        finishedAt: dateOrNull(row.finishedAt),
      })),
    );
  }
}

type Definition = ExportData["campaigns"][number]["definition"];

/** A campaign's definition with each member it sends as named by this install's ID. */
function withMappedSenders(definition: Definition, operatorOf: (exported: string) => string) {
  const mapped = (message: CampaignMessage): CampaignMessage => {
    const { sender } = message;
    if (sender === undefined || sender === "team" || !("operatorId" in sender)) return message;
    return { ...message, sender: { operatorId: operatorOf(sender.operatorId) } };
  };
  return {
    ...definition,
    message: mapped(definition.message),
    variants: definition.variants?.map((one) => {
      const message = variantMessage(one);
      return message === undefined ? one : { ...one, message: mapped(message) };
    }),
  };
}

/** A file's campaigns, their runs and their days, with the fields each campaign reads. */
async function importCampaigns(
  tx: Transaction,
  workspaceId: string,
  data: SmallData,
  operatorOf: (exported: string) => string,
) {
  for (const rows of batches(data.campaigns)) {
    await tx.insert(campaign).values(
      rows.map((row) => {
        const { key, name } = row.definition;
        return {
          workspaceId,
          ...row,
          definition: withMappedSenders(row.definition, operatorOf),
          key,
          name,
          authorOperatorId: row.authorOperatorId === null ? null : operatorOf(row.authorOperatorId),
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.updatedAt),
          liveAt: dateOrNull(row.liveAt),
          endedAt: dateOrNull(row.endedAt),
        };
      }),
    );
  }
  for (const row of data.campaigns) {
    await saveTriggerFields(tx, workspaceId, row.id, row.definition);
  }
  for (const rows of batches(data.campaignRuns)) {
    await tx.insert(campaignRun).values(
      rows.map((row) => ({
        workspaceId,
        ...row,
        occurrence: new Date(row.occurrence),
        finishedAt: dateOrNull(row.finishedAt),
        createdAt: new Date(row.createdAt),
      })),
    );
  }
  for (const rows of batches(data.campaignDays)) {
    await tx.insert(campaignDay).values(rows.map((row) => ({ workspaceId, ...row })));
  }
}

/**
 * Adds an exported workspace to this install. `open` starts the file from its beginning, because this
 * reads it twice: once to check it and store the uploads, and once for the rows of the large tables,
 * which may not fit in memory. It commits every row in one transaction, so a failure at any point leaves nothing behind. A workspace that exists here is
 * refused, so a repeated import changes nothing.
 */
export async function importArchive(
  db: Database,
  store: ObjectStore,
  open: () => AsyncIterable<Uint8Array>,
  { linkMembers = false }: { linkMembers?: boolean } = {},
): Promise<ImportResult> {
  const stored: string[] = [];
  // True once only the commit is left. After that a failure may be a lost reply from a commit that
  // worked, and a stray file costs less than rows whose uploads are gone.
  let reachedCommit = false;
  try {
    const entries = tarEntries(open());
    const data = await readExportFile(entries);
    const workspaceId = data.workspace.id;
    const exists = await withWorkspace(db, workspaceId, (tx) =>
      tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, workspaceId)),
    );
    if (exists.length > 0) {
      throw new ImportError(`Workspace ${workspaceId} is already on this server.`);
    }

    const logo = await readLogo(data);
    const uploads = await storeUploads(entries, data, store, stored);
    const { newOperators, counts } = await withWorkspace(db, workspaceId, async (tx) => {
      const again = tarEntries(open());
      const inserted = await insertWorkspace(tx, data, again, uploads, logo, linkMembers);
      await markHistoryRead(tx, workspaceId);
      reachedCommit = true;
      return inserted;
    });
    const held =
      uploads.attachments.length + uploads.importedFiles.length + uploads.helpImages.length;
    return {
      workspaceId,
      name: data.workspace.name,
      conversations: counts.conversations,
      messages: counts.messages,
      uploads: held,
      missingUploads:
        data.attachments.length + data.importedFiles.length + data.helpImages.length - held,
      newOperators,
    };
  } catch (error) {
    if (!reachedCommit) {
      await Promise.all(stored.map((key) => store.delete(key).catch(() => undefined)));
    }
    if (error instanceof BadArchiveError) throw new ImportError(error.message);
    if (isConstraintFailure(error)) {
      throw new ImportError(
        "The file's rows conflict with each other or with this server, such as a public key in use.",
      );
    }
    throw error;
  }
}

const exportRoute = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/export",
  security: SESSION,
  summary: "Download this workspace's data, images and files as a tar file. Owners only.",
  request: { params: workspaceParams },
  responses: {
    200: {
      description: "A tar file with export.json, and the images and files",
      content: { "application/x-tar": { schema: z.string() } },
    },
    ...MEMBER_ERRORS,
    403: errorAnswer("forbidden: only an owner can export"),
    429: errorAnswer("too_many_requests: over 10 exports an hour. Retry after `retry-after`"),
  },
});

export function registerExportRoute(
  app: App,
  db: Database,
  store: ObjectStore,
  rateLimit: RateLimit,
): void {
  app.openapi(exportRoute, async (c) => {
    if (c.get("memberRole") !== "owner") {
      return c.json(failure("forbidden", "Only an owner can export a workspace."), 403);
    }
    const id = c.get("memberWorkspaceId");
    // An export reads every row and every image.
    const wait = await rateLimit.hit("export", id, 10, 3600);
    if (wait !== null) return tooManyRequests(c, wait) as never;
    await withWorkspace(db, id, (tx) =>
      recordAudit(tx, id, { operatorId: c.get("operatorId") }, "workspace.exported"),
    );
    const stream = Readable.toWeb(Readable.from(exportArchive(db, store, id)));
    return new Response(stream as ReadableStream, {
      headers: {
        "content-type": "application/x-tar",
        "content-disposition": `attachment; filename="dinghy-export-${id}.tar"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    }) as never;
  });
}
