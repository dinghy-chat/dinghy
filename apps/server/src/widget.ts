import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Context, Input } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { Logger } from "pino";
import { parseArticle } from "../../../packages/widget/src/article-markdown.ts";
import {
  firstName,
  LOCALES,
  type Locale,
  OUTBOUND_ANSWERED_MAX,
  RATINGS,
} from "../../../packages/widget/src/shared.ts";
import { VISITOR_TOKEN } from "./api-security.ts";
import type { App, AppEnv } from "./app.ts";
import {
  ArticleSearch,
  listArticles,
  PublicArticle,
  PublicArticles,
  readArticle,
  readerLocale,
} from "./articles.ts";
import type { WhoCanTake } from "./automations.ts";
import {
  answerPageCampaign,
  countPageCampaign,
  pageCampaigns,
  showPageCampaign,
} from "./campaign-pages.ts";
import { chatLinkVisitor, chatLinkWorkspace, isChatLinkToken } from "./chat-link.ts";
import type { NoticeCloud } from "./cloud-notice.ts";
import {
  appendVisitorReply,
  BEAT_FIELDS,
  contactChanged,
  recheckCampaigns,
  upsertContactAndRecheck,
} from "./contact-checks.ts";
import { AttributesFullError, revokeEmailedAccess } from "./contact-fields.ts";
import {
  conversation,
  OUTBOUND_SHOWS,
  VISITOR_KINDS,
  visitor,
  widgetSettings,
  workspace,
} from "./db/schema.ts";
import { type Database, readWorkspace, type Transaction, withWorkspace } from "./db/tenant.ts";
import { deviceLine } from "./device.ts";
import {
  BUSY,
  binaryBody,
  errorAnswer,
  failure,
  INVALID,
  jsonAnswer,
  jsonBody,
  NOT_FOUND,
  okContent,
  UPLOAD_ERRORS,
  WIDGET_ERRORS,
  WIDGET_TOKEN_ERRORS,
  WIDGET_WRITE_ERRORS,
} from "./errors.ts";
import type { CountryOf } from "./geo.ts";
import { Locale as ArticleLocale } from "./help/addresses.ts";
import { baseOf, isHelpOrigin, readCenter } from "./help/center.ts";
import { imagesOf } from "./help/content.ts";
import { articleOptions } from "./help/markdown.ts";
import {
  type HostIdentity,
  isBrowserToken,
  newBrowserToken,
  sha256Hex,
  verifyHostToken,
  visitorAuthorId,
} from "./identity.ts";
import { Body, ClientId, type ContactFields, Filename, VisitorEmail } from "./inputs.ts";
import {
  PAGE_PATH_MAX,
  PageContextSchema,
  pageTitle,
  recordPage,
  recordVisitorContext,
} from "./journey.ts";
import type { LastSeen } from "./last-seen.ts";
import { type Limits, STREAM_LIMIT, STREAM_RETRY_SECONDS } from "./limits.ts";
import { LinkSchema, linkView } from "./link-preview.ts";
import { type Live, OPERATORS, wakeConversation } from "./live.ts";
import { LIVE_TTL_MS, type LiveVisitors } from "./live-visitors.ts";
import { rateConversation } from "./message-changes.ts";
import {
  CURSOR_PATTERN,
  type Cursor,
  catchClosed,
  countUnreadReplies,
  formatCursor,
  InvalidReplyToError,
  joinVisitor,
  listNewestVisitorMessages,
  listVisitorMessages,
  type MessageAuthor,
  type MessageAuthorIds,
  markRead,
  memberSender,
  messageAuthors,
  parseCursor,
  QuoteSchema,
  type VisitorMessage,
  visitorMessage,
  visitorQuote,
  WorkspaceClosedError,
} from "./messages.ts";
import { hashIp, isAddressBlocked, isBlocked, noteVisitorAddress } from "./moderation.ts";
import type { Outbound } from "./outbound.ts";
import { readInConversation, type WidgetOutbound } from "./outbound-delivery.ts";
import { ButtonIndex, ButtonSchema, ChosenButtonSchema } from "./outbound-schemas.ts";
import type { VisitorPresence } from "./presence.ts";
import type { ImageUrls } from "./public-images.ts";
import { limitByIp, type RateLimit, type Slots, tooManyRequests } from "./rate-limit.ts";
import { type CopyVisitorReply, finishCopy } from "./reply-copy.ts";
import type { SiteSignals } from "./setup.ts";
import { CLOSE_REASONS_TEXT, openLiveStream, type StreamOptions, streamLeaseMs } from "./stream.ts";
import { canonicalTimeZone, isTimeZone, MINUTE_SECONDS } from "./time.ts";
import {
  AttachmentSchema,
  attachmentView,
  imageView,
  refuseUpload,
  type Uploads,
} from "./uploads.ts";
import { mergeBrowserVisitor } from "./visitor-merge.ts";
import { sentClientIds, spendVisitorUpload } from "./visitor-uploads.ts";
import {
  PUBLIC_KEY,
  readWorkspaceFace,
  type WidgetWorkspace,
  widgetWorkspace,
} from "./workspaces.ts";

const params = z.object({ key: z.string().regex(PUBLIC_KEY) });

const createVisitorRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/visitors",
  summary: "Create a signed-out visitor and its browser token",
  request: { params },
  responses: {
    201: jsonAnswer(
      "The visitor. The token is shown only here.",
      z.object({ visitorId: z.string(), token: z.string() }).openapi("NewVisitor", {
        example: { visitorId: "0b6f1c6e-2f4a-4c1e-9a57-3f1b8f0e6d21", token: "dbt_…" },
      }),
    ),
    ...WIDGET_ERRORS,
    403: errorAnswer(
      "origin_not_allowed: the site may not use this workspace, or its widget is off. blocked: an operator blocked this address",
    ),
  },
});

const VisitorSchema = z
  .object({
    visitorId: z.string(),
    signedIn: z.boolean(),
    openConversation: z.boolean(),
    // The visitor has a conversation, open or closed. Only then does the widget report pages.
    chatted: z.boolean(),
    // The visitor gave an email, so the widget does not ask again.
    hasEmail: z.boolean(),
    lastReadSeq: z.string(),
    unread: z.number(),
    // A stream from here reads only what follows the read position, as a closed panel needs.
    readCursor: z.string(),
  })
  .openapi("Visitor");

const markReadRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/read",
  security: VISITOR_TOKEN,
  summary: "Move the visitor's read position forward",
  request: {
    params,
    // 18 digits always fit a Postgres bigint.
    body: jsonBody(z.object({ seq: z.string().regex(/^\d{1,18}$/) })),
  },
  responses: {
    200: {
      description: "The position moved, or it was already further along",
      content: okContent,
    },
    ...WIDGET_WRITE_ERRORS,
  },
});

const rateRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/ratings",
  security: VISITOR_TOKEN,
  summary: "Rate a chat that was closed. A later answer replaces the earlier one",
  request: {
    params,
    body: jsonBody(
      z.object({
        messageId: z.uuid().openapi({ description: "The `closed` line of the chat" }),
        rating: z.enum(RATINGS),
      }),
    ),
  },
  responses: {
    200: { description: "Rated", content: okContent },
    ...WIDGET_WRITE_ERRORS,
    404: errorAnswer("not_found: no such `closed` line in this visitor's chats"),
  },
});

const saveEmailRoute = createRoute({
  method: "patch",
  path: "/v1/widget/{key}/me",
  security: VISITOR_TOKEN,
  summary: "Save a signed-out visitor's email",
  request: {
    params,
    body: jsonBody(z.object({ email: VisitorEmail })),
  },
  responses: {
    200: jsonAnswer("The visitor", VisitorSchema),
    ...WIDGET_WRITE_ERRORS,
    403: errorAnswer(
      "origin_not_allowed: the site may not use this workspace, or its widget is off. signed_in: the host site sets this visitor's email",
    ),
  },
});

const meRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/me",
  security: VISITOR_TOKEN,
  summary: "Get the visitor that the bearer token identifies",
  request: { params },
  responses: {
    200: jsonAnswer("The visitor", VisitorSchema),
    ...WIDGET_TOKEN_ERRORS,
  },
});

const mergeRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/me/merge",
  security: VISITOR_TOKEN,
  summary: "Move this browser's earlier chats into the signed-in visitor",
  description:
    "With a host token, the anonymous visitor that `browserToken` names in this workspace becomes part of the signed-in visitor: its conversations and history move, and it is deleted. A token that names no such visitor changes nothing. The widget sends it once, when a visitor signs in where they chatted before, then forgets the browser token.",
  request: {
    params,
    body: jsonBody(z.object({ browserToken: z.string().min(1).max(200) })),
  },
  responses: {
    200: jsonAnswer("The signed-in visitor, after the merge", VisitorSchema),
    ...WIDGET_WRITE_ERRORS,
  },
});

// The host page's address. Only its origin and path are kept, when a conversation starts.
const PAGE = z.string().max(4096).optional();
const REPLY_TO = z.uuid().optional().openapi({
  description: "An earlier message of the visitor's conversation that this one quotes.",
});
const INVALID_REPLY_TO = failure(
  "invalid_reply_to",
  "Quote a message that people wrote in this conversation and that was not deleted.",
);
const INVALID_REPLY_TO_TEXT = "invalid_reply_to: the quoted message is not in this conversation";

/** A send whose quote is not in the conversation answers 400, and anything else still throws. */
const catchInvalidQuote = <T>(write: Promise<T>): Promise<T | InvalidReplyToError> =>
  write.catch((error: unknown) => {
    if (error instanceof InvalidReplyToError) return error;
    throw error;
  });

const pageRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/page",
  security: VISITOR_TOKEN,
  summary: "Report the page the visitor is on, for operators",
  description:
    "The widget sends this when it loads and when the page's address changes, and only for a visitor who already has a token because they used the chat. The server stores something only for a visitor who has a conversation, and never creates a visitor here. It keeps the origin and path, never the query or hash, the title, when it came, and a short device line made from the User-Agent, which it does not keep. Each report adds a row to the visitor's page journey, unless it repeats the newest one, and a visitor keeps the newest 100.",
  request: {
    params,
    body: jsonBody(
      z.object({
        page: z.string().max(4096),
        // The document's title. The server keeps one line of 200 characters at most.
        title: z.string().max(2000).optional(),
      }),
    ),
  },
  responses: {
    200: { description: "Noted", content: okContent },
    ...WIDGET_WRITE_ERRORS,
  },
});

const contextRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/context",
  security: VISITOR_TOKEN,
  summary:
    "Send the widget's language, and what the host page set with Dinghy.setContext(), for operators",
  description:
    "`locale` is the widget's language, which the visitor's reply emails, transcripts and chat page use. `context` holds unsigned values from the host page, such as a plan or a cart total, that operators read next to the visitor. They are not verified. Each report replaces the last one: at most 20 keys of 1 to 40 characters, with a string of up to 200 characters, a number, true, false or null as each value. The widget sends a report on each page load for a visitor who has used the chat, and again after the first message. The server keeps it only for a visitor who has a conversation, and never creates a visitor here.",
  request: {
    params,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({
              context: PageContextSchema.optional(),
              locale: z.enum(LOCALES).optional(),
            })
            .refine(
              (report) => report.context !== undefined || report.locale !== undefined,
              "a context, a locale or both",
            ),
          example: { context: { plan: "pro", seats: 4, trial: false }, locale: "fr" },
        },
      },
    },
  },
  responses: {
    200: { description: "Noted", content: okContent },
    ...WIDGET_WRITE_ERRORS,
  },
});

/** A tab's random ID, made by the loader and kept only in the page's memory. */
const TAB_ID = z.string().regex(/^[a-z0-9]{6,32}$/);
/** Room for a host site's signed token with its attributes, in characters. */
const BEAT_TOKEN_MAX = 16_384;

const VISITOR_TOKEN_OR_NONE = [...VISITOR_TOKEN, {}];
const Beat = z
  .object({
    tab: TAB_ID,
    page: z.string().max(4096),
    title: z.string().max(2000).optional(),
    // Only on the tab's first beat. Only its origin is kept.
    referrer: z.string().max(4096).optional(),
    // IANA, as the browser gives it.
    timeZone: z.string().max(64).optional(),
    // The visitor's token, in place of the Authorization header.
    token: z.string().max(BEAT_TOKEN_MAX).nullish(),
  })
  .openapi("WidgetBeat");
const beatRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/beat",
  security: VISITOR_TOKEN_OR_NONE,
  summary: "Say that a tab of the site is open, for the operators' live view",
  description:
    "The loader sends this when the page loads and once a minute while the tab is visible, with or without a token. It sends the body as `text/plain` with the token inside it, which a browser sends without a CORS preflight; a bearer token and `application/json` work too. It sets no cookie and stores no ID in the browser: the tab's ID lives in the page's memory. The server looks up the country of the request's address and drops the address, and keeps the tab only in Valkey, for 90 seconds after its last beat. For a visitor with a token, it saves the country and time zone on the visitor.",
  request: {
    params,
    body: {
      required: true,
      content: {
        "text/plain": { schema: Beat },
        "application/json": {
          schema: Beat,
        },
      },
    },
  },
  responses: {
    200: jsonAnswer(
      "Noted, or dropped. `waiting` counts the visitor's outbound messages that wait to show, so the loader fetches the chat only then. `pages` lists the page campaigns the loader watches: after `seconds` on a page that matches `url`, the chat shows the campaign",
      z.object({
        ok: z.literal(true),
        waiting: z.number().int(),
        // The live page campaigns for this visitor, which the loader watches.
        pages: z.array(z.object({ id: z.string(), url: z.string(), seconds: z.number().int() })),
      }),
    ),
    ...WIDGET_WRITE_ERRORS,
  },
});

const leaveRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/leave",
  summary: "Say that a tab of the site closed",
  description: "The loader sends this with sendBeacon when the page goes away. It has no body.",
  request: { params, query: z.object({ tab: TAB_ID }) },
  responses: {
    200: { description: "Noted", content: okContent },
    ...WIDGET_WRITE_ERRORS,
  },
});

/** Whether a tab arrived from outside the site: no referrer (""), one that does not parse, or another origin. */
function isEntrance(referrer: string, page: string): boolean {
  return !URL.canParse(referrer) || new URL(referrer).origin !== new URL(page).origin;
}

/**
 * Only the origin of where the visitor came from, never its path. The site's own pages are no
 * source: each page load is a new tab, and a click from one page to the next sends the last one.
 */
function referrerOrigin(referrer: string | undefined, page: string): string | null {
  if (referrer === undefined || !URL.canParse(referrer)) return null;
  const { origin, protocol } = new URL(referrer);
  if (origin === new URL(page).origin) return null;
  return protocol === "http:" || protocol === "https:" ? origin : null;
}

/** The longest draft the widget sends, in characters. */
const DRAFT_MAX = 2000;

const typingRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/typing",
  security: VISITOR_TOKEN,
  summary: "Show operators what the visitor is typing, before they send it",
  description:
    "The widget sends the message box's text at most every 500 ms while a visitor who has an open conversation types, and an empty draft when the box is cleared or the message is sent. Nothing stores it: the server passes it to the workspace's open operator apps and forgets it. It does nothing when the workspace turned the preview off, for a blocked visitor, or for a visitor with no open conversation.",
  request: {
    params,
    body: jsonBody(z.object({ draft: z.string().max(DRAFT_MAX) })),
  },
  responses: {
    200: { description: "Passed on, or dropped", content: okContent },
    ...WIDGET_WRITE_ERRORS,
  },
});

/**
 * The page's origin and path, cut to the one limit that the starting page, the last page and the
 * journey share. Null unless it is on the site that sent the request.
 */
function sitePage(page: string | undefined, origin: string | undefined): string | null {
  if (page === undefined || origin === undefined || !URL.canParse(page)) return null;
  const url = new URL(page);
  if (url.origin !== origin) return null;
  return `${url.origin}${url.pathname}`.slice(0, PAGE_PATH_MAX);
}

const messageExample = {
  id: "8c2d7a51-6e0f-4b3a-9d18-5f7e2c4a1b90",
  conversationId: "5d0c1f7e-8a3b-4e52-b1f4-2c9e7a6d4b10",
  seq: "42",
  kind: "text" as const,
  fromVisitor: true,
  clientId: "m_4f9a2c",
  body: "Do you have a yearly plan?",
  attachment: null,
  link: null,
  replyTo: null,
  deleted: false,
  fromBot: false,
  authorName: null,
  authorPictureUrl: null,
  authorId: null,
  outboundId: null,
  buttons: [],
  button: null,
  rating: null,
  createdAt: "2026-11-08T09:30:00.000Z",
};

const MessageSchema = z
  .object({
    id: z.string(),
    conversationId: z.string(),
    // The position in commit order, as a string because it can exceed a JSON number.
    seq: z.string(),
    // `closed` and `reopened` are status lines, with no body: the team closed or reopened the chat.
    kind: z.enum(VISITOR_KINDS),
    fromVisitor: z.boolean(),
    clientId: z.string().nullable(),
    body: z.string().nullable(),
    // An `image` or `file` message's upload. A file only downloads.
    attachment: AttachmentSchema.nullable(),
    // The message this one quotes, or null. Its author is a first name, as on replies.
    replyTo: QuoteSchema.nullable(),
    // The card of a reply's first link, or null.
    link: LinkSchema.nullable(),
    // An operator deleted it, so it shows as a placeholder with no body.
    deleted: z.boolean(),
    read: z.boolean().optional(),
    // A reply from a workspace API key, such as the customer's own bot.
    fromBot: z.boolean(),
    // A reply's author: an operator's first name, or a key's name. Null for the visitor's own.
    authorName: z.string().nullable(),
    // The operator's picture, or null with none or for a key.
    authorPictureUrl: z.string().nullable(),
    // A hash of the operator's or the key's ID, so a widget can tell two authors with one name
    // apart. It names neither. Null for the visitor's own.
    authorId: z.string().nullable(),
    // The outbound message this reply came from, so the widget drops its own copy of it.
    outboundId: z.string().nullable(),
    // That outbound message's buttons, which the visitor chooses in the chat. Empty otherwise.
    buttons: z.array(ButtonSchema),
    // The button of an outbound message that the visitor answered with, or null.
    button: ChosenButtonSchema.nullable(),
    // How the visitor rated the chat, on the `closed` line. Null until then, and on other messages.
    rating: z.enum(RATINGS).nullable(),
    createdAt: z.string(),
  })
  .openapi("Message", { example: messageExample });

// Only a send answers this: true when this message started a new conversation. A retry answers the same.
const SentSchema = MessageSchema.extend({ conversationStarted: z.boolean() }).openapi({
  example: { ...messageExample, conversationStarted: true },
});

/** A send's 403: the access check, or a block on this visitor. */
const SEND_REFUSED = {
  403: errorAnswer(
    "origin_not_allowed: the site may not use this workspace, or its widget is off. blocked: an operator blocked this visitor",
  ),
};

/** The language the widget shows a page campaign's card in, so each count reads the same card. */
const CardLanguage = z.object({ language: z.enum(LOCALES).optional() });

const sendMessageRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/messages",
  security: VISITOR_TOKEN,
  summary: "Send a message. A retry with the same clientId returns the original",
  request: {
    params,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            clientId: ClientId,
            page: PAGE,
            replyToMessageId: REPLY_TO,
            body: Body,
            outboundIds: z.array(z.uuid()).max(OUTBOUND_ANSWERED_MAX).default([]).openapi({
              description:
                "The outbound messages the visitor read and this answers. They go in the conversation first, in the order read.",
            }),
            button: z
              .object({ outboundMessageId: z.uuid(), index: ButtonIndex })
              .optional()
              .openapi({
                description:
                  "A value button the visitor chose, by its place in the outbound message's buttons. The message's text becomes its label.",
              }),
            pageCampaign: CardLanguage.extend({ id: z.uuid(), button: ButtonIndex.optional() })
              .optional()
              .openapi({
                description:
                  "The page campaign whose card the visitor read and this answers, and a value button they chose on it. Its message goes in the conversation first.",
              }),
          }),
          example: {
            clientId: "m_4f9a2c",
            page: "https://www.example.com/pricing",
            body: "Do you have a yearly plan?",
          },
        },
      },
    },
  },
  responses: {
    200: jsonAnswer("A retry. This is the original message", SentSchema),
    201: jsonAnswer("The new message", SentSchema),
    ...WIDGET_WRITE_ERRORS,
    400: errorAnswer(`invalid_request: the request is not valid. ${INVALID_REPLY_TO_TEXT}`),
    ...BUSY,
    ...SEND_REFUSED,
  },
});

const sendUploadRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/uploads",
  security: VISITOR_TOKEN,
  summary:
    "Send an image or a file as the raw request body. A retry with the same clientId returns the original",
  description:
    "PNG, JPEG and WebP bytes become an `image` message, whatever their name. Any other file becomes a `file` message when its `filename` names an allowed type and its first bytes match, up to 10 MB, and only while the widget's `visitorFiles` is on.",
  request: {
    body: binaryBody,
    params,
    query: z.object({
      clientId: ClientId,
      page: PAGE,
      replyToMessageId: REPLY_TO,
      filename: Filename,
    }),
  },
  responses: {
    200: jsonAnswer("A retry. This is the original message", SentSchema),
    201: jsonAnswer("The new message", SentSchema),
    ...WIDGET_TOKEN_ERRORS,
    ...UPLOAD_ERRORS,
    400: errorAnswer(`${UPLOAD_ERRORS[400].description}. ${INVALID_REPLY_TO_TEXT}`),
    ...SEND_REFUSED,
  },
});

const listMessagesRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/messages",
  security: VISITOR_TOKEN,
  summary: "List the visitor's messages after a cursor, in commit order",
  description:
    "An edit or a delete sends a message again at the position of that change, with its `seq` unchanged. Replace the copy you have by its `id`, and keep sorting by `seq`.",
  request: {
    params,
    query: z.object({
      after: z.string().regex(CURSOR_PATTERN).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  },
  responses: {
    200: jsonAnswer(
      "A page of messages. If resync is true, the cursor is from before a restore, so load from the start",
      z
        .object({
          messages: z.array(MessageSchema),
          cursor: z.string(),
          hasMore: z.boolean(),
          resync: z.boolean(),
        })
        .openapi("MessagePage"),
    ),
    ...WIDGET_TOKEN_ERRORS,
    ...INVALID,
  },
});

const olderMessagesRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/messages/older",
  security: VISITOR_TOKEN,
  summary: "List the visitor's newest messages before a message, in `seq` order",
  description:
    "For a client that opened the stream with `newest=true`. Pass the oldest `seq` you have as `before`, while `hasOlder` is true. A later edit or delete of an older message comes on the stream, even when you have not read that message here.",
  request: { params, query: z.object({ before: z.string().regex(/^\d{1,18}$/) }) },
  responses: {
    200: jsonAnswer(
      "Up to 50 messages. A deleted one comes too, with `deleted` true",
      z
        .object({ messages: z.array(MessageSchema), hasOlder: z.boolean() })
        .openapi("OlderMessages"),
    ),
    ...WIDGET_TOKEN_ERRORS,
    ...INVALID,
  },
});

const streamRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/stream",
  security: VISITOR_TOKEN,
  summary: "Stream the visitor's messages after a cursor",
  description:
    'Server-sent events: `message` (its id is the new cursor, its data a Message, which an edit or a delete sends again: replace it by its `id`), `ready` when caught up, `resync` to load from the start, `notice` for something live that is not stored, and `close` with a reason. A `notice` has no id and may be lost: `{ kind: "typing", name, typing }` while an API key\'s bot writes a reply, and with `typing: false` when it stops. Read this with fetch, because EventSource cannot send the bearer token.\n\n' +
    "With `newest=true` and no cursor, the stream starts with the newest 50 messages in `seq` order instead of the whole history, and so does a replay after a `resync`. `ready` then has `hasOlder`, which says whether older messages remain to read. Keep the cursor of `ready`: until then the stream can only start the page again.\n\n" +
    CLOSE_REASONS_TEXT,
  request: {
    params,
    query: z.object({
      after: z.string().regex(CURSOR_PATTERN).optional(),
      newest: z
        .enum(["true", "false"])
        .default("false")
        .transform((value) => value === "true"),
    }),
  },
  responses: {
    200: {
      description: "The event stream",
      content: { "text/event-stream": { schema: z.string() } },
    },
    ...WIDGET_TOKEN_ERRORS,
    ...INVALID,
    429: errorAnswer(
      "too_many_requests: over the rate limit. too_many_streams: the workspace has too many open streams. Retry after `retry-after`",
    ),
  },
});

/**
 * A reply author's name as a visitor reads it: a key's whole name, the placeholder of a deleted
 * account, or an operator's first name.
 */
const shownName = (author: MessageAuthor, isKey: boolean) =>
  isKey || author.isDeleted ? author.name : firstName(author.name);

/** The reply authors a page names, and the workspace's face when a reply shows as the team. */
interface Senders {
  authors: Map<string, MessageAuthor>;
  team: { name: string; logoUrl: string | null } | null;
}

/** The authors of these messages, in one read, and the workspace's face only when one needs it. */
async function sendersOf(
  tx: Transaction,
  urls: ImageUrls,
  workspaceId: string,
  messages: MessageAuthorIds[],
): Promise<Senders> {
  const authors = await messageAuthors(tx, workspaceId, messages);
  const showsTeam = messages.some((one) => one.outbound?.sender === "team");
  const team = showsTeam ? ((await readWorkspaceFace(tx, urls, workspaceId)) ?? null) : null;
  return { authors, team };
}

/**
 * Who the visitor sees on a reply: its author, or the member or the workspace that an outbound
 * message shows as. A visitor learns a first name and a picture, never an email. Only the picture's
 * address names the operator, as an <img> needs one.
 */
function visitorSender(
  urls: ImageUrls,
  workspaceId: string,
  { authors, team }: Senders,
  { authorOperatorId, authorApiKeyId, outbound }: MessageAuthorIds,
) {
  if (outbound?.sender === "team") {
    return {
      fromBot: false,
      authorName: team?.name ?? null,
      authorPictureUrl: team?.logoUrl ?? null,
      authorId: visitorAuthorId(workspaceId),
    };
  }
  const operatorId = memberSender(outbound ?? null) ?? authorOperatorId;
  const isKey = operatorId === null && authorApiKeyId !== null;
  const authorId = operatorId ?? authorApiKeyId;
  const author = authorId === null ? undefined : authors.get(authorId);
  return {
    fromBot: isKey,
    authorName: author === undefined ? null : shownName(author, isKey),
    authorPictureUrl:
      operatorId === null ? null : urls.picture(operatorId, author?.pictureUpdatedAt ?? null),
    authorId: authorId === null || author === undefined ? null : visitorAuthorId(authorId),
  };
}

/** A message as the widget shows it. */
function messageView(
  uploads: Uploads | undefined,
  urls: ImageUrls,
  workspaceId: string,
  senders: Senders,
  {
    seq,
    createdAt,
    clientId,
    attachment,
    replyTo,
    changeSeq: _change,
    editedAt: _edited,
    readAt: _read,
    via: _via,
    fromAddress: _fromAddress,
    handoff: _handoff,
    mentions: _mentions,
    outbound,
    link,
    ...message
  }: VisitorMessage,
) {
  const { authorOperatorId: _operator, authorApiKeyId: _key, ...shown } = message;
  return {
    ...shown,
    ...visitorSender(urls, workspaceId, senders, { ...message, outbound }),
    replyTo: visitorQuote(replyTo, (image) => uploads && imageView(uploads, workspaceId, image)),
    // A visitor gets only its own client IDs, to match a stream copy to a pending line.
    clientId: message.fromVisitor ? clientId : null,
    seq: seq.toString(),
    outboundId: outbound?.id ?? null,
    buttons: message.deleted ? [] : (outbound?.buttons ?? []),
    createdAt: createdAt.toISOString(),
    attachment: attachmentView(uploads, workspaceId, attachment),
    link: linkView(uploads, workspaceId, link),
  };
}

/** A send's token named no visitor, which the route answers with a 401. */
const UNKNOWN_TOKEN = Symbol("unknown token");

/** Messages a stream sends per read. */
const STREAM_PAGE = 100;

/** Messages a chat opens with, and those it reads each time the visitor scrolls up past them. */
const NEWEST_PAGE = 50;

const UNAUTHORIZED = failure("unauthorized", "The token is not valid.");

const ORIGIN_NOT_ALLOWED = failure("origin_not_allowed", "This site may not use this workspace.");

