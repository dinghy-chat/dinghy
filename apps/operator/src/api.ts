import type { BillingStateName } from "../../../ee/operator/billing.tsx";
import type { CloudPerson, CloudReport } from "../../../ee/operator/cloud-parts.tsx";
import type { Plan } from "../../../ee/operator/plans.tsx";
import type { Discovery } from "../../../ee/operator/signup.tsx";
import type { components } from "../../../packages/sdk/src/openapi.ts";
import { uploadBody } from "../../../packages/widget/src/compose.ts";
import type { HelpDesign } from "../../../packages/widget/src/help-design.ts";
import type { Quote } from "../../../packages/widget/src/quote.ts";
import type {
  BusinessHours,
  Locale,
  Rating,
  ReplyEmailDelayMinutes,
  SavedAppearance,
  WaitAlertMinutes,
  WidgetSettings,
} from "../../../packages/widget/src/shared.ts";
import { readStream, retryAfterMs } from "../../../packages/widget/src/stream.ts";
import type { AuditEvent } from "../../server/src/audit.ts";
import type {
  CampaignDefinition,
  CampaignResults,
  CampaignSettingsView,
  CampaignView,
} from "../../server/src/campaign-schemas.ts";
import type { Condition } from "../../server/src/conditions.ts";
import type {
  EventKind,
  HelpPageProblem,
  ImportedSide,
  ImportStatus,
  LABEL_COLORS,
} from "../../server/src/db/schema.ts";
import type { CountKind, ImportKind, SkipReason } from "../../server/src/imports/types.ts";
import type { OperatorNotice } from "../../server/src/live.ts";
import { packed } from "./help-design-change.ts";
import { type InboxPage, type ListPosition, listQuery } from "./inbox-pages.ts";
import { type LinkCard, type LinkPreview, sentPreview } from "./link-preview.ts";
import type { ForwardPosition } from "./message-history.ts";

export type {
  CampaignDefinition,
  CampaignResults,
  CampaignSettingsView,
  Condition,
  HelpPageProblem,
  Quote,
};
export type Campaign = CampaignView;
export type CampaignStatus = Campaign["status"];
export type CampaignTrigger = CampaignDefinition["trigger"];
export type CampaignCounts = Campaign["totals"];

/** How many contacts a choice reaches, up to 10,000, with `more` past that. */
type Reach = { count: number; more: boolean };
export interface CampaignEstimate {
  /** The contacts who match the audience now. */
  matching: Reach;
  /** Those a `match` or `event` trigger would have reached in the last 7 days, or null. */
  lastWeek: Reach | null;
}

/** A list's assignee filter: the caller's conversations, or no one's. Null lists everyone's. */
export type Assignee = "me" | "none";

/** Who a visitor is, as the host site signed it. Every list that names a visitor holds this. */
export interface VisitorIdentity {
  id: string;
  email: string | null;
  userId: string | null;
  /** The name the host site signed. */
  name: string | null;
}

export interface Visitor extends VisitorIdentity {
  /** Custom attributes the host site signed. */
  attributes: Record<string, unknown> | null;
  blocked: boolean;
  /** Such as "Chrome on macOS". */
  device: string | null;
  /** The page the widget last reported, as origin and path. */
  lastPage: string | null;
  lastSeenAt: string | null;
  /** ISO 3166-1 alpha-2, from the widget's last beat. */
  country: string | null;
  /** IANA, such as Europe/Paris. */
  timeZone: string | null;
  /** The widget's language. */
  locale: Locale | null;
  /** Only Dinghy Cloud's welcome chat has one: its founder's. */
  pictureUrl: string | null;
  /** A test visitor that a bot's simulated message made. */
  isTest: boolean;
}

/** A page in the visitor's journey, as the widget reported it. */
export interface PageView {
  /** Origin and path, never a query or hash. */
  path: string;
  title: string | null;
  viewedAt: string;
}

/** Open conversations for each assignee filter. */
export interface OpenCounts {
  all: number;
  mine: number;
  unassigned: number;
}

/** On Dinghy Cloud: what a welcome chat is linked to. */
export type WelcomeChat =
  | { with: "founder"; pictureUrl: string | null }
  | {
      with: "workspace";
      name: string;
      access:
        | "active"
        | "waiting_cloud"
        | "read_only"
        | "suspended"
        | "waiting_payment"
        | "deleted";
    }
  | { with: "deleted" };

export type AnalyticsDays = 7 | 30 | 90;

/** Support numbers about the conversations that started in the period. */
export type ReportGroup =
  | "started"
  | "answered"
  | "fast"
  | "closed"
  | "noReply"
  | "noReplyOpen"
  | "noReplyClosed"
  | "outreach";
export type ReportFilter =
  | { group: ReportGroup; days: number; tz: string; asOf: string }
  | { group: "campaign"; campaignId: string };
export interface Analytics {
  asOf: string;
  withVisitor: number;
  noReplyClosed: number;
  automated: number;
  days: number;
  timeZone: string;
  started: number;
  /** Of those, the ones an outbound message started. */
  startedByTeam: number;
  /** Of those, the ones closed now. */
  closed: number;
  answered: number;
  firstReply: {
    medianSeconds: number | null;
    p90Seconds: number | null;
    /** Of the conversations started, the ones with a first reply within 5 minutes. */
    fast: number;
  };
  /** How visitors rated them. */
  ratings: Record<Rating, number>;
  /** The same numbers for a period of the same length just before. */
  previous: {
    withVisitor: number;
    started: number;
    firstReply: { medianSeconds: number | null; fast: number };
  };
  perDay: { date: string; conversations: number }[];
  /** By who sent the first reply, most first. */
  repliers: (
    | { kind: "operator"; operatorId: string; name: string; conversations: number }
    | { kind: "api_key"; apiKeyId: string; name: string; conversations: number }
    /** Deleted operators, all in one. */
    | { kind: "former"; conversations: number }
  )[];
  /** Weekday (Monday first) by hour. */
  hours: number[][];
  /** By each label the conversations have now, most first. */
  labels: { labelId: string; name: string; color: LabelColor; conversations: number }[];
}

/** Values a page sent about the visitor, unsigned. */
type PageContext = Record<string, string | number | boolean | null>;

export interface FoundConversation extends Conversation {
  /** How many messages and notes hold the words. 0 when only the visitor's details match. */
  matchCount: number;
}

/** The order of a list with no queue, which has its own: newest activity or longest wait first. */
export type InboxSort = "activity" | "wait";
export type Queue = "personal" | "waiting" | "snoozed" | "today";

export function nextMidnight() {
  const end = new Date();
  end.setHours(24, 0, 0, 0);
  return end.getTime();
}
export interface Conversation {
  waitingSince?: string;
  queueAt?: string;
  id: string;
  status: "open" | "closed";
  updatedAt: string;
  assigneeOperatorId: string | null;
  /** The page where the visitor started it, as origin and path. */
  startedPage: string | null;
  /** `team` when an outbound message started it. */
  startedBy: "visitor" | "team";
  visitor: Visitor;
  /** What the host page sent with setContext(). Nobody signed it, so it is not verified. */
  pageContext: PageContext | null;
  lastMessage: {
    /** The text, or a file's name. Null for an image, and for a file that was removed. */
    body: string | null;
    kind: ChatKind;
    fromVisitor: boolean;
    createdAt: string;
  } | null;
  /** A welcome chat on Dinghy Cloud. */
  welcome: boolean;
  /**
   * Who handles it: a bot that took part while no person handles it, the assigned person, or the
   * team when a person handles it unassigned. Null when no bot took part and no person handles it.
   */
  handler:
    | { kind: "bot"; apiKeyId: string; name: string }
    | { kind: "person"; operatorId: string; name: string; since: string }
    | { kind: "team"; since: string }
    | null;
  /** The bot that took part last, whoever handles it now. Null when no bot took part. */
  bot: { apiKeyId: string; name: string } | null;
  /** A visitor message is past this operator's read position. */
  unread: boolean;
  /** Snoozed: it waits for nobody until `until`, or with null until the visitor writes. */
  snooze: Snooze | null;
  labelIds: string[];
}

export type LabelColor = (typeof LABEL_COLORS)[number];

export interface Label {
  id: string;
  name: string;
  color: LabelColor;
}

export type LabelUsage = Label & { openCount: number; totalCount: number };

/** One change to many conversations, which the bulk route makes one by one. */
export type BulkAction =
  | { action: "close" | "mark_read" | "delete" }
  | { action: "assign"; operatorId: string | null }
  | { action: "label"; labelId: string };

/** What a bulk change did to one conversation. */
export type BulkResult = "ok" | "not_found" | "unchanged";

export interface Snooze {
  until: string | null;
}

/** A reply that an API key in draft mode wrote. No visitor has seen it. */
export interface SuggestedReply {
  id: string;
  conversationId: string;
  apiKeyId: string;
  /** The key's name. */
  authorName: string;
  body: string;
  /** `stale`: a visitor message or public operator reply followed it. `replaced`: its key wrote a new one, as asked. */
  status: "open" | "stale" | "sent" | "discarded" | "replaced";
  createdAt: string;
  /** It is open, and its key rewrites drafts. */
  canAskToChange: boolean;
  /** The change that waits on it, or null. */
  changeRequest: ChangeRequest | null;
}

/** An operator's "Ask to change" on a draft, which the key that wrote it answers with a new one. */
export interface ChangeRequest {
  id: string;
  draftId: string;
  instruction: string;
  status: "pending" | "fulfilled" | "cancelled";
  createdAt: string;
}

/** A file that only downloads. `size` is in bytes. */
export type FileAttachment = {
  type: "file";
  url: string;
  name: string;
  size: number;
  removed?: never;
};

/** A message's image or file. One deleted after 12 months, on Dinghy Cloud, keeps only its type. */
type Attachment =
  | {
      type: "image";
      url: string;
      /** A small copy to draw in the thread. An image from before 0.93 has none. */
      previewUrl?: string;
      width: number;
      height: number;
      removed?: never;
    }
  | FileAttachment
  | { type: "image" | "file"; removed: true };

/** The kinds of message that visitors and the team write to each other. */
export type ChatKind = "text" | "image" | "file";

interface MessageFields {
  id: string;
  conversationId: string;
  seq: string;
  /**
   * `closed` and `reopened` are status lines that a close or a reopen wrote, with no body. A `note`
   * is text that only the team sees.
   */
  kind: ChatKind | "closed" | "reopened" | "note";
  fromVisitor: boolean;
  /** The operator who sent it, and their current name. Both null for a visitor's message. */
  authorOperatorId: string | null;
  /** The API key that sent it. Then `authorName` is the key's name. */
  authorApiKeyId: string | null;
  authorName: string | null;
  clientId: string;
  body: string | null;
  /** An `image` or `file` message's upload. */
  attachment: Attachment | null;
  /** The message this one quotes. Its `id` is null when that message was deleted. */
  replyTo: Quote | null;
  /** The card of a reply's first link. A message that a key or a bot wrote has none. */
  link?: LinkCard | null;
  /** When its author last changed its text. */
  editedAt: string | null;
  /** Deleted: no body and no image or file, and the line says so. */
  deleted: boolean;
  /** A bot's handoff note: the member it handed the conversation to, or null for the team. */
  handoff: { operatorId: string | null } | null;
  /** The members a note mentions. Empty for any other message. */
  mentions: string[];
  /** The outbound message it came from, or null. */
  outboundId: string | null;
  /** Who the visitor saw when not the author: a member, or the workspace. */
  sender: "team" | { operatorId: string; name: string | null } | null;
  /** A visitor's answer with an outbound message's button. */
  button: { value: string | null; label: string } | null;
  /** How the visitor rated the chat, on its `closed` line. A server before 0.88 sends none. */
  rating?: Rating | null;
  createdAt: string;
}

/**
 * A key's reply: through the REST API or through MCP. `draft`: an operator sent a key's draft.
 * `email`: the visitor replied to an email, with `fromAddress` when it came from an address other
 * than theirs.
 */
export type MessageVia =
  { via: "api" | "mcp" | "draft" | null } | { via: "email"; fromAddress: string | null };

/** Only the `via` fields of a message, to copy them onto a line. */
export const viaOf = (message: MessageVia): MessageVia =>
  message.via === "email"
    ? { via: "email", fromAddress: message.fromAddress }
    : { via: message.via };

export type Message = MessageFields & MessageVia;

/** Which first steps are done, for the signed-in member. */
export interface GetStarted {
  install: boolean;
  logo: boolean;
  widget: boolean;
  team: boolean;
  notifications: boolean;
  chat: boolean;
  dismissed: boolean;
}

/** One open tab of the site, from its last beat. */
export interface LiveVisitor {
  tab: string;
  /** Origin and path. */
  page: string;
  title: string | null;
  /** Where they came from, as an origin. */
  referrer: string | null;
  country: string | null;
  timeZone: string | null;
  device: string | null;
  startedAt: string;
  /** Only for a visitor who has used the chat. */
  visitor:
    | (VisitorIdentity & {
        conversationId: string | null;
        /** When their open conversation's newest message is theirs, and not snoozed: its time. */
        waitingSince: string | null;
        assigneeOperatorId?: string | null;
      })
    | null;
}

/** The site's numbers for a period, kept by the hour. */
export interface VisitorStats {
  visits: number;
  pageViews: number;
  chats: number;
  /** The period just before, or null when Dinghy has not counted the site for that long. */
  previous: { visits: number; pageViews: number; chats: number } | null;
  peak: { count: number; at: string } | null;
  /** Visits per day, oldest first. */
  series: number[];
  pages: { page: string; title: string | null; count: number }[];
  referrers: { referrer: string | null; count: number }[];
}

export type ContactSort = "lastSeen" | "firstSeen";

/** The attribute keys and event names of the contacts seen last, A to Z. */
export interface ContactFields {
  attributes: { name: string; contacts: number; lastSeenAt: string }[];
  events: { name: string; contacts: number; lastAt: string }[];
}

/** A person with at least one conversation. */
export interface Contact extends VisitorIdentity {
  /** The host site signed who this is, so the name and email are read-only. */
  signedIn: boolean;
  /** They write to the support address, and replies go back there, so the email is read-only. */
  emailOnly: boolean;
  /** The signed `company` attribute. */
  company: string | null;
  country: string | null;
  timeZone: string | null;
  device: string | null;
  lastPage: string | null;
  lastSeenAt: string | null;
  /** First seen. */
  createdAt: string;
  conversationCount: number;
  blocked: boolean;
  /** Only the founder of Dinghy Cloud has one, in a new workspace's welcome chat. */
  pictureUrl: string | null;
}

/** One of a contact's conversations, with its preview and numbers. */
interface ContactConversation {
  id: string;
  status: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  lastBody: string | null;
  /** Null with no message. */
  lastKind: ChatKind | null;
  messageCount: number;
  assigneeName: string | null;
  /** The member or key that closed it. Null while open, or when the visitor closed it. */
  closedBy: string | null;
  firstReplySeconds: number | null;
}

export interface ContactDetail extends Contact {
  /** A widget stream of the visitor's is open now. Null when the server cannot tell. */
  online: boolean | null;
  attributes: Record<string, unknown> | null;
  pageContext: PageContext | null;
  note: string | null;
  conversations: ContactConversation[];
  /**
   * The conversations of other visitors with the same email. `signedIn` false: that visitor only
   * typed the email in the chat.
   */
  sameEmail: (ContactConversation & { visitorId: string; signedIn: boolean })[];
  pages: PageView[];
}

export type { CountKind, ImportKind, SkipReason };
/** A tool Dinghy imports from, or a CSV file from any tool. */
export type ImportSourceId =
  | "crisp"
  | "intercom"
  | "help-scout"
  | "front"
  | "drift"
  | "zendesk"
  | "freshdesk"
  | "freshchat"
  | "gorgias"
  | "livechat"
  | "chatwoot"
  | "papercups"
  | "tidio"
  | "tawkto"
  | "olark"
  | "csv";