function forbidden() {
  return Response.json(ORIGIN_NOT_ALLOWED, { status: 403 });
}

/**
 * A chat link's page runs on this server's own origin, where a browser leaves Origin out of a GET.
 * Only a chat link's token gets in from there, so the rest of the widget API stays closed to it.
 */
const fromChatPage = (
  origin: string | undefined,
  ownOrigin: string | undefined,
  token: WidgetToken,
) =>
  token.kind === "link" &&
  ownOrigin !== undefined &&
  (origin === undefined || origin === ownOrigin);

/**
 * The site a request comes from. A browser leaves Origin out of a GET to the page's own server, as
 * from Dinghy Cloud's app, and says so in a header that no page can set.
 */
const siteOrigin = (c: Context, ownOrigin: string | undefined) =>
  c.req.header("origin") ??
  (c.req.header("sec-fetch-site") === "same-origin" ? ownOrigin : undefined);

/** Finds the workspace, checks the Origin header exactly, and answers CORS for the allowed site. */
function widgetAccess(
  db: Database,
  ownOrigin: string | undefined,
  helpDomain: string | undefined,
  sites: SiteSignals,
) {
  const isHelpPage = (found: WidgetWorkspace, origin: string) =>
    ownOrigin !== undefined &&
    isHelpOrigin({ publicUrl: ownOrigin, domain: helpDomain }, found, origin);
  return createMiddleware<{
    Variables: { workspace: WidgetWorkspace; widgetToken: WidgetToken };
  }>(async (c, next) => {
    const key = c.req.param("key");
    const origin = siteOrigin(c, ownOrigin);
    if (key === undefined || !PUBLIC_KEY.test(key)) return forbidden();
    const token = widgetToken(c.req.header("authorization"));
    c.set("widgetToken", token);
    if (fromChatPage(origin, ownOrigin, token)) {
      const found = await widgetWorkspace(db, key);
      if (found === null) return forbidden();
      c.set("workspace", found);
      return next();
    }
    // An unknown key gets the same answer as a bad site.
    if (origin === undefined || token.kind === "link") return forbidden();
    const found = await widgetWorkspace(db, key);
    if (found === null) return forbidden();
    if (!found.allowedOrigins.includes(origin) && !isHelpPage(found, origin)) {
      await sites.siteRefused(found.id, origin);
      return forbidden();
    }

    c.header("access-control-allow-origin", origin);
    c.header("access-control-expose-headers", "retry-after");
    c.header("vary", "origin");
    if (c.req.method === "OPTIONS") {
      c.header("access-control-allow-methods", "GET, POST, PATCH");
      c.header("access-control-allow-headers", "authorization, content-type");
      // A day, though browsers keep it for less: the answer never changes, and the actual request
      // checks the site again, so a site removed meanwhile still gets no answer it can read.
      c.header("access-control-max-age", "86400");
      return c.body(null, 204);
    }
    c.set("workspace", found);
    // The widget does not ask for this with its request: a browser sends a preflight before every
    // fetch with cache: "no-store", as it then skips the preflight it keeps.
    c.header("cache-control", "no-store");
    await next();
  });
}

/**
 * Finds or updates a signed-in visitor. The first request for a user creates its row. The token's
 * fields are a write at its issue time, so an older tab's token never overwrites newer data. When
 * the contact has no room for the token's attributes, the visitor still gets in, without them.
 */
async function signedInVisitor(
  tx: Transaction,
  workspaceId: string,
  { userId, name, email, attributes, issuedAt }: HostIdentity,
): Promise<string> {
  const write = (fields: ContactFields) =>
    upsertContactAndRecheck(tx, workspaceId, userId, fields, issuedAt * 1000);
  const fields = {
    ...(name !== undefined && { name }),
    ...(email !== undefined && { email }),
  };
  const { visitorId } = await write({
    ...fields,
    ...(attributes !== undefined && { attributes }),
  }).catch((error: unknown) => {
    if (error instanceof AttributesFullError) return write(fields);
    throw error;
  });
  return visitorId;
}

interface Identified {
  visitorId: string;
  signedIn: boolean;
  expiresAt?: Date;
  /** Came through a reply email's link, on this server's own page. */
  link?: true;
  /** The host site's ID for a signed-in user. */
  userId?: string;
}

/** A browser's own token, a reply email's chat link, or a token the host site signed. */
export type TokenKind = "browser" | "link" | "host";

export interface WidgetToken {
  value: string;
  /** Null when the request has no token. */
  kind: TokenKind | null;
}

/** The one place that decides a token's kind. Only the prefix counts here; each kind checks the rest. */
export function tokenKind(token: string): TokenKind | null {
  if (token === "") return null;
  if (isBrowserToken(token)) return "browser";
  if (isChatLinkToken(token)) return "link";
  return "host";
}

/** The request's bearer token, read once by the access check. */
export function widgetToken(authorization: string | undefined): WidgetToken {
  const value = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  return { value, kind: tokenKind(value) };
}

/**
 * The anonymous visitor that holds this browser token, or null. A token unused for a year has
 * expired. Each use renews it, with one write a day at most, unless `renew` is false.
 */
async function browserVisitor(
  tx: Transaction,
  workspaceId: string,
  token: string,
  renew = true,
): Promise<string | null> {
  const [row] = await tx
    .select({
      id: visitor.id,
      stale: sql<boolean>`${visitor.tokenUsedAt} < now() - interval '1 day'`,
    })
    .from(visitor)
    .where(
      and(
        eq(visitor.workspaceId, workspaceId),
        eq(visitor.tokenHash, sha256Hex(token)),
        gt(visitor.tokenUsedAt, sql`now() - interval '1 year'`),
      ),
    );
  if (row === undefined) return null;
  if (renew && row.stale) {
    await tx
      .update(visitor)
      .set({ tokenUsedAt: sql`now()` })
      .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, row.id)));
  }
  return row.id;
}

/** A token whose signature and workspace check out, before any database work. */
type CheckedToken =
  { kind: "browser" | "link"; value: string } | { kind: "host"; identity: HostIdentity };

/**
 * Checks what a token proves without the database, so a forged, expired or foreign token costs no
 * transaction and takes none of the workspace's turns. Null when it can prove nothing.
 */
async function checkToken(
  found: WidgetWorkspace,
  publicKey: string,
  { value, kind }: WidgetToken,
): Promise<CheckedToken | null> {
  switch (kind) {
    case null:
      return null;
    case "browser":
      return { kind, value };
    case "link":
      return chatLinkWorkspace(value) === found.id ? { kind, value } : null;
    case "host": {
      const identity = await verifyHostToken(value, found.signingSecret, publicKey);
      return identity === null ? null : { kind, identity };
    }
  }
}

/** The visitor behind a checked token, or null when the database knows no such visitor. */
async function authenticate(
  tx: Transaction,
  found: WidgetWorkspace,
  token: CheckedToken,
): Promise<Identified | null> {
  switch (token.kind) {
    case "browser": {
      const visitorId = await browserVisitor(tx, found.id, token.value);
      return visitorId === null ? null : { visitorId, signedIn: false };
    }
    case "link": {
      const link = await chatLinkVisitor(tx, found.id, token.value);
      return link === null ? null : { visitorId: link.visitorId, signedIn: false, link: true };
    }
    case "host":
      return {
        visitorId: await signedInVisitor(tx, found.id, token.identity),
        signedIn: true,
        expiresAt: token.identity.expiresAt,
        userId: token.identity.userId,
      };
  }
}

/**
 * The visitor a token names, without creating one: a page report must not store a signed-in user
 * who never chatted. Undefined for a token that does not work, and null for no visitor yet.
 */
async function knownVisitor(
  db: Database,
  found: WidgetWorkspace,
  publicKey: string,
  { value, kind }: WidgetToken,
): Promise<string | null | undefined> {
  if (kind === "browser") {
    const visitorId = await withWorkspace(db, found.id, (tx) =>
      browserVisitor(tx, found.id, value),
    );
    return visitorId ?? undefined;
  }
  if (kind !== "host") return undefined;
  const identity = await verifyHostToken(value, found.signingSecret, publicKey);
  if (identity === null) return undefined;
  const [row] = await withWorkspace(db, found.id, (tx) =>
    tx
      .select({ id: visitor.id })
      .from(visitor)
      .where(and(eq(visitor.workspaceId, found.id), eq(visitor.userId, identity.userId))),
  );
  return row?.id ?? null;
}

/**
 * Whether a stream's client may still read, from current data in the read's own transaction: the
 * key still opens an active workspace, the site is still allowed, and the token still works. It
 * writes nothing, or an older tab's token would overwrite newer user data on every wake.
 */
async function mayStillRead(
  tx: Transaction,
  workspaceId: string,
  publicKey: string,
  origin: string,
  identified: Identified,
  { value, kind }: WidgetToken,
): Promise<boolean> {
  const result = await tx.execute<{
    id: string;
    allowed_origins: string[];
    signing_secret: string;
  }>(sql`select * from widget_workspace(${publicKey})`);
  const current = result.rows[0];
  if (current?.id !== workspaceId) return false;
  if (!identified.link && !current.allowed_origins.includes(origin)) return false;
  switch (kind) {
    case null:
      return false;
    case "browser":
      return (await browserVisitor(tx, workspaceId, value, false)) !== null;
    case "link":
      return (await chatLinkVisitor(tx, workspaceId, value)) !== null;
    case "host":
      return (await verifyHostToken(value, current.signing_secret, publicKey)) !== null;
  }
}