/** One import from another tool: its progress while it runs, then its summary. */
export interface ImportJob {
  id: string;
  source: string;
  status: ImportStatus;
  bring: ImportKind[];
  appUserIdsConfirmed: boolean;
  counts: Partial<Record<CountKind, number>>;
  skipped: { name: string; reason: SkipReason }[];
  /** `workspace_closed`, `key_unreadable`, `write_failed`, or the tool's own message. */
  error: string | null;
  /** A rate limit or a failure: the next page waits until then. */
  retryAt: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** What a tool's key can read, before an import starts. */
export interface ImportPreview {
  /** Estimates. Null when the tool cannot say before the import runs. */
  counts: Partial<Record<ImportKind, number | null>>;
  sampleAppUserIds: string[];
  /** The tool's teammates, with the member whose email matched, or null. */
  teammates: { sourceId: string; name: string; email: string | null; operatorId: string | null }[];
  helpCenter?: {
    url: string;
    /** The address belongs to the tool, as acme.crisp.help does, and not to the team. */
    isToolAddress: boolean;
    /** Readers need a password or an account there. */
    isRestricted: boolean;
  };
}

/** A person from another tool. */
export interface ImportedContact {
  id: string;
  source: string;
  name: string | null;
  email: string | null;
  /** Set only when the team confirmed that the tool's user IDs are its app's. */
  appUserId: string | null;
  attributes: Record<string, string>;
  createdAt: string;
}

/** A conversation from another tool, which opens read-only. */
export interface ImportedConversation {
  id: string;
  source: string;
  subject: string | null;
  labels: string[];
  startedAt: string;
  endedAt: string | null;
  messageCount: number;
  /** The first words that were not a note, or the words a search found. */
  preview: string | null;
  contactName: string | null;
  contactEmail: string | null;
}

export interface ImportedMessage {
  id: string;
  side: ImportedSide;
  authorName: string | null;
  operatorId: string | null;
  /** Dinghy Markdown. */
  body: string;
  note: boolean;
  createdAt: string;
  /** `name` is null for an image. */
  files: { id: string; name: string | null; contentType: string; size: number; url: string }[];
}

/** Imported contacts and the conversations they had, newest first. */
export interface ImportedHistory {
  contacts: ImportedContact[];
  conversations: ImportedConversation[];
}

/** How far the visitor has seen the replies: read up to a position, and the ranges emails carried. */
export interface ReplyReceipts {
  readSeq: string;
  emails: { fromSeq: string; toSeq: string; sent: boolean }[];
  /** Outbound messages sent with email off, which no email carried. */
  notEmailed: string[];
}

type OutboundStatus =
  "scheduled" | "sent" | "delivered" | "read" | "replied" | "dismissed" | "cancelled" | "expired";

/** Why an outbound message waits, or why it was cancelled. */
export type OutboundStatusReason =
  | "open_conversation"
  | "open_conversation_skipped"
  | "human_handling"
  | "bots_paused"
  | "blocked"
  | "permission_revoked"
  | "workspace_inactive"
  | "unless_matched"
  | "cancelled_by_request"
  | "conversation_deleted"
  | "audience_unmatched"
  | "frequency_capped"
  | "goal_reached"
  | "outside_business_hours"
  | "outside_send_window"
  | "campaign_paused"
  | "campaign_ended"
  | "control_group";

/** A message from the team to one visitor, which may wait outside any conversation. */
export interface OutboundMessage {
  id: string;
  status: OutboundStatus;
  statusReason: OutboundStatusReason | null;
  visitorId: string;
  /** Null 30 days after it ended. */
  body: string | null;
  sender: "team" | { operatorId: string; name: string } | null;
  author: { kind: "operator" | "key"; id: string; name: string; via: "mcp" | null };
  conversationId: string | null;
  sendAt: string;
  readAt: string | null;
  repliedAt: string | null;
  dismissedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

export interface Me {
  cloudAdmin?: true;
  excludeFromAnalytics?: true;
  hasCreatedWorkspace?: true;
  /** On Dinghy Cloud, the account did not use its one free trial yet. */
  canTry?: true;
  id: string;
  name: string;
  email: string;
  /** The same in every workspace. Null with none. */
  pictureUrl: string | null;
  /** Set Away, in every workspace: the widget does not count this operator online. */
  away: boolean;
  workspaces: {
    workspaceId: string;
    role: Role;
    name: string;
    /** The workspace's logo, for the workspace menu. Null with none. */
    logoUrl: string | null;
    /** An owner or admin paused every bot: API keys and connected apps may not reply or type. */
    botsPaused: boolean;
    /** Who paused the bots, or null when they run or that person is gone. */
    botsPausedBy: string | null;
    /** When the bots were paused, or null when they run. */
    botsPausedAt: string | null;
    /** The names of the contact details the team wants first, in order. */
    pinnedDetails: string[];
    active: boolean;
    /** The subscription ended: operators can read and export, and cannot reply. */
    readOnly: boolean;
    /** An early cloud signup: everything works except the widget, until the cloud opens. */
    waiting: boolean;
    /** The server's admin suspended it: operators can read, and nobody can send. */
    suspended: boolean;
    /** This operator is its only owner, so they cannot leave it. */
    soleOwner: boolean;
    /** For an only owner: who becomes the owner if they delete their account, or null when the
     * workspace goes with it. */
    heir: string | null;
    /**
     * In a cloud free trial that has not been paid yet. Campaigns send no email then, and emails to
     * visitors wait until this time once the day's number was sent.
     */
    trial?: { emailsWaitUntil: string | null };
  }[];
  /** True on the cloud plan, where a workspace waits for payment. */
  billing: boolean;
  /** How this account's delete is confirmed: by a link sent to it, or by typing its email. */
  deleteConfirmation: "email" | "typed";
  /** Who to write to about a suspension, on Dinghy Cloud. Null on a self-hosted server. */
  contact: string | null;
  /** `required`: it is on, and this session must pass the check before anything else works. */
  twoFactor: "off" | "on" | "required";
  /** The recovery codes not used yet. Null unless `twoFactor` is `on`. */
  recoveryCodesLeft: number | null;
  /** When a waiting request removes two-step sign-in, unless someone cancels it, or null. */
  removalCompletesAt: string | null;
  /** A removal request or a reset removed two-step sign-in, so this sign-in asks to turn it on. */
  asksTwoFactorAgain: boolean;
}

export type Role = "owner" | "admin" | "member";

/** What the Appearance form saves: the widget's settings, and the operators the header shows. */
export interface AppearanceSettings extends WidgetSettings {
  /** Operator IDs, in order, for the `chosen` faces. Only members who are still on the team. */
  headerMembers: string[];
}

/** Settings > Business hours. Off, the widget follows presence alone. */
export interface BusinessHoursSettings extends BusinessHours {
  enabled: boolean;
}

/** The saved appearance, as the operator app reads it. */
export type OperatorAppearance = SavedAppearance & AppearanceSettings;

export interface SavedReply {
  id: string;
  /** What follows `/` in the composer. */
  shortcut: string;
  /** Markdown, as a message's. */
  body: string;
  updatedAt: string;
}

export interface ListedArticle {
  id: string;
  /** Its language, such as `en` or `pt-br`. */
  locale: string;
  /** The same in each translation of the article. */
  groupId: string;
  categoryId: string | null;
  title: string;
  /** What search engines and lists show of it. */
  description: string;
  /** Its page on the public help center, or null while it has none. */
  url: string | null;
  /** Readers who said that it helped, and that it did not. */
  helped: number;
  notHelped: number;
  /** Null for a draft. */
  publishedAt: string | null;
  updatedAt: string;
}

export interface Article extends ListedArticle {
  /** Markdown with headings, images, tables and callouts. See article-markdown.ts. */
  body: string;
}

/** What a save of an article sends. */
interface ArticleInput {
  title: string;
  body: string;
  isPublished: boolean;
  description?: string;
  categoryId?: string | null;
}

export interface HelpCategory {
  id: string;
  locale: string;
  /** The same in each translation of the category. */
  groupId: string;
  /** The category of a section, or null for a category. */
  parentId: string | null;
  name: string;
  description: string;
  url: string | null;
}

export interface HelpCenterSettings {
  name: string;
  /** The name in the default address. */
  slug: string;
  isPublic: boolean;
  /** Whether search engines may show it. */
  isIndexed: boolean;
  defaultLocale: string;
  url: string;
  /** The address it has without a domain. */
  defaultUrl: string;
  domain: {
    hostname: string;
    isVerified: boolean;
    records: { type: "CNAME" | "TXT"; name: string; value: string }[];
  } | null;
  /** A folder of the team's own site that forwards here. */
  folderUrl: string | null;
  /** The old tool's own address for the help center, such as https://acme.crisp.help. */
  formerOrigin: string | null;
  design: HelpDesign;
  /** The photo of the design's header. */
  headerImageUrl: string | null;
}

export interface HelpCenterOverview {
  /** Null before the first save. */
  center: HelpCenterSettings | null;
  /** What the first save gives it, unless the save has its own. */
  suggested: { slug: string; name: string; url: string; defaultLocale: string };
  categories: HelpCategory[];
  /** How many addresses of an old help center it has. */
  oldPages: number;
}

/** What a save of the help center's settings sends. */
type HelpCenterChange = Partial<
  Pick<
    HelpCenterSettings,
    "name" | "slug" | "isPublic" | "isIndexed" | "defaultLocale" | "folderUrl"
  > & { hostname: string | null; design: Partial<HelpDesign> }
>;

export type HelpPreviewPage = "home" | "article";

/** An image of an article, which its Markdown names as `image:<id>`. */
export interface HelpImage {
  markdown: string;
  url: string;
  width: number;
  height: number;
}

/** The old help center's addresses, and what differs on the pages here. */
export interface HelpOldPages {
  total: number;
  checked: number;
  withProblems: number;
  /** How many forward from the old tool's address to the same page of the team's domain. */
  forwarded: number;
  /** Published articles with a new address, because the tool did not give the old one. */
  withoutAddress: number;
  pages: { path: string; title: string; problems: HelpPageProblem[]; checkedAt: string }[];
}

/** What the workspace does with a new chat by itself. */
export interface Automations {
  assignInTurn: boolean;
  /** Null while the alert is off. */
  waitAlertMinutes: WaitAlertMinutes | null;
  /** The label a new chat gets, by the page it starts on. */
  pageLabels: { page: string; labelId: string }[];
}

/** The address whose email starts chats. */
export interface EmailInbox {
  /** False on a server that receives no email. */
  isAvailable: boolean;
  /** Null while it is off. */
  address: string | null;
}

/** The team's own address that emails to visitors come from. */
export interface SenderAddress {
  /** False on a server that cannot send from a team's address. */
  isAvailable: boolean;
  /** Bounces or spam reports limit the workspace's emails. */
  isRestricted: boolean;
  /** Null before the setup. */
  sender: {
    address: string;
    name: string;
    status: "waiting" | "ready" | "broken";
    records: {
      type: string;
      host: string;
      value: string;
      priority: number | null;
      isFound: boolean;
    }[];
  } | null;
}

/** One change in the workspace's history, with today's names. */
export interface AuditEntry {
  id: string;
  event: AuditEvent;
  createdAt: string;
  /** Null once their account or key is gone. */
  actor: { kind: "operator" | "key"; name: string } | null;
  /** What it changed: a member, an invited email, a key, a webhook's host or the new name. */
  target: string | null;
  /** The role, the key's level or the sites after the change. */
  detail: string | null;
}

interface TelemetrySettings {
  enabled: boolean;
  locked: boolean;
  preview: Record<string, string | boolean> | null;
}

/** This server's version, and the newest one that GitHub knows. */
export interface UpdateCheck {
  current: string;
  latest: string;
  isNewer: boolean;
  /** The release's notes. */
  url: string;
}

export interface Member {
  away: boolean;
  id: string;
  name: string;
  email: string;
  role: Role;
  pictureUrl: string | null;
  /** Whether the member turned on two-step sign-in, and whether a request to remove it waits. */
  twoFactor: "off" | "on" | "removal_requested";
  /** Whether you may reset their two-step sign-in now. */
  canResetTwoFactor: boolean;
}

export interface PendingInvite {
  id: string;
  email: string;
  role: "admin" | "member";
  expiresAt: string;
}

export interface BlockedVisitor extends VisitorIdentity {
  blockedAt: string;
}

export interface Usage {
  operators: { used: number; limit: number };
  uploadBytes: { used: number; limit: number };
}

export interface WorkspaceSettings {
  publicKey: string;
  allowedOrigins: string[];
  signingSecret: string;
  /** The plan's limits and their use, on Dinghy Cloud. Null with no limits. */
  usage: Usage | null;
  /** What a delete removes. A self-hosted server keeps its only workspace. */
  deletion: { conversations: number; uploads: number; members: number; onlyWorkspace: boolean };
}

/**
 * `send_as_member`: the key may send outbound messages with a member's name and picture.
 * `send_email`: it may send outbound messages that a reply email carries.
 */
export type ApiKeyPermission = "send_as_member" | "send_email";

/** A workspace API key. Its token is shown only when it is made. */
export interface ApiKey {
  id: string;
  /** Visitors and operators see this name on the key's replies. */
  name: string;
  /** Conversations, or Setup, which also reaches the webhooks. */
  level: ApiKeyLevel;
  /** `static`, a key made in Settings, or `oauth`, an app that an owner or admin connected. */
  source: "static" | "oauth";
  replyMode: ReplyMode;
  /** Its bot answers "Ask to change" on its drafts. */
  rewritesDrafts: boolean;
  /** What it may do beyond its level, such as send as a member. */
  permissions: ApiKeyPermission[];
  /** A connected app's origin. Null for a static key. */
  client: ClientOrigin | null;
  createdByName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export const WEBHOOK_EVENTS = [
  "conversation.created",
  "message.created",
  "message.updated",
  "message.deleted",
  "conversation.closed",
  "conversation.reopened",
  "conversation.assigned",
  "conversation.handoff",
  "conversation.given_back",
  "conversation.labeled",
  "draft.change_requested",
  "outbound_message.sent",
  "outbound_message.delivered",
  "outbound_message.read",
  "outbound_message.clicked",
  "outbound_message.replied",
  "outbound_message.dismissed",
  "outbound_message.cancelled",
  "outbound_message.expired",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export type ApiKeyLevel = "conversations" | "setup";
/** `send`: replies go to the visitor. `draft`: they wait for a person to send them. */
export type ReplyMode = "send" | "draft";

/** What a key may do, as Settings sets it. */
export type KeyAccess = Pick<ApiKey, "level" | "replyMode" | "rewritesDrafts" | "permissions">;

export type ListedWebhook = Webhook & {
  latestDelivery: {
    status: WebhookDelivery["status"];
    at: string;
    lastStatus: number | null;
  } | null;
};

export interface Webhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** Who added it, or null for one from before this was kept. */
  createdBy: { kind: "operator" | "key"; name: string } | null;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  eventId: string;
  type: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  /** The HTTP status of the last attempt, or null when it got no answer. */
  lastStatus: number | null;
  lastError: string | null;
  /** The start of the receiver's last refusing answer, up to 2 KB. */
  responseExcerpt: string | null;
  /** The delivery this one sends again, when it is a replay. */
  replayOf: string | null;
  replayedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A test send: delivered with the server's 2xx status, or refused with a status or an error. */
export type WebhookTest =
  | { delivered: true; status: number; error: null }
  | { delivered: false; status: number; error: string | null }
  | { delivered: false; status: null; error: string };

/** The conversations that alert an operator. A teammate's mention always does. */
export type AlertScope = "all" | "mine" | "mentions";

export type AlertChange =
  | { productUpdates: boolean }
  | { email: boolean }
  | { scope: AlertScope }
  | { pauseAway: boolean }
  | { replyEmailDelayMinutes: ReplyEmailDelayMinutes };

export interface AlertSettings {
  productUpdates?: boolean;
  replyEmailDelayMinutes: ReplyEmailDelayMinutes;
  email: boolean;
  scope: AlertScope;
  pauseAway: boolean;
  pushKey: string | null;
  telegramAvailable: boolean;
  emailAvailable: boolean;
}

/** The operator's Telegram chat for alerts, or null with none. */
export interface TelegramStatus {
  chat: { name: string } | null;
}

/** The link that opens the bot with a pairing code, which works once until `expiresAt`. */
export interface TelegramPairing {
  url: string;
  expiresAt: string;
}

export interface BillingState {
  plan?: Plan;
  state: BillingStateName;
  /** Renews, ends, becomes read-only or is deleted on this date, by state. */
  date: string | null;
  payWith: "checkout" | "portal";
}

/** An amount in the currency's smallest unit, such as cents. */
export interface Money {
  amount: number;
  currency: string;
}

/** The plan's price, the card and the newest invoices, read from Stripe. */
export interface BillingDetails {
  /** What the subscription costs per `intervalCount` intervals. Null with no flat amount. */
  price: (Money & { interval: string; intervalCount: number }) | null;
  /** Whether Stripe has anything to charge: a card, or a method that shows none, such as Link. */
  hasPaymentMethod: boolean;
  card: { brand: string; last4: string; expMonth: number; expYear: number } | null;
  invoices: (Money & {
    id: string;
    date: string;
    status: "open" | "paid" | "void" | "uncollectible";
    /** Stripe's page for the invoice, with its PDF. */
    url: string | null;
  })[];
}

export class ApiError extends Error {
  readonly status: number;
  /** The server's error code, such as operator_limit, when its answer had one. */
  readonly code: string | null;
  /** On a refused stream, how long to wait before the next try, from Retry-After. */
  readonly retryMs: number | undefined;
  /** The server's own words, such as the problems of a campaign that does not fit together. */
  readonly detail: string | null;
  constructor(
    status: number,
    code: string | null = null,
    retryMs?: number,
    detail = null as string | null,
  ) {
    super(`The request failed with status ${status}`);
    this.status = status;
    this.code = code;
    this.retryMs = retryMs;
    this.detail = detail;
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
/**
 * A stream with no byte for this long is lost, as after a dropped Wi-Fi that closed nothing. It is a
 * little more than 2 of the server's heartbeats (`heartbeatMs` in apps/server/src/stream.ts).
 */
export const STREAM_SILENCE_MS = 60_000;
/** At least the second that a busy server asks for. */
const BUSY_RETRY_MS = 1000;

/**
 * Sent on `window` when the server refuses a write because the workspace is read-only or
 * suspended, so the app reads the workspace's state again.
 */
export const READ_ONLY_EVENT = "dinghy:read-only";

/** Throws for a failed response, and tells the app when the workspace turned out read-only. */
async function failed(response: Response): Promise<never> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown; message?: unknown };
  } | null;
  const code = typeof body?.error?.code === "string" ? body.error.code : null;
  const detail = typeof body?.error?.message === "string" ? body.error.message : null;
  if (code === "read_only" || code === "suspended") dispatchEvent(new Event(READ_ONLY_EVENT));
  throw new ApiError(response.status, code, undefined, detail);
}

/** Aborts `signal` once nothing was heard for STREAM_SILENCE_MS, which does no harm after the end. */
function watchSilence() {
  const silence = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => silence.abort(), STREAM_SILENCE_MS);
  };
  heard();
  return { signal: silence.signal, heard };
}

/** The inbox's page of conversations. */
export const INBOX_PAGE_SIZE = 50;
/** How long an answer asked for early waits for the load it stands in for. */
const EARLY_MAX_AGE_MS = 10_000;
const early = new Map<string, { at: number; signal: AbortSignal; response: Promise<Response> }>();

/**
 * Asks for the first inbox page of the workspace that most likely opens beside `/me`, which decides
 * it, so the first row comes after one round trip instead of two. The inbox's first load takes it. An
 * address can name any workspace, so the ID is escaped, and nothing takes a refusal.
 */
export function loadInboxEarly(workspaceId: string) {
  const path = `/v1/operator/workspaces/${encodeURIComponent(workspaceId)}/conversations?status=open&${listQuery(INBOX_PAGE_SIZE, { changesAfter: "0" })}`;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = fetch(path, { cache: "no-store", signal });
  // The load that takes it sees the failure. With none, nothing must report it.
  response.catch(() => {});
  early.set(path, { at: Date.now(), signal, response });
}

/** The early request for this path, once, unless it is too old to show. */
function takeEarly(path: string) {
  const found = early.get(path);
  early.delete(path);
  return found !== undefined && Date.now() - found.at < EARLY_MAX_AGE_MS ? found : undefined;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const found =
    init.method === undefined && init.signal === undefined ? takeEarly(path) : undefined;
  // A refusal may be from before the two-step check or a sign-in, and a lost connection, before
  // or during the body, may be back, so the load asks again, within the early request's deadline.
  const page: unknown = await found?.response
    .then((answered) => (answered.ok ? answered.json() : undefined))
    .catch(() => undefined);
  if (page !== undefined) return page as T;
  const send = () =>
    fetch(path, {
      cache: "no-store",
      // Loads run one at a time, so one that never answers would freeze the inbox.
      signal: found?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...init,
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
    });
  let response = await send();
  // A server too busy for this read says when to ask again. Without one more try, a list that an
  // office's return got refused would stay old until the next change.
  if (init.method === undefined && response.status === 503 && response.headers.has("retry-after")) {
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS * (1 + Math.random())));
    response = await send();
  }
  if (!response.ok) return failed(response);
  return (await response.json()) as T;
}

// Slower than the rest, because a phone's upload can take minutes.
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

async function upload<T>(method: "PUT" | "POST", path: string, file: Blob): Promise<T> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    headers: { "content-type": file.type },
    body: file,
  });
  if (!response.ok) return failed(response);
  return (await response.json()) as T;
}

const put = <T>(path: string, body: unknown) =>
  call<T>(path, { method: "PUT", body: JSON.stringify(body) });
const patch = <T>(path: string, body: unknown) =>
  call<T>(path, { method: "PATCH", body: JSON.stringify(body) });
const post = <T>(path: string, body: unknown) =>
  call<T>(path, { method: "POST", body: JSON.stringify(body) });

/** The answer is the same for any email. Only an operator's email gets the link. */
export const askSignInLink = (email: string) =>
  post<{ ok: true }>("/v1/auth/sign-in/magic-link", { email });
/** Uses a sign-in link's token, from the button on the page the link opens. */
export const redeemSignInLink = (token: string) =>
  post<{ ok: true }>("/v1/auth/magic-link/verify", { token });
/**
 * Uses a join link's token: joins the workspace and signs in. `workspaceId` is null for an account
 * with two-step sign-in, which joins after its check.
 */
export const redeemJoinLink = (token: string) =>
  post<{ workspaceId: string | null }>("/v1/invites/open", { token });