async function visitorView(db: Database, workspaceId: string, identified: Identified) {
  const { visitorId, signedIn } = identified;
  return withWorkspace(db, workspaceId, async (tx) => {
    // The open one first, if there is one.
    const [saved] = await tx
      .select({
        hasEmail: sql<boolean>`${visitor.email} is not null`,
        lastReadSeq: visitor.lastReadSeq,
        status: conversation.status,
      })
      .from(visitor)
      .leftJoin(conversation, joinVisitor())
      .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId)))
      .orderBy(sql`${conversation.status} = 'open' desc`)
      .limit(1);
    const lastReadSeq = saved?.lastReadSeq ?? 0n;
    const unread =
      saved === undefined ? 0 : await countUnreadReplies(tx, workspaceId, visitorId, lastReadSeq);
    const [current] = await tx
      .select({ generation: workspace.feedGeneration })
      .from(workspace)
      .where(eq(workspace.id, workspaceId));
    return {
      visitorId,
      signedIn,
      openConversation: saved?.status === "open",
      chatted: saved?.status != null,
      hasEmail: saved?.hasEmail ?? false,
      lastReadSeq: lastReadSeq.toString(),
      unread,
      readCursor: formatCursor({ generation: current?.generation ?? 0, seq: lastReadSeq }),
    };
  });
}

const BLOCKED = failure("blocked", "You cannot send messages in this chat.");

/**
 * Saves where a visitor with a token is, when it changed, and returns their newest conversation,
 * open first, for the live view's "Chatting" link.
 */
async function notePlace(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  country: string | null,
  timeZone: string | null,
): Promise<string | null> {
  if (country !== null || timeZone !== null) {
    await tx
      .update(visitor)
      .set({
        ...(country !== null && { country }),
        ...(timeZone !== null && { timeZone }),
      })
      .where(
        and(
          eq(visitor.workspaceId, workspaceId),
          eq(visitor.id, visitorId),
          sql`(${visitor.country} is distinct from coalesce(${country}, ${visitor.country}) or ${visitor.timeZone} is distinct from coalesce(${timeZone}, ${visitor.timeZone}))`,
        ),
      );
  }
  const [newest] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.visitorId, visitorId)))
    .orderBy(sql`${conversation.status} = 'open' desc`, desc(conversation.updatedAt))
    .limit(1);
  return newest?.id ?? null;
}

/** Whether Settings > Appearance lets visitors send files as well as uploads. */
async function visitorFilesAllowed(tx: Transaction, workspaceId: string): Promise<boolean> {
  const [row] = await tx
    .select({ allowed: widgetSettings.visitorFiles })
    .from(widgetSettings)
    .where(eq(widgetSettings.workspaceId, workspaceId));
  return row?.allowed === true;
}

/**
 * The open conversation a visitor's draft belongs to, or null when the workspace turned the preview
 * off, the visitor is blocked, or they have no open conversation. One statement.
 */
async function typingConversation(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .innerJoin(
      visitor,
      and(
        eq(visitor.workspaceId, conversation.workspaceId),
        eq(visitor.id, conversation.visitorId),
      ),
    )
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, visitorId),
        eq(conversation.status, "open"),
        isNull(visitor.blockedAt),
        sql`exists (select 1 from ${widgetSettings} where ${widgetSettings.workspaceId} = ${workspaceId} and ${widgetSettings.typingPreview})`,
      ),
    )
    .orderBy(desc(conversation.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/** Requests a minute from one address to every workspace's widget, refused ones included. */
const REQUESTS_PER_ADDRESS = 3000;
/** Tabs that one address shows in a workspace's live view: a large office, and far under its cap. */
const LIVE_TABS_PER_ADDRESS = 200;

// name, largest count and window in seconds. Each is per workspace and client address, so a busy
// office shares one count and another site's visitors never share it.
function limitFor(method: string, path: string): [string, number, number] {
  if (method === "GET") return ["widget-read", 600, 60];
  if (path.endsWith("/visitors")) return ["widget-visitors", 20, 3600];
  if (path.endsWith("/messages")) return ["widget-send", 60, 60];
  if (path.endsWith("/uploads")) return ["widget-upload", 10, 60];
  // A single-page site reports each change of address, and a page should not need more.
  if (path.endsWith("/page")) return ["widget-page", 30, 60];
  if (path.endsWith("/context")) return ["widget-context", 30, 60];
  // A beat a minute for each tab, and many tabs behind one office's address.
  if (path.endsWith("/beat") || path.endsWith("/leave")) return ["widget-beat", 240, 60];
  // Two drafts a second while typing, with room for a few tabs.
  if (path.endsWith("/typing")) return ["widget-typing", 150, 60];
  return ["widget-write", 120, 60];
}

const WaitingSchema = z
  .object({
    id: z.string(),
    body: z.string(),
    buttons: z.array(ButtonSchema),
    // How it asks to show: the launcher's badge, a card above it, or the open chat.
    show: z.enum(OUTBOUND_SHOWS),
    // The visitor read it already, in this tab or another.
    read: z.boolean(),
    fromBot: z.boolean(),
    authorName: z.string().nullable(),
    authorPictureUrl: z.string().nullable(),
    authorId: z.string().nullable(),
    // The campaign it comes from, or null.
    campaignId: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("WaitingMessage");

const ButtonPress = z.object({ button: ButtonIndex });
const campaignParams = params.extend({ id: z.uuid() });

const pageShowRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/campaigns/{id}/show",
  security: VISITOR_TOKEN_OR_NONE,
  summary: "The card of a page campaign that the loader saw due, for this visitor",
  description:
    "With or without a token: a visitor who does not exist yet sees only a campaign for everyone. It counts as shown in the campaign's results, and stores nothing about the visitor.",
  request: {
    params: campaignParams,
    body: jsonBody(CardLanguage),
  },
  responses: {
    200: jsonAnswer("The card", z.object({ outboundMessage: WaitingSchema })),
    ...WIDGET_WRITE_ERRORS,
    404: errorAnswer("not_found: no such live page campaign for this visitor"),
  },
});

const pageCountRoute = <B extends z.ZodObject>(path: "read" | "press", summary: string, body: B) =>
  createRoute({
    method: "post",
    path: `/v1/widget/{key}/campaigns/{id}/${path}`,
    security: VISITOR_TOKEN_OR_NONE,
    summary,
    request: {
      params: campaignParams,
      body: jsonBody(body),
    },
    responses: {
      200: { description: "Counted", content: okContent },
      ...WIDGET_WRITE_ERRORS,
      404: errorAnswer("not_found: no such live page campaign, or no such button"),
    },
  });

const pageReadRoute = pageCountRoute(
  "read",
  "The visitor read a page campaign's card: it counts in the campaign's results",
  CardLanguage,
);
const pagePressRoute = pageCountRoute(
  "press",
  "The visitor chose a page campaign's button that opens a page or dismisses, by its place",
  ButtonPress.extend(CardLanguage.shape),
);

const outboundParams = params.extend({ id: z.uuid() });

const waitingRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/outbound-messages",
  security: VISITOR_TOKEN,
  summary: "The outbound messages that wait to show to this visitor, oldest first",
  description:
    "Each is checked again now. One that would join the open conversation goes in it and arrives on the stream instead. Fetching one delivers it.",
  request: { params },
  responses: {
    200: jsonAnswer("The waiting messages", z.object({ outboundMessages: z.array(WaitingSchema) })),
    ...WIDGET_TOKEN_ERRORS,
  },
});

const articlesRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/articles",
  summary: "List published help articles by title or search them by keyword, best matches first",
  description: "No visitor token required. Each result contains only the article ID and title.",
  request: {
    params,
    query: z.object({
      q: ArticleSearch.optional(),
      locale: ArticleLocale.optional().openapi({
        description:
          "The visitor's language. Without an article in it, the answer has the help center's first language",
      }),
    }),
  },
  responses: { ...INVALID, 200: jsonAnswer("The articles", PublicArticles), ...WIDGET_ERRORS },
});

const articleRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/articles/{id}",
  summary: "Read a published help article",
  request: { params: outboundParams },
  responses: {
    ...INVALID,
    200: jsonAnswer("The article", PublicArticle),
    ...WIDGET_ERRORS,
    404: errorAnswer("not_found: there is no such article, or it is a draft"),
  },
});

const outboundReadRoute = createRoute({
  method: "post",
  path: "/v1/widget/{key}/outbound-messages/{id}/read",
  security: VISITOR_TOKEN,
  summary: "Say that the visitor read an outbound message. A repeat changes nothing",
  request: { params: outboundParams },
  responses: {
    ...INVALID,
    200: { description: "Read", content: okContent },
    ...WIDGET_TOKEN_ERRORS,
    404: errorAnswer("not_found: not this visitor's, or it ended"),
  },
});

const pressRoute = (path: "dismiss" | "click", summary: string) =>
  createRoute({
    method: "post",
    path: `/v1/widget/{key}/outbound-messages/{id}/${path}`,
    security: VISITOR_TOKEN,
    summary,
    request: {
      params: outboundParams,
      body: jsonBody(ButtonPress),
    },
    responses: {
      200: { description: "Recorded", content: okContent },
      ...WIDGET_WRITE_ERRORS,
      404: errorAnswer("not_found: not this visitor's, it ended, or it has no such button"),
    },
  });

const dismissRoute = pressRoute(
  "dismiss",
  "The visitor chose a dismiss button, by its place: the message ends as dismissed",
);
const clickRoute = pressRoute(
  "click",
  "The visitor chose a button that opens a page, by its place",
);

/** A waiting message as the widget shows it. */
const waitingView = (
  urls: ImageUrls,
  workspaceId: string,
  senders: Senders,
  one: WidgetOutbound,
) => ({
  id: one.id,
  body: one.body ?? "",
  buttons: one.buttons,
  show: one.show,
  read: one.readAt !== null,
  campaignId: one.campaignId,
  ...visitorSender(urls, workspaceId, senders, one),
  createdAt: one.createdAt.toISOString(),
});