export const signOut = () => post<unknown>("/v1/auth/sign-out", {});
export const updateName = (name: string) => post<unknown>("/v1/auth/update-user", { name });
export const getMe = () => call<Me>("/v1/operator/me");
/** Every Dinghy Cloud customer, for the one operator the server names. Anyone else gets a 404. */
export const getCloudReport = () => call<CloudReport>("/v1/operator/cloud-admin");
/** Who an operator ID belongs to, for the same one operator. */
export const getCloudPerson = (id: string) =>
  call<{ person: CloudPerson | null }>(`/v1/operator/cloud-admin/people/${id}`);
/** In each of the operator's workspaces, the open conversations that wait for a reply. */
export const getWaiting = () =>
  call<{ workspaces: { workspaceId: string; waiting: number }[] }>("/v1/operator/waiting");
type Picture = { pictureUrl: string | null };
export const setPicture = (file: Blob) => upload<Picture>("PUT", "/v1/operator/me/picture", file);
export const removePicture = () => call<Picture>("/v1/operator/me/picture", { method: "DELETE" });
export const setAway = (away: boolean) =>
  put<{ away: boolean }>("/v1/operator/me/status", { away });
/** Starts turning on two-step sign-in: a new secret, which works once a code confirms it. */
export const startTwoFactor = () =>
  post<{ secret: string; uri: string }>("/v1/operator/two-factor/setup", {});
/** Confirms the setup with a code, and returns the recovery codes, which show only now. */
export const enableTwoFactor = (code: string) =>
  post<{ recoveryCodes: string[] }>("/v1/operator/two-factor/enable", { code });
/** A new set of recovery codes, with a code from the app. The old ones stop working. */
export const newRecoveryCodes = (code: string) =>
  post<{ recoveryCodes: string[] }>("/v1/operator/two-factor/recovery-codes", { code });
export const disableTwoFactor = (code: string) =>
  post<{ ok: true }>("/v1/operator/two-factor/disable", { code });
/** The second step of a sign-in, with a code from the app or a recovery code. */
export const checkTwoFactor = (code: string) =>
  post<{ ok: true }>("/v1/operator/two-factor/check", { code });
/** Asks to remove two-step sign-in after the wait, from the code screen. */
export const askRemoval = () =>
  post<{ completesAt: string }>("/v1/operator/two-factor/removal", {});
/** Cancels the account's waiting removal request, from a session that passed the check. */
export const cancelRemoval = () => post<{ ok: true }>("/v1/operator/two-factor/removal/cancel", {});
/** Cancels a waiting removal request with its link's token, from the page the link opens. */
export const cancelRemovalByLink = (token: string) =>
  post<{ ok: true }>("/v1/account/two-factor-removal/cancel", { token });
/** Stops asking to turn two-step sign-in on again. */
export const skipTwoFactorPrompt = () =>
  post<{ ok: true }>("/v1/operator/two-factor/skip-prompt", {});
/**
 * Deletes the account. With email, a link goes to it and `deleted` is false. Without, the typed
 * email confirms, and the account is gone.
 */
export const requestAccountDelete = (email?: string) =>
  post<{ deleted: boolean }>("/v1/operator/account/delete", email === undefined ? {} : { email });
/** Uses a delete link's token, from the button on the page the link opens. */
export const confirmAccountDelete = (token: string) =>
  post<{ ok: true }>("/v1/account/delete", { token });
export interface Meta {
  version: string;
  largerPlans?: boolean;
  billing: boolean;
  /** How cloud signup works here, or null where nobody can sign up. */
  signup: "payment" | "early" | null;
  /** Dinghy Cloud's PostHog project. Null on every other server. */
  analytics: { key: string; host: string } | null;
  /** Whether sign-in links go by email. Without, the server's admin hands them out. */
  email: boolean;
}
export const getMeta = () => call<Meta>("/v1/meta");
/** The link in the email signs in, to a new account or the one the email has. */
export const signUp = (email: string, plan?: Plan, signupSource?: string) =>
  post<{ ok: true }>("/v1/signup", { email, plan, signupSource });
/** Cloud signup's second step. It also sets the operator's name. */
export const createWorkspace = (
  name: string,
  workspaceName: string,
  reminderPlan?: Plan,
  signupSource?: string,
  discovery?: Discovery,
) =>
  post<{ workspaceId: string }>("/v1/operator/workspaces", {
    name,
    workspaceName,
    signupSource,
    discovery,
    reminderPlan,
  });
export const startCheckout = (workspaceId: string, plan?: Plan) =>
  post<{ url: string }>(
    `/v1/operator/workspaces/${workspaceId}/checkout${plan ? `?plan=${plan}` : ""}`,
    {},
  );
export const saveDevice = (device: PushSubscriptionJSON) =>
  put<{ ok: true }>("/v1/operator/push-subscription", device);
export const deleteDevice = (endpoint: string) =>
  call<{ ok: true }>("/v1/operator/push-subscription", {
    method: "DELETE",
    body: JSON.stringify({ endpoint }),
  });
export interface InviteOffer {
  workspaceName: string;
  /** Who made the invite. Empty when they have no name. */
  inviterName: string;
  role: "admin" | "member";
  /** Only this email can use the invite. */
  email: string;
  hasAccount: boolean;
  /** No account, or one left with no name: joining asks for a name. */
  needsName: boolean;
}
export const previewInvite = (token: string) => post<InviteOffer>("/v1/invites/preview", { token });
/**
 * Joins as the invite's email. A new account is made and signed in at once. For an existing one,
 * `workspaceId` is null: a link to join went to its email. Send `name` when the preview says `needsName`.
 */
export const joinWithInvite = (token: string, name?: string) =>
  post<{ workspaceId: string | null }>("/v1/invites/join", { token, name });
export const acceptInvite = (token: string) =>
  post<{ workspaceId: string }>("/v1/operator/invites/accept", { token });
/**
 * Who an OAuth app is, as Dinghy can tell. `cimd`: the host that published its metadata document.
 * `dcr`: the host or scheme it returns to, which is on this computer when `local`.
 */
export interface ClientOrigin {
  kind: "dcr" | "cimd";
  host: string;
  local: boolean;
}

/** What the consent page shows for an OAuth request, or where to send the browser back. */
export type AuthorizeInfo =
  | {
      kind: "consent";
      /** `returnsTo` is the host the code goes to, or null when it stays on this computer. */
      client: ClientOrigin & { name: string; returnsTo: string | null };
      level: ApiKeyLevel;
      /** Where this operator is an owner or admin. */
      workspaces: { id: string; name: string }[];
    }
  | { kind: "redirect"; redirectTo: string; host: string; local: boolean };

/** `request` is the consent page's query string, as the app sent it. */
export const authorizeInfo = (request: string) =>
  call<AuthorizeInfo>(`/v1/operator/oauth/authorize-info${request}`);
export const approveApp = (
  workspaceId: string,
  choice: { request: string; level: ApiKeyLevel; replyMode: ReplyMode },
) => post<{ redirectTo: string }>(`/v1/operator/workspaces/${workspaceId}/oauth/grants`, choice);
export const denyApp = (request: string) =>
  post<{ redirectTo: string }>("/v1/operator/oauth/deny", { request });

export const testPush = () => post<{ sent: number; failed: number }>("/v1/operator/push-test", {});
export const getTelegram = () => call<TelegramStatus>("/v1/operator/telegram");
export const connectTelegram = () => post<TelegramPairing>("/v1/operator/telegram", {});
export const disconnectTelegram = () =>
  call<{ ok: true }>("/v1/operator/telegram", { method: "DELETE" });
export const cancelTelegramPairing = () =>
  call<{ ok: true }>("/v1/operator/telegram/pairing", { method: "DELETE" });
export const testTelegram = () =>
  post<{ sent: number; failed: number }>("/v1/operator/telegram/test", {});

export function workspaceApi(workspaceId: string) {
  const base = `/v1/operator/workspaces/${workspaceId}`;
  const help = `${base}/help-center`;
  const conversation = (id: string) => `${base}/conversations/${id}`;
  return {
    workspaceId,
    rename: (name: string) => patch<{ name: string }>(base, { name }),
    members: () => call<{ members: Member[] }>(`${base}/members`),
    setRole: (id: string, role: Role) => patch<{ ok: true }>(`${base}/members/${id}`, { role }),
    removeMember: (id: string) => call<{ ok: true }>(`${base}/members/${id}`, { method: "DELETE" }),
    resetTwoFactor: (id: string) =>
      post<{ ok: true }>(`${base}/members/${id}/two-factor-reset`, {}),
    invites: () => call<{ invites: PendingInvite[] }>(`${base}/invites`),
    /** `token` is null when the server emailed the invite. */
    createInvite: (email: string, role: "admin" | "member") =>
      post<PendingInvite & { token: string | null }>(`${base}/invites`, { email, role }),
    revokeInvite: (id: string) => call<{ ok: true }>(`${base}/invites/${id}`, { method: "DELETE" }),
    /** On Dinghy Cloud: Dinghy's own widget key and this operator's token for it, or null. */
    supportChat: () =>
      call<{ chat: { key: string; token: string; isInInbox: boolean } | null }>(
        `${base}/support-chat`,
      ),
    settings: () => call<WorkspaceSettings>(`${base}/settings`),
    setOrigins: (allowedOrigins: string[]) =>
      patch<WorkspaceSettings>(`${base}/settings`, { allowedOrigins }),
    rotateSecret: () => post<WorkspaceSettings>(`${base}/settings/rotate-secret`, {}),
    widget: () => call<OperatorAppearance>(`${base}/widget`),
    setWidget: (settings: AppearanceSettings) =>
      put<OperatorAppearance>(`${base}/widget`, settings),
    setLogo: (file: Blob) => upload<OperatorAppearance>("PUT", `${base}/widget/logo`, file),
    removeLogo: () => call<OperatorAppearance>(`${base}/widget/logo`, { method: "DELETE" }),
    setTypingPreview: (enabled: boolean) =>
      put<OperatorAppearance>(`${base}/widget/typing-preview`, { enabled }),
    /** Null when nobody saved them, which means off. */
    businessHours: () => call<BusinessHoursSettings | null>(`${base}/business-hours`),
    setBusinessHours: (hours: BusinessHoursSettings) =>
      put<BusinessHoursSettings>(`${base}/business-hours`, hours),
    exportUrl: `${base}/export`,
    contactsExportUrl: (search: string) => `${base}/contacts/export${search ? `?${search}` : ""}`,
    installCheck: () =>
      call<{
        widgetSeenAt: string | null;
        sites: { origin: string; lastSeenAt: string | null }[];
      }>(`${base}/install/check`),
    getStarted: () => call<GetStarted>(`${base}/get-started`),
    dismissGetStarted: () => post<{ ok: true }>(`${base}/get-started/dismiss`, {}),
    /** Writes as a new test visitor, whose conversation reaches the Inbox like a real one. */
    sendTestMessage: (body: string) =>
      post<{ visitorId: string; conversationId: string }>(`${base}/test-visitors/messages`, {
        body,
      }),
    /** `lastHour`: the most tabs open at once in each of the last 60 minutes, oldest first. */
    liveVisitors: () =>
      call<{ visitors: LiveVisitor[] | null; lastHour: number[] | null }>(`${base}/visitors/live`),
    visitorStats: (days: AnalyticsDays, timeZone: string) =>
      call<VisitorStats>(`${base}/visitors/stats?days=${days}&tz=${encodeURIComponent(timeZone)}`),
    liveCount: () => call<{ count: number | null }>(`${base}/visitors/live/count`),
    contacts: (filters: string, sort: ContactSort, before: string | null) => {
      const search = new URLSearchParams(filters);
      search.set("sort", sort);
      if (before !== null) search.set("before", before);
      return call<{
        contacts: Contact[];
        next: string | null;
        total?: number;
        chattedTotal?: number;
      }>(`${base}/contacts?${search}`);
    },
    contact: (visitorId: string) => call<ContactDetail>(`${base}/contacts/${visitorId}`),
    changeContact: (
      visitorId: string,
      change: { note?: string | null; name?: string | null; email?: string | null },
    ) => patch<ContactDetail>(`${base}/contacts/${visitorId}`, change),
    deleteContact: (visitorId: string) =>
      call<{ ok: true }>(`${base}/contacts/${visitorId}`, { method: "DELETE" }),
    outboundMessages: (visitorId: string) =>
      call<{ outboundMessages: OutboundMessage[] }>(
        `${base}/outbound-messages?visitorId=${visitorId}&limit=20`,
      ),
    /** A message by hand, from the signed-in member, to a visitor who may have no conversation. */
    sendOutbound: (visitorId: string, clientId: string, body: string) =>
      post<{ outboundMessage: OutboundMessage }>(`${base}/outbound-messages`, {
        clientId,
        visitor: { id: visitorId },
        body,
      }),
    cancelOutbound: (id: string) =>
      post<{ outboundMessage: OutboundMessage }>(`${base}/outbound-messages/${id}/cancel`, {}),
    campaigns: () => call<{ campaigns: Campaign[]; sentLastWeek: number }>(`${base}/campaigns`),
    campaign: (id: string) => call<{ campaign: Campaign }>(`${base}/campaigns/${id}`),
    createCampaign: (definition: CampaignDefinition) =>
      post<{ campaign: Campaign }>(`${base}/campaigns`, definition),
    /** A deleted campaign must stay deleted. Null removes an optional part on replacement. */
    saveCampaign: (
      { id, version, status }: Pick<Campaign, "id" | "version" | "status">,
      definition: CampaignDefinition,
    ) =>
      patch<{ campaign: Campaign }>(`${base}/campaigns/${id}`, {
        ...definition,
        audience: definition.audience ?? null,
        variants: definition.variants ?? null,
        expectedVersion: version,
        expectedStatus: status,
      }),
    setCampaignStatus: (id: string, action: "pause" | "resume" | "end") =>
      post<{ campaign: Campaign }>(`${base}/campaigns/${id}/${action}`, {}),
    /** Changes only the name, so a change saved meanwhile stays. */
    renameCampaign: (id: string, name: string) =>
      patch<{ campaign: Campaign }>(`${base}/campaigns/${id}`, { name }),
    /** Deletes a campaign that never sent a message and is not live. */
    deleteCampaign: (id: string) =>
      call<{ ok: true }>(`${base}/campaigns/${id}`, { method: "DELETE" }),
    /** The attributes and events of the contacts seen last, for Contacts and the campaign editor. */
    contactFields: () => call<ContactFields>(`${base}/contact-fields`),
    /** Puts a contact detail first for the whole team, or back in its place. */
    pinDetail: (name: string, pinned: boolean) =>
      put<{ pinnedDetails: string[] }>(`${base}/pinned-details`, { name, pinned }),
    campaignResults: (id: string) => call<CampaignResults>(`${base}/campaigns/${id}/results`),
    /** The saved message to a test visitor named after the member, and the rule that would hold it. */
    testCampaign: (id: string) =>
      post<{ outboundMessage: OutboundMessage; blockedBy: OutboundStatusReason | null }>(
        `${base}/campaigns/${id}/test`,
        {},
      ),
    estimateCampaign: (choice: { audience?: Condition; trigger?: CampaignTrigger }) =>
      post<CampaignEstimate>(`${base}/campaigns/estimate`, choice),
    campaignSettings: () => call<CampaignSettingsView>(`${base}/campaign-settings`),
    setCampaignSettings: (settings: { paused: boolean; gapHours: number }) =>
      put<CampaignSettingsView>(`${base}/campaign-settings`, settings),
    apiKeys: () => call<{ apiKeys: ApiKey[] }>(`${base}/api-keys`),
    createApiKey: (name: string, access: KeyAccess) =>
      post<ApiKey & { token: string }>(`${base}/api-keys`, { name, ...access }),
    /**
     * Changes what a key may do: any of its level, reply mode, draft rewrites and permissions, in
     * one request.
     */
    updateApiKey: (id: string, access: Partial<KeyAccess>) =>
      patch<ApiKey>(`${base}/api-keys/${id}`, access),
    setBotsPaused: (paused: boolean) =>
      put<{ paused: boolean; pausedBy: string | null }>(`${base}/bots-paused`, { paused }),
    revokeApiKey: (id: string) =>
      call<{ ok: true }>(`${base}/api-keys/${id}`, { method: "DELETE" }),
    webhooks: () => call<{ webhooks: ListedWebhook[] }>(`${base}/webhooks`),
    createWebhook: (url: string, events: WebhookEvent[]) =>
      post<Webhook & { secret: string }>(`${base}/webhooks`, { url, events }),
    changeWebhook: (id: string, change: Partial<Pick<Webhook, "url" | "events" | "enabled">>) =>
      patch<Webhook>(`${base}/webhooks/${id}`, change),
    deleteWebhook: (id: string) =>
      call<{ ok: true }>(`${base}/webhooks/${id}`, { method: "DELETE" }),
    rotateWebhookSecret: (id: string) =>
      post<Webhook & { secret: string }>(`${base}/webhooks/${id}/rotate-secret`, {}),
    testWebhook: (id: string) => post<WebhookTest>(`${base}/webhooks/${id}/test`, {}),
    webhookDeliveries: (id: string) =>
      call<{ deliveries: WebhookDelivery[] }>(`${base}/webhooks/${id}/deliveries`),
    replayDelivery: (id: string, deliveryId: string) =>
      post<{ delivery: WebhookDelivery }>(
        `${base}/webhooks/${id}/deliveries/${deliveryId}/replay`,
        {},
      ),
    billing: () => call<BillingState>(`${base}/billing`),
    billingDetails: () => call<BillingDetails>(`${base}/billing/details`),
    reportConversations: (filter: ReportFilter, offset: number) => {
      const params = new URLSearchParams({ offset: String(offset) });
      for (const [key, value] of Object.entries(filter)) params.set(key, String(value));
      return call<{
        rows: {
          id: string;
          visitorId: string;
          name: string | null;
          status: string;
          createdAt: string;
        }[];
        more: boolean;
      }>(`${base}/analytics/conversations?${params}`);
    },
    analytics: (days: AnalyticsDays, timeZone: string) =>
      call<Analytics>(`${base}/analytics?days=${days}&tz=${encodeURIComponent(timeZone)}`),
    billingPortal: (changePlan = false) =>
      post<{ url: string }>(`${base}/billing-portal${changePlan ? "?change=plan" : ""}`, {}),
    /** The typed name must match the workspace's. */
    deleteWorkspace: (name: string) =>
      call<{ ok: true }>(base, { method: "DELETE", body: JSON.stringify({ name }) }),
    blockedVisitors: (offset: number) =>
      call<{
        hasMore: boolean;
        visitors: BlockedVisitor[];
      }>(`${base}/blocked-visitors?offset=${offset}`),
    unblockVisitor: (id: string) =>
      call<{ ok: true }>(`${base}/blocked-visitors/${id}`, { method: "DELETE" }),
    block: (id: string) => post<{ ok: true }>(`${conversation(id)}/block`, {}),
    unblock: (id: string) => call<{ ok: true }>(`${conversation(id)}/block`, { method: "DELETE" }),
    remove: (id: string) => call<{ ok: true }>(conversation(id), { method: "DELETE" }),
    assign: (id: string, operatorId: string | null) =>
      put<{ ok: true }>(`${conversation(id)}/assignee`, { operatorId }),
    /** A hidden tab views nothing, and still counts online. */
    beat: (viewing: string | null, left: string | null, hidden: boolean) =>
      put<{ viewers: Record<string, string[]> }>(`${base}/presence`, { viewing, left, hidden }),
    /** keepalive, so this still goes out while the page closes. A sign-out also ends the online mark. */
    leave: (conversationId: string | null, signingOut: boolean) =>
      call<{ ok: true }>(`${base}/presence/leave`, {
        method: "POST",
        keepalive: true,
        body: JSON.stringify({ conversationId, signingOut }),
      }),
    savedReplies: () => call<{ savedReplies: SavedReply[] }>(`${base}/saved-replies`),
    addSavedReply: (reply: { shortcut: string; body: string }) =>
      post<SavedReply>(`${base}/saved-replies`, reply),
    changeSavedReply: (id: string, change: { shortcut: string; body: string }) =>
      patch<SavedReply>(`${base}/saved-replies/${id}`, change),
    deleteSavedReply: (id: string) =>
      call<{ ok: true }>(`${base}/saved-replies/${id}`, { method: "DELETE" }),
    articles: () => call<{ articles: ListedArticle[] }>(`${base}/articles`),
    article: (id: string) => call<Article>(`${base}/articles/${id}`),
    addArticle: (article: ArticleInput & { locale?: string; translationOf?: string }) =>
      post<Article>(`${base}/articles`, article),
    changeArticle: (id: string, change: ArticleInput) =>
      patch<Article>(`${base}/articles/${id}`, change),
    deleteArticle: (id: string) =>
      call<{ ok: true }>(`${base}/articles/${id}`, { method: "DELETE" }),
    helpCenter: () => call<HelpCenterOverview>(help),
    changeHelpCenter: (change: HelpCenterChange) => patch<HelpCenterOverview>(help, change),
    /** A page of the help center with these changes to its design, as JSON, for a frame. */
    helpPreviewPath: async (page: HelpPreviewPage, locale: string, change: string) =>
      `${help}/preview?${new URLSearchParams({ page, locale, design: await packed(change) })}`,
    /** Why a frame shows no preview. A frame cannot tell. */
    helpPreviewFailure: (path: string): Promise<unknown> =>
      fetch(path)
        .then((response) => (response.ok ? null : failed(response)))
        .catch((error: unknown) => error),
    checkHelpDomain: () =>
      post<{ cname: boolean; txt: boolean; isVerified: boolean; isLive: boolean }>(
        `${help}/domain/check`,
        {},
      ),
    addHelpCategory: (
      category: Pick<HelpCategory, "name" | "description" | "locale"> & {
        parentId?: string;
        translationOf?: string;
      },
    ) => post<HelpCategory>(`${help}/categories`, category),
    changeHelpCategory: (id: string, change: Pick<HelpCategory, "name" | "description">) =>
      patch<HelpCategory>(`${help}/categories/${id}`, change),
    deleteHelpCategory: (id: string) =>
      call<{ ok: true }>(`${help}/categories/${id}`, { method: "DELETE" }),
    orderHelp: (kind: "categories" | "articles", ids: string[]) =>
      put<{ ok: true }>(`${help}/order`, { kind, ids }),
    addHelpImage: (file: Blob) => upload<HelpImage>("POST", `${help}/images`, file),
    articleImages: (id: string) => call<{ images: HelpImage[] }>(`${help}/articles/${id}/images`),
    /** The searches of the last 90 days that found no article. */
    helpSearches: () =>
      call<{ searches: { query: string; locale: string; times: number; lastAt: string }[] }>(
        `${help}/searches`,
      ),
    helpOldPages: () => call<HelpOldPages>(`${help}/old-pages`),
    checkHelpOldPages: () => post<{ ok: true }>(`${help}/old-pages/check`, {}),
    automations: () => call<Automations>(`${base}/automations`),
    setAutomations: (automations: Automations) =>
      put<Automations>(`${base}/automations`, automations),
    emailInbox: () => call<EmailInbox>(`${base}/email-inbox`),
    /** A new address, which ends the old one. */
    createEmailInbox: () => post<EmailInbox>(`${base}/email-inbox`, {}),
    deleteEmailInbox: () => call<EmailInbox>(`${base}/email-inbox`, { method: "DELETE" }),
    senderAddress: () => call<SenderAddress>(`${base}/sender-address`),
    createSenderAddress: (address: string, name: string) =>
      post<SenderAddress>(`${base}/sender-address`, { address, name }),
    /** Looks for the DNS records now. */
    checkSenderAddress: () => post<SenderAddress>(`${base}/sender-address/check`, {}),
    /** Emails the operator from the address. */
    testSenderAddress: () => post<{ ok: true }>(`${base}/sender-address/test`, {}),
    deleteSenderAddress: () => call<SenderAddress>(`${base}/sender-address`, { method: "DELETE" }),
    /** The changes before `before`, the `next` of the page after which they come. */
    audit: (before: string | null) =>
      call<{ entries: AuditEntry[]; next: string | null }>(
        `${base}/audit${before === null ? "" : `?before=${encodeURIComponent(before)}`}`,
      ),
    telemetry: (preview = false) =>
      call<TelemetrySettings | null>(`${base}/telemetry${preview ? "?preview=true" : ""}`),
    setTelemetry: (enabled: boolean) => post<TelemetrySettings>(`${base}/telemetry`, { enabled }),
    /** Asks GitHub, through the server. */
    checkUpdate: () => call<UpdateCheck>(`${base}/update`),
    labelUsage: () => call<{ labels: LabelUsage[] }>(`${base}/labels/usage`),
    labels: () => call<{ labels: Label[] }>(`${base}/labels`),
    addLabel: (label: { name: string; color?: LabelColor }) => post<Label>(`${base}/labels`, label),
    changeLabel: (id: string, change: { name: string; color: LabelColor }) =>
      patch<Label>(`${base}/labels/${id}`, change),
    deleteLabel: (id: string) => call<{ ok: true }>(`${base}/labels/${id}`, { method: "DELETE" }),
    imports: () => call<{ imports: ImportJob[] }>(`${base}/imports`),
    checkImport: (source: ImportSourceId, credential: Record<string, string>) =>
      post<ImportPreview>(`${base}/imports/check`, { source, credential }),
    startImport: (start: {
      source: ImportSourceId;
      credential: Record<string, string>;
      bring: ImportKind[];
      appUserIdsConfirmed: boolean;
    }) => post<ImportJob>(`${base}/imports`, start),
    importJob: (id: string) => call<ImportJob>(`${base}/imports/${id}`),
    cancelImport: (id: string) => post<ImportJob>(`${base}/imports/${id}/cancel`, {}),
    /** The imported contacts that are this contact, by email or confirmed user ID. */
    contactHistory: (visitorId: string) =>
      call<ImportedHistory>(`${base}/contacts/${visitorId}/imported`),
    /** Imported contacts with no visitor yet, newest first. */
    importedContacts: (filters: string, before: string | null) => {
      const search = new URLSearchParams(filters);
      search.delete("imported");
      if (before !== null) search.set("before", before);
      return call<{ contacts: ImportedContact[]; next: string | null; total?: number }>(
        `${base}/imported-contacts?${search}`,
      );
    },
    importedContact: (id: string) => call<ImportedHistory>(`${base}/imported-contacts/${id}`),
    deleteImportedContact: (id: string) =>
      call<{ ok: true }>(`${base}/imported-contacts/${id}`, { method: "DELETE" }),
    /** Up to 200 messages, after the `next` of the page before. */
    importedConversation: (id: string, after: string | null = null) =>
      call<{
        conversation: ImportedConversation;
        messages: ImportedMessage[];
        next: string | null;
      }>(
        `${base}/imported-conversations/${id}${after === null ? "" : `?after=${encodeURIComponent(after)}`}`,
      ),
    /** Puts one label on a conversation with `added`, or takes it off. */
    setLabel: (id: string, labelId: string, added: boolean) =>
      call<{ ok: true }>(`${conversation(id)}/labels/${labelId}`, {
        method: added ? "PUT" : "DELETE",
      }),
    bulk: (
      conversationIds: string[],
      change:
        | BulkAction
        | { action: "handoff"; operatorId: string | null; note: string; clientId: string },
    ) =>
      post<{ results: { conversationId: string; result: BulkResult }[] }>(
        `${base}/conversations/bulk`,
        { ...change, conversationIds },
      ),
    alerts: () => call<AlertSettings>(`${base}/alerts`),
    setAlerts: (change: AlertChange) => patch<AlertSettings>(`${base}/alerts`, change),
    async list(
      status: "open" | "closed",
      assignee: Assignee | null,
      labelId: string | null,
      startedByTeam: boolean,
      position: ListPosition,
      queue: Queue | null = null,
      limit = INBOX_PAGE_SIZE,
      sort: InboxSort = "activity",
    ) {
      const query = listQuery(limit, position);
      if (assignee) query.set("assignee", assignee);
      if (labelId) query.set("label", labelId);
      if (startedByTeam) query.set("startedBy", "team");
      if (queue) query.set("queue", queue === "today" ? "snoozed" : queue);
      if (sort !== "activity") query.set("sort", sort);
      const page = await call<InboxPage<Conversation>>(
        `${base}/conversations?status=${status}&${query}`,
      );
      if (queue === "today") {
        // Snoozes arrive in return order, with indefinite ones last.
        const until = nextMidnight();
        const end = page.conversations.findIndex(
          (row) => !row.snooze?.until || Date.parse(row.snooze.until) >= until,
        );
        if (end >= 0)
          return { ...page, conversations: page.conversations.slice(0, end), hasMore: false };
      }
      return page;
    },
    /** History in display order, or updates since a change cursor. */
    messages: (id: string, page: ForwardPosition | { before: string }) =>
      call<{
        conversation: Conversation;
        messages: Message[];
        hasMore: boolean;
        sync?: { cursor: string; resync: boolean };
        /** A widget stream of the visitor's is open. Null when the server cannot tell. */
        visitorOnline: boolean | null;
        /** The visitor's newest pages, newest first, at most 20. */
        visitorPages: PageView[];
        /** A welcome chat on Dinghy Cloud, which has no visit or pages. Null otherwise. */
        welcome: WelcomeChat | null;
        receipts: ReplyReceipts;
      }>(`${conversation(id)}/messages?${new URLSearchParams(page)}`),
    /** Open and closed conversations by visitor or message text. A newer search aborts this one. */
    search: (query: string, signal: AbortSignal) =>
      call<{ conversations: FoundConversation[]; imported: ImportedConversation[] }>(
        `${base}/conversations/search?q=${encodeURIComponent(query)}`,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) },
      ),
    /**
     * A reply, or with `note` a note that only the team sees, which alerts the members it mentions.
     * A reply may carry its link's card.
     */
    reply: (
      id: string,
      clientId: string,
      body: string,
      replyToMessageId: string | undefined,
      note: boolean,
      mentions: string[],
      preview: LinkPreview | undefined,
    ) =>
      post<Message>(`${conversation(id)}/messages`, {
        clientId,
        body,
        replyToMessageId,
        note,
        mentions,
        linkPreview: preview && sentPreview(preview),
      }),
    /** The card of a link in a reply, or null when its page has none. */
    linkPreview: async (id: string, url: string) =>
      (await post<{ preview: LinkPreview | null }>(`${conversation(id)}/link-preview`, { url }))
        .preview,
    replyUpload: async (id: string, clientId: string, file: File, replyToMessageId?: string) => {
      const quote = replyToMessageId === undefined ? "" : `&replyToMessageId=${replyToMessageId}`;
      const name = `&filename=${encodeURIComponent(file.name)}`;
      const body = await uploadBody(file);
      // As the server would answer it, so the thread shows the same text.
      if (body === null) throw new ApiError(413, "too_large");
      return upload<Message>(
        "POST",
        `${conversation(id)}/uploads?clientId=${clientId}${name}${quote}`,
        body,
      );
    },
    /** A note's mentions change with its text. A reply has none. */
    editMessage: (id: string, messageId: string, body: string, mentions: string[]) =>
      patch<Message>(`${conversation(id)}/messages/${messageId}`, { body, mentions }),
    deleteMessage: (id: string, messageId: string) =>
      call<{ ok: true }>(`${conversation(id)}/messages/${messageId}`, { method: "DELETE" }),
    /** When the visitor read a reply in the chat, and when an email first carried it. */
    messageReceipt: (id: string, messageId: string) =>
      call<components["schemas"]["MessageReceipt"]>(
        `${conversation(id)}/messages/${messageId}/receipt`,
      ),
    /** Sends the email that failed to carry a reply again, through the worker. */
    retryEmail: (id: string, messageId: string) =>
      call<{ ok: true }>(`${conversation(id)}/messages/${messageId}/email-retry`, {
        method: "POST",
      }),
    /** Emails the visitor the whole conversation, through the worker. */
    sendTranscript: (id: string) =>
      call<{ ok: true }>(`${conversation(id)}/transcript`, { method: "POST" }),
    drafts: (id: string) => call<{ drafts: SuggestedReply[] }>(`${conversation(id)}/drafts`),
    /** Sends a draft as this operator's reply, with `body` in place of its text when edited. */
    sendDraft: (id: string, draftId: string, body?: string) =>
      post<Message>(`${conversation(id)}/drafts/${draftId}/send`, { body }),
    discardDraft: (id: string, draftId: string) =>
      post<{ ok: true }>(`${conversation(id)}/drafts/${draftId}/discard`, {}),
    /** Asks the key that wrote a draft for a new one. `clientId` makes a retry safe. */
    askToChange: (id: string, draftId: string, clientId: string, instruction: string) =>
      post<{ changeRequest: ChangeRequest }>(
        `${conversation(id)}/drafts/${draftId}/change-requests`,
        {
          clientId,
          instruction,
        },
      ),
    cancelChangeRequest: (id: string, draftId: string, changeRequestId: string) =>
      post<{ changeRequest: ChangeRequest }>(
        `${conversation(id)}/drafts/${draftId}/change-requests/${changeRequestId}/cancel`,
        {},
      ),
    /** Lets bots that send directly answer this conversation again. */
    giveBack: (id: string) => post<{ ok: true }>(`${conversation(id)}/give-back`, {}),
    /** Moves this operator's read position in the conversation forward to a message's seq. */
    markRead: (id: string, seq: string) => post<{ ok: true }>(`${conversation(id)}/read`, { seq }),
    setStatus: (id: string, status: "open" | "closed") =>
      patch<{ ok: true }>(conversation(id), { status }),
    /** Snoozes an open conversation, or ends its snooze with null. */
    setSnooze: (id: string, snooze: Snooze | null) =>
      patch<{ ok: true }>(conversation(id), { snooze }),

    /**
     * Reads the stream until it ends, and resolves with the reason the server gave. It rejects when
     * the connection breaks or goes silent.
     */
    async stream(
      after: string | null,
      signal: AbortSignal,
      handlers: {
        /**
         * `conversationId` is null for a change to the workspace, such as its team. `fromVisitor`
         * is true for a visitor's new message.
         */
        change(
          cursor: string,
          kind: EventKind,
          conversationId: string | null,
          fromVisitor: boolean,
        ): void;
        ready(cursor: string | null): void;
        resync(cursor: string): void;
        /** A visitor's draft, or a sign to load a visitor's receipts again. It may be lost. */
        notice(notice: OperatorNotice): void;
      },
    ): Promise<string | null> {
      const query = after === null ? "" : `?after=${encodeURIComponent(after)}`;
      const silence = watchSilence();
      const response = await fetch(`${base}/stream${query}`, {
        cache: "no-store",
        signal: AbortSignal.any([signal, silence.signal]),
      });
      // A 429 means the server holds too many streams, and the client must wait as long as it says.
      if (!response.ok) {
        throw new ApiError(
          response.status,
          null,
          response.status === 429 ? retryAfterMs(response.headers.get("retry-after")) : undefined,
        );
      }
      // Every byte counts, as a heartbeat is a comment, which readStream skips.
      const heard = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, out) {
          silence.heard();
          out.enqueue(chunk);
        },
      });
      return readStream<{
        kind: EventKind;
        conversationId?: string | null;
        fromVisitor?: boolean;
      }>(new Response(response.body?.pipeThrough(heard)), "change", {
        data: (value, cursor) =>
          handlers.change(
            cursor,
            value.kind,
            value.conversationId ?? null,
            value.fromVisitor === true,
          ),
        ready: handlers.ready,
        resync: handlers.resync,
        // This server's own stream, which sends only the notices it knows.
        notice: (value) => handlers.notice(value as OperatorNotice),
      });
    },
  };
}

export type WorkspaceApi = ReturnType<typeof workspaceApi>;