/** A visitor's own message has no author to look up. */
const NO_SENDERS: Senders = { authors: new Map(), team: null };

interface WidgetOptions {
  db: Database;
  outbound: Outbound;
  uploads: Uploads | undefined;
  imageUrls: ImageUrls;
  ipSecret: string;
  limits: Limits;
  live: Live;
  logger: Logger;
  rateLimit: RateLimit;
  /** Counts open streams per visitor and per address, on every install. */
  slots: Slots;
  stream: StreamOptions;
  /** Which visitors have a stream open, for the operator app. */
  visitorPresence: VisitorPresence;
  lastSeen: LastSeen;
  /** This server's own origin, where a chat link's page runs. */
  ownOrigin: string | undefined;
  /** The domain that every help center has a name on, if the server has one. */
  helpDomain?: string | undefined;
  /** The tabs of the site open now, for the operators. */
  liveVisitors: LiveVisitors;
  countryOf: CountryOf;
  /** Notes where the widget loaded and where it was refused, for the install check. */
  sites: SiteSignals;
  /** Tells the cloud's admins when a workspace's widget first loads on a site. */
  notice: NoticeCloud | undefined;
  /** Who can take a new chat now, when the workspace assigns in turn. */
  whoCanTake: WhoCanTake;
  /** Dinghy Cloud only. */
  copyVisitorReply: CopyVisitorReply | undefined;
}

/** A person with several tabs open. */
const STREAMS_PER_VISITOR = 10;
/** An office behind one address. */
const STREAMS_PER_ADDRESS = 50;

const CLIENT_STREAM_LIMIT = failure(
  "too_many_streams",
  "Too many connections are open from this browser or network. Try again later.",
);

export function registerWidgetRoutes(
  app: App,
  {
    db,
    outbound,
    uploads,
    imageUrls: urls,
    ipSecret,
    limits,
    live,
    logger,
    rateLimit,
    slots,
    stream,
    visitorPresence,
    lastSeen,
    ownOrigin,
    helpDomain,
    liveVisitors,
    countryOf,
    sites,
    notice,
    whoCanTake,
    copyVisitorReply,
  }: WidgetOptions,
): void {
  const view = (workspaceId: string, message: VisitorMessage, senders = NO_SENDERS) =>
    messageView(uploads, urls, workspaceId, senders, message);

  /** A page of the visitor's messages, with the authors of its replies. */
  const pageOf = async (
    tx: Transaction,
    workspaceId: string,
    visitorId: string,
    after: Cursor | undefined,
    limit: number,
  ) => {
    const page = await listVisitorMessages(tx, workspaceId, visitorId, after, limit);
    return { ...page, senders: await sendersOf(tx, urls, workspaceId, page.messages) };
  };

  const newestPageOf = async (
    tx: Transaction,
    workspaceId: string,
    visitorId: string,
    before?: bigint,
  ) => {
    const page = await listNewestVisitorMessages(tx, workspaceId, visitorId, before, NEWEST_PAGE);
    return { ...page, senders: await sendersOf(tx, urls, workspaceId, page.messages) };
  };

  /**
   * The visitor behind the request's token, or null, which each route answers with its own 401.
   * Not a middleware, because creating a visitor needs no token.
   */
  const identify = async <P extends string, I extends Input>(c: Context<AppEnv, P, I>) => {
    const found = c.get("workspace");
    const checked = await checkToken(found, c.req.param("key") ?? "", c.get("widgetToken"));
    if (checked === null) return null;
    return withWorkspace(db, found.id, (tx) => authenticate(tx, found, checked));
  };

  // Before the access check, which reads the workspace, so refused requests stay bounded too.
  app.use(
    "/v1/widget/:key/*",
    limitByIp(rateLimit, "widget-address", REQUESTS_PER_ADDRESS, MINUTE_SECONDS),
  );
  app.use("/v1/widget/:key/*", widgetAccess(db, ownOrigin, helpDomain, sites));
  // After the access check, so a refusal here also carries the CORS headers the browser needs.
  app.use("/v1/widget/:key/*", async (c, next) => {
    const [name, max, windowSeconds] = limitFor(c.req.method, c.req.path);
    const subject = `${c.get("workspace").id}|${c.get("clientIp")}`;
    const wait = await rateLimit.hit(name, subject, max, windowSeconds);
    return wait === null ? next() : tooManyRequests(c, wait);
  });

  app.openapi(createVisitorRoute, async (c) => {
    const { id: workspaceId } = c.get("workspace");
    const token = newBrowserToken();
    const ipHash = hashIp(ipSecret, workspaceId, c.get("clientIp"));
    const row = await withWorkspace(db, workspaceId, async (tx) => {
      // Someone blocked by address must not get a new identity by clearing their browser.
      if (await isAddressBlocked(tx, workspaceId, ipHash)) return "blocked" as const;
      const [created] = await tx
        .insert(visitor)
        .values({
          workspaceId,
          tokenHash: sha256Hex(token),
          lastIpHash: ipHash,
          device: deviceLine(c.req.header("user-agent")),
        })
        .returning({ id: visitor.id });
      if (created === undefined) throw new Error("The visitor insert returned no row");
      // A new visitor is checked against every live campaign, as a new contact from a server is.
      await recheckCampaigns(tx, workspaceId, created.id, "all");
      return created;
    });
    if (row === "blocked") return c.json(BLOCKED, 403);
    return c.json({ visitorId: row.id, token }, 201);
  });

  // The longest message is well under this, and it stops an oversized body before it is parsed.
  const smallBody = bodyLimit({ maxSize: 64 * 1024 });
  app.use("/v1/widget/:key/*", (c, next) =>
    c.req.path.endsWith("/uploads") ? next() : smallBody(c, next),
  );

  app.openapi(sendMessageRoute, async (c) => {
    const found = c.get("workspace");
    const checked = await checkToken(found, c.req.param("key"), c.get("widgetToken"));
    if (checked === null) return c.json(UNAUTHORIZED, 401);
    const ipHash = hashIp(ipSecret, found.id, c.get("clientIp"));
    const online = await whoCanTake(found.id);
    const copy =
      checked.kind === "host"
        ? ((await copyVisitorReply?.(found.id, checked.identity.userId, undefined)) ?? null)
        : null;
    // One transaction from the token to the message, so a send costs one round of begin and commit.
    const result = await catchInvalidQuote(
      catchClosed(
        finishCopy(copy, () =>
          withWorkspace(db, found.id, async (tx) => {
            await copy?.lock(tx);
            const identified = await authenticate(tx, found, checked);
            if (identified === null) return UNKNOWN_TOKEN;
            if (await isBlocked(tx, found.id, identified, ipHash)) return null;
            await noteVisitorAddress(tx, found.id, identified.visitorId, ipHash);
            const { page, outboundIds, button, pageCampaign, ...input } = c.req.valid("json");
            const fromPage =
              pageCampaign === undefined
                ? null
                : await answerPageCampaign(tx, found.id, pageCampaign.id, {
                    visitorId: identified.visitorId,
                    language: pageCampaign.language ?? null,
                  });
            const pressed =
              fromPage !== null && pageCampaign?.button !== undefined
                ? { outboundMessageId: fromPage, index: pageCampaign.button }
                : button;
            const appended = await appendVisitorReply(
              tx,
              found.id,
              { kind: "visitor", visitorId: identified.visitorId },
              { ...input, page: identified.link ? null : sitePage(page, c.req.header("origin")) },
              online,
              {
                outboundIds: fromPage === null ? outboundIds : [...outboundIds, fromPage],
                button: pressed,
              },
            );
            if (appended.created) await copy?.apply(tx, appended.message, appended.answered);
            return { ...appended, visitorId: identified.visitorId };
          }),
        ),
      ),
    );
    if (result === UNKNOWN_TOKEN) return c.json(UNAUTHORIZED, 401);
    if (result instanceof InvalidReplyToError) return c.json(INVALID_REPLY_TO, 400);
    // Closed since the check at the door: the same answer as an unknown key.
    if (result instanceof WorkspaceClosedError) return c.json(ORIGIN_NOT_ALLOWED, 403);
    if (result === null) return c.json(BLOCKED, 403);
    // After the commit. A lost signal only delays delivery, because a stream reads from Postgres.
    if (result.created) {
      wakeConversation(live, found.id, result.visitorId);
    }
    return c.json(
      {
        ...view(found.id, visitorMessage(result.message)),
        conversationStarted: result.conversationStarted,
      },
      result.created ? 201 : 200,
    );
  });

  app.openapi(streamRoute, async (c) => {
    const found = c.get("workspace");
    const { key } = c.req.valid("param");
    const token = c.get("widgetToken");
    const origin = siteOrigin(c, ownOrigin) ?? "";
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { after, newest } = c.req.valid("query");
    const { visitorId, expiresAt } = identified;
    const lease = streamLeaseMs(stream);
    // One visitor or one address must not fill the workspace's places, or this instance's memory.
    const held: { release(): void }[] = [];
    const release = () => {
      for (const slot of held) slot.release();
    };
    const refuse = (refusal: typeof STREAM_LIMIT) => {
      release();
      c.header("retry-after", String(STREAM_RETRY_SECONDS));
      return c.json(refusal, 429);
    };
    const forVisitor = await slots.take(
      `dinghy:streams:widget-visitor:${visitorId}`,
      STREAMS_PER_VISITOR,
      lease,
    );
    if (forVisitor === null) return refuse(CLIENT_STREAM_LIMIT);
    held.push(forVisitor);
    const address = hashIp(ipSecret, found.id, c.get("clientIp"));
    const forAddress = await slots.take(
      `dinghy:streams:widget-address:${address}`,
      STREAMS_PER_ADDRESS,
      lease,
    );
    if (forAddress === null) return refuse(CLIENT_STREAM_LIMIT);
    held.push(forAddress);
    const inWorkspace = await limits.openStream(found.id, "widget", lease);
    if (inWorkspace === null) return refuse(STREAM_LIMIT);
    held.push(inWorkspace);
    held.push(visitorPresence.open(found.id, visitorId));
    held.push({ release: () => lastSeen.left(found.id, visitorId) });
    return openLiveStream(c, {
      live,
      release,
      logger,
      options: stream,
      workspaceId: found.id,
      subscriber: visitorId,
      // Only this visitor's own notices reach it: a bot that types a reply.
      notices: (notice) => notice,
      expiresAt,
      after: after === undefined ? undefined : parseCursor(after),
      read: async (position) => {
        // Checked again before each page, in the page's own transaction, from current data: a
        // changed origin list or signing secret, a closed workspace or a dead token ends the stream.
        // A resync leaves the position at 0, so its replay starts with the newest page too.
        const fromNewest = newest && (position === undefined || position.seq === 0n);
        const page = await readWorkspace(db, found.id, async (tx) => {
          if (!(await mayStillRead(tx, found.id, key, origin, identified, token))) return null;
          return fromNewest
            ? {
                ...(await newestPageOf(tx, found.id, visitorId)),
                hasMore: false,
                resync: false,
              }
            : pageOf(tx, found.id, visitorId, position, STREAM_PAGE);
        });
        if (page === null) return null;
        // This page is not in change order, so a client that has only part of it must read it again.
        const restart = fromNewest
          ? { id: formatCursor({ generation: page.cursor.generation, seq: 0n }) }
          : {};
        return {
          ...page,
          items: page.messages.map((message) => ({
            ...restart,
            event: "message",
            seq: message.seq,
            data: view(found.id, message, page.senders),
          })),
        };
      },
    });
  });

  app.openapi(listMessagesRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { after, limit } = c.req.valid("query");
    const page = await withWorkspace(db, found.id, (tx) =>
      pageOf(
        tx,
        found.id,
        identified.visitorId,
        after === undefined ? undefined : parseCursor(after),
        limit,
      ),
    );
    return c.json(
      {
        messages: page.messages.map((message) => view(found.id, message, page.senders)),
        cursor: formatCursor(page.cursor),
        hasMore: page.hasMore,
        resync: page.resync,
      },
      200,
    );
  });

  app.openapi(olderMessagesRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const before = BigInt(c.req.valid("query").before);
    const page = await withWorkspace(db, found.id, (tx) =>
      newestPageOf(tx, found.id, identified.visitorId, before),
    );
    return c.json(
      {
        messages: page.messages.map((message) => view(found.id, message, page.senders)),
        hasOlder: page.hasOlder,
      },
      200,
    );
  });

  if (uploads !== undefined) {
    app.openapi(sendUploadRoute, async (c) => {
      const found = c.get("workspace");
      const identified = await identify(c);
      if (identified === null) return c.json(UNAUTHORIZED, 401);
      const { clientId, page, replyToMessageId, filename } = c.req.valid("query");
      const ipHash = hashIp(ipSecret, found.id, c.get("clientIp"));
      const checked = await withWorkspace(db, found.id, async (tx) => {
        if (await isBlocked(tx, found.id, identified, ipHash)) return null;
        await noteVisitorAddress(tx, found.id, identified.visitorId, ipHash);
        const sent = await sentClientIds(tx, found.id, identified.visitorId, [clientId]);
        return {
          filesAllowed: await visitorFilesAllowed(tx, found.id),
          isRetry: sent.has(clientId),
        };
      });
      if (checked === null) return c.json(BLOCKED, 403);
      const online = await whoCanTake(found.id);
      const outcome = await catchInvalidQuote(
        catchClosed(
          uploads.receive(
            c.req.raw,
            found.id,
            async (attachment) => {
              const from = { visitorId: identified.visitorId, clientAddress: c.get("clientIp") };
              const wait = checked.isRetry
                ? null
                : await spendVisitorUpload(
                    rateLimit,
                    { workspaceId: found.id, ...from },
                    attachment.byteSize,
                  );
              // Not created, so the stored object goes.
              if (wait !== null) return { created: false as const, wait };
              const copy =
                identified.userId === undefined
                  ? null
                  : ((await copyVisitorReply?.(found.id, identified.userId, attachment)) ?? null);
              return finishCopy(copy, () =>
                withWorkspace(db, found.id, async (tx) => {
                  await copy?.lock(tx);
                  const appended = await appendVisitorReply(
                    tx,
                    found.id,
                    { kind: "visitor", visitorId: identified.visitorId },
                    {
                      clientId,
                      attachment,
                      page: identified.link ? null : sitePage(page, c.req.header("origin")),
                      replyToMessageId,
                    },
                    online,
                    undefined,
                    limits,
                  );
                  if (appended.created) await copy?.apply(tx, appended.message);
                  return appended;
                }),
              );
            },
            c.get("clientIp"),
            checked.filesAllowed ? filename : null,
          ),
        ),
      );
      if (outcome instanceof InvalidReplyToError) return c.json(INVALID_REPLY_TO, 400);
      // Closed while the upload arrived: the same answer as an unknown key.
      if (outcome instanceof WorkspaceClosedError) return c.json(ORIGIN_NOT_ALLOWED, 403);
      if ("refused" in outcome) return refuseUpload(c, outcome.refused);
      if ("wait" in outcome.result) return tooManyRequests(c, outcome.result.wait);
      if (outcome.result.created) {
        wakeConversation(live, found.id, identified.visitorId);
      }
      const { result } = outcome;
      return c.json(
        {
          ...view(found.id, visitorMessage(result.message)),
          conversationStarted: result.conversationStarted,
        },
        result.created ? 201 : 200,
      );
    });
  }

  app.openapi(markReadRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { seq } = c.req.valid("json");
    const passed = await withWorkspace(db, found.id, async (tx) => {
      const replies = await markRead(tx, found.id, identified.visitorId, BigInt(seq));
      await readInConversation(tx, found.id, replies);
      return replies;
    });
    // After the commit, so an operator's thread shows "Read in chat". A lost notice only waits
    // for the thread's next load. A read of the visitor's own messages changes no receipt.
    if (passed.length > 0)
      live.tell(found.id, { kind: "receipts", visitorId: identified.visitorId });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(rateRoute, async (c) => {
    const { id: workspaceId } = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { visitorId } = identified;
    const { messageId, rating } = c.req.valid("json");
    const rated = await withWorkspace(db, workspaceId, (tx) =>
      rateConversation(tx, workspaceId, visitorId, messageId, rating),
    );
    if (!rated) return c.json(NOT_FOUND, 404);
    wakeConversation(live, workspaceId, visitorId);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(articlesRoute, async (c) => {
    const { id: workspaceId } = c.get("workspace");
    const { q, locale } = c.req.valid("query");
    const found = await withWorkspace(db, workspaceId, async (tx) =>
      listArticles(tx, workspaceId, {
        q,
        publishedOnly: true,
        locale: locale && (await readerLocale(tx, workspaceId, locale)),
      }),
    );
    return c.json({ articles: found.map(({ id, title }) => ({ id, title })) }, 200);
  });

  app.openapi(articleRoute, async (c) => {
    const { id: workspaceId } = c.get("workspace");
    const found = await withWorkspace(db, workspaceId, async (tx) => {
      const row = await readArticle(tx, workspaceId, c.req.valid("param").id, true);
      if (row === null) return null;
      const center = await readCenter(tx, workspaceId);
      const base =
        center?.isPublic && ownOrigin !== undefined
          ? baseOf({ publicUrl: ownOrigin, domain: helpDomain }, center)
          : null;
      const images = await imagesOf(tx, workspaceId, row.body, (id) =>
        urls.article(c.req.valid("param").key, id),
      );
      const { id, title, body } = row;
      // The article's links to other articles need the help center's address on another site.
      const at = (path: string) => (base === null ? null : base + path);
      return { id, title, body, content: parseArticle(body, articleOptions(at, images)) };
    });
    return found === null ? c.json(NOT_FOUND, 404) : c.json(found, 200);
  });

  app.openapi(waitingRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const waiting = await outbound.waiting(found.id, identified.visitorId);
    if (waiting.length === 0) return c.json({ outboundMessages: [] }, 200);
    const senders = await withWorkspace(db, found.id, (tx) =>
      sendersOf(tx, urls, found.id, waiting),
    );
    return c.json(
      { outboundMessages: waiting.map((one) => waitingView(urls, found.id, senders, one)) },
      200,
    );
  });

  app.openapi(outboundReadRoute, async (c) => {
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { id } = c.req.valid("param");
    const read = await outbound.read(c.get("workspace").id, identified.visitorId, id);
    return read ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404);
  });

  for (const [route, kind] of [
    [dismissRoute, "dismiss"],
    [clickRoute, "url"],
  ] as const) {
    app.openapi(route, async (c) => {
      const identified = await identify(c);
      if (identified === null) return c.json(UNAUTHORIZED, 401);
      const { id } = c.req.valid("param");
      const button = { outboundMessageId: id, index: c.req.valid("json").button };
      const done = await outbound.press(c.get("workspace").id, identified.visitorId, button, kind);
      return done ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404);
    });
  }

  /** The visitor behind an optional token, or null for one who does not exist yet. */
  const maybeVisitor = async <P extends string, I extends Input>(c: Context<AppEnv, P, I>) => {
    const token = c.get("widgetToken");
    return (await knownVisitor(db, c.get("workspace"), c.req.param("key") ?? "", token)) ?? null;
  };

  app.openapi(pageShowRoute, async (c) => {
    const found = c.get("workspace");
    const visitorId = await maybeVisitor(c);
    const { language = null } = c.req.valid("json");
    const { id } = c.req.valid("param");
    const card = await withWorkspace(db, found.id, async (tx) => {
      const one = await showPageCampaign(tx, found.id, id, { visitorId, language });
      return one === null ? null : { one, senders: await sendersOf(tx, urls, found.id, [one]) };
    });
    if (card === null) return c.json(NOT_FOUND, 404);
    return c.json({ outboundMessage: waitingView(urls, found.id, card.senders, card.one) }, 200);
  });

  /** Counts a read or a press of a page campaign's card, as it showed in this language. */
  const countPage = async <P extends string, I extends Input>(
    c: Context<AppEnv, P, I>,
    { id, language }: { id: string; language?: Locale | undefined },
    action: Parameters<typeof countPageCampaign>[4],
  ) => {
    const found = c.get("workspace");
    const visitorId = await maybeVisitor(c);
    const viewer = { visitorId, language: language ?? null };
    const counted = await withWorkspace(db, found.id, (tx) =>
      countPageCampaign(tx, found.id, id, viewer, action),
    );
    return counted ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404);
  };

  app.openapi(pageReadRoute, (c) =>
    countPage(c, { ...c.req.valid("param"), ...c.req.valid("json") }, { read: true }),
  );
  app.openapi(pagePressRoute, (c) => {
    const { button, language } = c.req.valid("json");
    return countPage(c, { ...c.req.valid("param"), language }, { button });
  });

  app.openapi(saveEmailRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    // A signed-in visitor's email comes from the host's signed token, not from the browser.
    if (identified.signedIn || identified.link) {
      return c.json(failure("signed_in", "The host site sets this visitor's email."), 403);
    }
    const { email } = c.req.valid("json");
    await withWorkspace(db, found.id, async (tx) => {
      const one = and(eq(visitor.workspaceId, found.id), eq(visitor.id, identified.visitorId));
      const [before] = await tx
        .select({ email: visitor.email })
        .from(visitor)
        .where(one)
        .for("no key update");
      if (before === undefined) return;
      await tx.update(visitor).set({ email }).where(one);
      await revokeEmailedAccess(tx, found.id, identified.visitorId, before.email, email);
      await contactChanged(tx, found.id, identified.visitorId, ["email"]);
    });
    return c.json(await visitorView(db, found.id, identified), 200);
  });

  app.openapi(pageRoute, async (c) => {
    const found = c.get("workspace");
    const token = c.get("widgetToken");
    // A chat link's page is this server's, and its address holds the link's token.
    if (token.kind === "link") return c.json({ ok: true as const }, 200);
    const visitorId = await knownVisitor(db, found, c.req.param("key"), token);
    if (visitorId === undefined) return c.json(UNAUTHORIZED, 401);
    if (visitorId === null) return c.json({ ok: true as const }, 200);
    const { page, title } = c.req.valid("json");
    await withWorkspace(db, found.id, (tx) =>
      recordPage(tx, found.id, visitorId, {
        path: sitePage(page, c.req.header("origin")),
        title: pageTitle(title),
        device: deviceLine(c.req.header("user-agent")),
      }),
    );
    return c.json({ ok: true as const }, 200);
  });

  // Workspaces this process knows an allowed site has loaded, so a beat writes that once.
  const seenWidget = new Set<string>();

  // The loader sends its beat as text/plain, which needs no CORS preflight, so the beat costs one
  // request and not two. The body is the same JSON, and the route reads it as JSON. A loader cached
  // from before sends application/json with a bearer token, which still works.
  app.use("/v1/widget/:key/beat", async (c, next) => {
    if (c.req.header("content-type")?.toLowerCase().startsWith("text/plain")) {
      const headers = new Headers(c.req.raw.headers);
      headers.set("content-type", "application/json");
      c.req.raw = new Request(c.req.raw, { headers });
    }
    await next();
  });

  app.openapi(beatRoute, async (c) => {
    const found = c.get("workspace");
    const { tab, page, title, referrer, timeZone, token: sent } = c.req.valid("json");
    const token: WidgetToken = sent ? { value: sent, kind: tokenKind(sent) } : c.get("widgetToken");
    const path = sitePage(page, c.req.header("origin"));
    const nothing = { ok: true as const, waiting: 0, pages: [] };
    // A chat link's page is this server's, not the site's.
    if (path === null || token.kind === "link") return c.json(nothing, 200);
    const origin = c.req.header("origin") ?? "";
    // The help center is Dinghy's own page, so a chat there says nothing of the install.
    const isOnSite = found.allowedOrigins.includes(origin);
    if (isOnSite && !seenWidget.has(found.id)) {
      // The first step of Get started. It matches no row once set, so it takes no lock then.
      const first = await withWorkspace(db, found.id, (tx) =>
        tx
          .update(workspace)
          .set({ widgetSeenAt: sql`now()` })
          .where(and(eq(workspace.id, found.id), isNull(workspace.widgetSeenAt)))
          .returning({ id: workspace.id }),
      );
      seenWidget.add(found.id);
      if (first.length > 0) {
        notice?.({
          kind: "widget_installed",
          workspaceId: found.id,
          origin,
        });
      }
    }
    if (isOnSite) await sites.siteSeen(found.id, origin);
    const country = countryOf(c.get("clientIp"));
    // The time zone, when the server knows it too, under one spelling.
    const zone =
      timeZone !== undefined && isTimeZone(timeZone) ? canonicalTimeZone(timeZone) : null;
    // A token that no longer works still counts the tab, as a visitor with none.
    const known = (await knownVisitor(db, found, c.req.param("key"), token)) ?? null;
    // One transaction for the visitor's place, their campaigns' checks and the page campaigns.
    const { conversationId, pages } = await withWorkspace(db, found.id, async (tx) => {
      let open: string | null = null;
      if (known !== null) {
        open = await notePlace(tx, found.id, known, country, zone);
        await recheckCampaigns(tx, found.id, known, BEAT_FIELDS);
      }
      return { conversationId: open, pages: await pageCampaigns(tx, found.id, known) };
    });
    const address = hashIp(ipSecret, found.id, c.get("clientIp"));
    const place = await slots.take(
      `dinghy:live-tabs:${address}`,
      LIVE_TABS_PER_ADDRESS,
      LIVE_TTL_MS,
      tab,
    );
    if (place !== null) {
      await liveVisitors.beat(found.id, {
        tab,
        page: path,
        title: pageTitle(title),
        referrer: referrerOrigin(referrer, path),
        // Only a tab's first beat sends the referrer, "" for none.
        arrival: referrer === undefined ? null : isEntrance(referrer, path) ? "entrance" : "inside",
        country,
        timeZone: zone,
        device: deviceLine(c.req.header("user-agent")),
        visitorId: known,
        conversationId,
      });
    }
    if (known === null) return c.json({ ...nothing, pages }, 200);
    return c.json(
      { ok: true as const, waiting: await outbound.shownCount(found.id, known), pages },
      200,
    );
  });

  app.openapi(leaveRoute, async (c) => {
    await liveVisitors.leave(c.get("workspace").id, c.req.valid("query").tab);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(typingRoute, async (c) => {
    const found = c.get("workspace");
    const token = c.get("widgetToken");
    // Never creates a visitor: someone who has not chatted has no conversation to type in.
    const visitorId =
      token.kind === "link"
        ? (await identify(c))?.visitorId
        : await knownVisitor(db, found, c.req.param("key"), token);
    if (visitorId === undefined) return c.json(UNAUTHORIZED, 401);
    if (visitorId === null) return c.json({ ok: true as const }, 200);
    const conversationId = await withWorkspace(db, found.id, (tx) =>
      typingConversation(tx, found.id, visitorId),
    );
    if (conversationId !== null) {
      const { draft } = c.req.valid("json");
      live.tell(found.id, { kind: "typing", conversationId, visitorId, draft });
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(contextRoute, async (c) => {
    const found = c.get("workspace");
    const token = c.get("widgetToken");
    // The chat page that a reply email opens is not the host site, so it has no context to send.
    if (token.kind === "link") return c.json({ ok: true as const }, 200);
    const visitorId = await knownVisitor(db, found, c.req.param("key"), token);
    if (visitorId === undefined) return c.json(UNAUTHORIZED, 401);
    if (visitorId === null) return c.json({ ok: true as const }, 200);
    const report = c.req.valid("json");
    await withWorkspace(db, found.id, async (tx) => {
      const kept = await recordVisitorContext(tx, found.id, visitorId, report);
      if (kept && report.locale !== undefined) {
        await contactChanged(tx, found.id, visitorId, ["language"]);
      }
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(meRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    return c.json(await visitorView(db, found.id, identified), 200);
  });

  app.openapi(mergeRoute, async (c) => {
    const found = c.get("workspace");
    const identified = await identify(c);
    if (identified === null) return c.json(UNAUTHORIZED, 401);
    const { browserToken } = c.req.valid("json");
    // Only a host token proves who signed in. Any other answers as `me`, and nothing moves.
    if (identified.signedIn && isBrowserToken(browserToken)) {
      const merged = await withWorkspace(db, found.id, (tx) =>
        mergeBrowserVisitor(tx, found.id, identified.visitorId, browserToken),
      );
      if (merged) live.wake(found.id, OPERATORS);
    }
    return c.json(await visitorView(db, found.id, identified), 200);
  });
}
