// One schema for core and the cloud, with generated migrations. Tables and columns marked "Cloud
// only" are written only by Dinghy Cloud's code in ee/, and stay empty or at their defaults on a
// self-hosted install.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { HelpDesign } from "../../../../packages/widget/src/help-design.ts";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  type BusinessHours,
  CAMPAIGN_GAP_HOURS_DEFAULT,
  CAMPAIGN_GAP_HOURS_MAX,
  DEFAULT_REPLY_EMAIL_DELAY_MINUTES,
  HEADER_FACES_MAX,
  LABEL_NAME_MAX,
  LOCALES,
  MESSAGE_MAX,
  RADIUS_MAX_PX,
  REPLY_EMAIL_DELAYS_MINUTES,
  type ReplyEmailDelayMinutes,
  SAVED_REPLY_BODY_MAX,
  SAVED_REPLY_SHORTCUT,
  WAIT_ALERT_MINUTES,
  type WaitAlertMinutes,
  WIDGET_DEFAULTS,
} from "../../../../packages/widget/src/shared.ts";
import type { CampaignDefinition } from "../campaign-schemas.ts";
import type { Condition } from "../conditions.ts";
import type { ImportCounts, ImportCursor, ImportOptions, Skipped } from "../imports/types.ts";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const id = () => uuid("id").notNull().default(sql`gen_random_uuid()`);
const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspace.id);
/**
 * A workspace's row that goes with it. The purge names only the tables that can hold many rows, or
 * that queue files or name members.
 */
const ownedByWorkspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspace.id, { onDelete: "cascade" });
/** A check that a text column holds one of these values. */
const enumCheck = (name: string, column: AnyPgColumn, values: readonly string[]) =>
  check(name, sql`${column} in (${sql.raw(values.map((one) => `'${one}'`).join(", "))})`);

/**
 * When each contact field was written, in milliseconds: `name`, `email` and `attributes.<key>`.
 * `removedBefore` is the one time of the removed attributes whose own time was dropped.
 */
export type FieldTimes = Record<string, number>;

export const memberRole = pgEnum("member_role", ["owner", "admin", "member"]);
export const conversationStatus = pgEnum("conversation_status", ["open", "closed"]);
/** Who started a conversation: the visitor, or the team with an outbound message. */
export const CONVERSATION_STARTERS = ["visitor", "team"] as const;
/**
 * The kinds a visitor sees. `closed` and `reopened` are status lines that a close or a reopen
 * writes, with the event's own sequence, so both sides see them in order. They are not chat: no
 * alert, no preview, no unread count.
 */
export const VISITOR_KINDS = ["text", "image", "closed", "reopened", "file"] as const;
/**
 * A message's kind. A `note` is text that only the workspace's team sees. It never reaches the
 * visitor, and it is not chat either. It reaches an alert or an email only when it mentions a
 * member: then that member, and no one else, gets its text.
 */
export const MESSAGE_KINDS = [...VISITOR_KINDS, "note"] as const;
export const messageKind = pgEnum("message_kind", MESSAGE_KINDS);
/** The kinds that people wrote in the chat, which both sides see. */
export const CHAT_KINDS = ["text", "image", "file"] as const;
/** What people wrote: the chat, and the notes only the team sees. */
export const WRITTEN_KINDS = [...CHAT_KINDS, "note"] as const;
// `transcript` is the email of a conversation to its visitor: after a close, what came since the last
// sent transcript, and on request, the whole conversation.
// `mention_push` and `mention_email` tell a member that a note mentions them. They are channels of
// their own, so a note's alerts never take the unique key of a visitor message's. `wait_push` and
// `wait_email` say that nobody answered a visitor for long, for the same reason.
export const alertChannel = pgEnum("alert_channel", [
  "push",
  "email",
  "transcript",
  "mention_push",
  "mention_email",
  "wait_push",
  "wait_email",
]);
export const alertOutcome = pgEnum("alert_outcome", ["sent", "skipped", "failed"]);
// Only these categories reach a receipt. A mail server's response can contain private text.
export const EMAIL_FAILURES = [
  "suppressed",
  "rejected",
  "policy",
  "authentication",
  "timeout",
  "connection",
  "temporary",
  "unknown",
] as const;
export type EmailFailure = (typeof EMAIL_FAILURES)[number];
/** Which conversations' messages alert a member. A mention in a note always alerts them. */
export const ALERT_SCOPES = ["all", "mine", "mentions"] as const;
export type AlertScope = (typeof ALERT_SCOPES)[number];
export const alertScope = pgEnum("alert_scope", ALERT_SCOPES);
export const NATIVE_PUSH_PROVIDERS = ["apns", "fcm"] as const;
export type NativePushProvider = (typeof NATIVE_PUSH_PROVIDERS)[number];
export const widgetPosition = pgEnum("widget_position", ["left", "right"]);
export const widgetTheme = pgEnum("widget_theme", ["light", "dark", "auto"]);
export const widgetLauncher = pgEnum("widget_launcher", [
  "boat",
  "bubble",
  "hidden",
  "label",
  "square",
]);
export const widgetEmailAsk = pgEnum("widget_email_ask", ["off", "after_first", "before_first"]);
export const widgetHeaderFaces = pgEnum("widget_header_faces", [
  "online",
  "repliers",
  "chosen",
  "none",
]);
export const widgetHeaderStatus = pgEnum("widget_header_status", ["presence", "reply_time"]);
export const widgetLanguage = pgEnum("widget_language", ["visitor", ...LOCALES]);
export const visitorLocale = pgEnum("visitor_locale", LOCALES);

export const workspace = pgTable(
  "workspace",
  {
    id: id().primaryKey(),
    name: text("name").notNull(),
    // Public: it goes in the widget snippet, and identifies the workspace to the widget routes.
    publicKey: text("public_key").notNull().unique(),
    // Cloud only. A fixed category, never a referring URL or campaign string.
    signupSource: text("signup_source"),
    // The first owner's answer is independent of the page that linked to signup.
    reportedSource: text("reported_source"),
    sourceDetail: text("source_detail"),
    // The host backend signs identity tokens with this. Only the operator app may show it.
    signingSecret: text("signing_secret").notNull(),
    // Exact origins, such as https://app.example.com. An empty list allows no site.
    allowedOrigins: text("allowed_origins").array().notNull().default(sql`'{}'::text[]`),
    // Message order contract: each write takes the next value under this row's lock.
    eventSeq: bigint("event_seq", { mode: "bigint" }).notNull().default(sql`0`),
    // A restore or an import starts a new generation, and older cursors get a resync.
    feedGeneration: integer("feed_generation").notNull().default(1),
    // Only the cloud sets this false: a cloud signup starts inactive until its payment clears.
    // Every other workspace is active.
    active: boolean("active").notNull().default(true),
    // Cloud only. Set on an early cloud signup, made before the cloud takes payments: the workspace
    // waits for the cloud to open. It is one more inactive state rather than a new status column, so
    // the widget, which serves only active workspaces, stays off with no change, and the lifecycle
    // worker, which acts only on a paid subscription, never sees it. The first payment sets
    // `active` and clears this in one update, and the check below keeps the two from overlapping.
    // So a workspace is active, waiting for payment (neither set) or waiting for the cloud (this).
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
    // Set when the owner deletes it, or when its read-only time ends. Nothing can use it after that,
    // and the worker removes its data, its stored images and then this row.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Set by `chat suspend`. Nobody can send or upload, the widget is off, and operators can read.
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    // Why, for the server's admin. Operators do not see it.
    suspendedReason: text("suspended_reason"),
    // When an allowed site first loaded the widget, for the Get started steps.
    widgetSeenAt: timestamp("widget_seen_at", { withTimezone: true }),
    // Set when an operator pauses every bot of the workspace. A key's reply reads it under the row
    // lock that every reply already takes, so a pause needs no lock of its own.
    botsPausedAt: timestamp("bots_paused_at", { withTimezone: true }),
    // The operator who paused them. Not a foreign key: the workspace row would then depend on its
    // own members, which the purge removes before it.
    botsPausedBy: uuid("bots_paused_by"),
    // Set when a member pauses every campaign. Separate from the bots' pause: a campaign's message
    // waits while it is set, and a key's reply does not.
    campaignsPausedAt: timestamp("campaigns_paused_at", { withTimezone: true }),
    // The name of the member or key who paused them, as it was then: a key can pause them too.
    campaignsPausedBy: text("campaigns_paused_by"),
    replyEmailDelayMinutes: smallint("reply_email_delay_minutes")
      .$type<ReplyEmailDelayMinutes>()
      .notNull()
      .default(DEFAULT_REPLY_EMAIL_DELAY_MINUTES),
    // The fewest hours between two campaign messages to one visitor, checked when one becomes sent.
    // 0 turns the rule off.
    campaignGapHours: smallint("campaign_gap_hours").notNull().default(CAMPAIGN_GAP_HOURS_DEFAULT),
    // The secret part of the address that turns an email into a new chat. Null while that is off.
    // It is kept as it is, and not as a hash, because owners read the address again to forward to it.
    emailInboxToken: text("email_inbox_token"),
    // Set when too many of the workspace's emails to visitors bounced or were reported as spam. Until
    // the server's admin clears it, they go from the server's own address, without outbound messages.
    emailsRestrictedAt: timestamp("emails_restricted_at", { withTimezone: true }),
    // The names of the contact details the team wants first, in the order it pinned them.
    pinnedDetails: text("pinned_details").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (table) => [
    index("workspace_deleted_idx").on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
    check(
      "workspace_reply_email_delay_minutes",
      sql`${table.replyEmailDelayMinutes} in (${sql.raw(REPLY_EMAIL_DELAYS_MINUTES.join(", "))})`,
    ),
    check(
      "workspace_campaign_gap_hours",
      sql`${table.campaignGapHours} between 0 and ${sql.raw(String(CAMPAIGN_GAP_HOURS_MAX))}`,
    ),
    check(
      "workspace_waiting_inactive",
      sql`not (${table.active} and ${table.waitingSince} is not null)`,
    ),
  ],
);

// BetterAuth's user table. It is global and holds no tenant data, so it has no policy.
export const operator = pgTable("operator", {
  id: id().primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  // BetterAuth's own flag. Always true, so BetterAuth never runs its own cleanup of unproven
  // accounts: Dinghy proves a mailbox itself, with `emailProven`.
  emailVerified: boolean("email_verified").notNull().default(true),
  // False for an account nobody has proved owns its email: one imported, or one that joined a server
  // without email. The first link that goes by email sets it, once, and signs out the earlier
  // sessions. Nothing ever sets it back.
  emailProven: boolean("email_proven").notNull().default(true),
  // One checkout reminder per person. Space optional messages across all their workspaces.
  lastTipAt: timestamp("last_tip_at", { withTimezone: true }),
  checkoutRemindedAt: timestamp("checkout_reminded_at", { withTimezone: true }),
  image: text("image"),
  // Part of the picture's address, so a new upload gets a new address past every cache. Null with
  // no picture.
  pictureUpdatedAt: timestamp("picture_updated_at", { withTimezone: true }),
  // Set when the operator deletes their account. The row stays, with its personal data erased, so
  // the messages and member rows that point to it keep working.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  // The operator's own status, in every workspace. While away, the widget does not count them online.
  away: boolean("away").notNull().default(false),
  // True while two-step sign-in is on, as `operator_two_factor.enabled_at` says. Here, so the
  // session check reads it with the session and needs no query of its own.
  twoFactorOn: boolean("two_factor_on").notNull().default(false),
  // True after a removal request or a reset removed two-step sign-in, so the next sign-in asks to
  // turn it on again. Turning it on, or the operator's skip, sets it back.
  asksTwoFactorAgain: boolean("asks_two_factor_again").notNull().default(false),
  // Cloud only. When the cloud's welcome email went out, so an account gets it once, whatever it does after.
  welcomedAt: timestamp("welcomed_at", { withTimezone: true }),
  // A Cloud owner answers the signup question once, even if they later delete that workspace.
  hasCreatedWorkspace: boolean("has_created_workspace").notNull().default(false),
  // Cloud only. The workspace whose Checkout may start this account's one free trial. No foreign
  // key: the claim moves to another workspace, and it outlives the first.
  trialWorkspaceId: uuid("trial_workspace_id"),
  // Cloud only. The workspace the claim left, until its open Checkouts are closed.
  trialMovedFrom: uuid("trial_moved_from"),
  // Cloud only. When that trial started, or when a workspace this account owns first paid. The
  // account can start no trial after this.
  trialClosedAt: timestamp("trial_closed_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// BetterAuth's tables. They are global and hold no tenant data, so they have no policy.
export const session = pgTable(
  "session",
  {
    id: id().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => operator.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    // When this session passed the second step. A new session starts without it, and an operator
    // with two-step sign-in on can use only the check, `me` and sign-out until it is set.
    twoFactorAt: timestamp("two_factor_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("session_user_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: id().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => operator.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("account_user_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: id().primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const workspaceMember = pgTable(
  "workspace_member",
  {
    workspaceId: workspaceId(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operator.id),
    role: memberRole("role").notNull(),
    // A removed member keeps this row, so history keeps its author.
    removedAt: timestamp("removed_at", { withTimezone: true }),
    alertEmail: boolean("alert_email").notNull().default(false),
    alertScope: alertScope("alert_scope").notNull().default("all"),
    // While the member is away, only a mention alerts them.
    alertPauseAway: boolean("alert_pause_away").notNull().default(false),
    // Cloud only. The member followed the stop link in an onboarding email. Billing emails still go.
    onboardingStoppedAt: timestamp("onboarding_stopped_at", { withTimezone: true }),
    productUpdates: boolean("product_updates").notNull().default(false),
    tipTopics: text("tip_topics").array().notNull().default(sql`'{}'::text[]`),
    // The member hid the Get started steps.
    getStartedDismissedAt: timestamp("get_started_dismissed_at", { withTimezone: true }),
    // When a new chat last went to them in turn. The next one goes to the oldest turn.
    lastTurnAt: timestamp("last_turn_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.operatorId] }),
    index("workspace_member_operator_idx").on(table.operatorId),
  ],
);

export const visitor = pgTable(
  "visitor",
  {
    workspaceId: workspaceId(),
    id: id(),
    // The host product's user ID, for a signed-in visitor.
    userId: text("user_id"),
    // The SHA-256 of a signed-out visitor's browser token. The token itself is never stored. A
    // person who only wrote by email has `email:` and the hash of their address, which no token
    // hashes to, so nobody can open their chats by typing their address in the widget.
    tokenHash: text("token_hash"),
    email: text("email"),
    // The name the host backend signed, on one line.
    name: text("name"),
    // Custom attributes signed by the host backend, for operators to read.
    attributes: jsonb("attributes"),
    // Unsigned values the host page sent with setContext(), for operators to read. Not verified.
    pageContext: jsonb("page_context"),
    // When each of `name`, `email` and `attributes.<key>` was last written, in milliseconds, by a
    // host token or by the contact upsert, so an older write never overwrites a newer one.
    fieldTimes: jsonb("field_times").$type<FieldTimes>().notNull().default({}),
    // The position this visitor has read up to, so the unread count survives a page load.
    lastReadSeq: bigint("last_read_seq", { mode: "bigint" }).notNull().default(sql`0`),
    // The position up to which the team's replies went out by email, for a person who has only
    // email. They never open the chat, so nothing marks a reply read. 0 for everyone else.
    emailedSeq: bigint("emailed_seq", { mode: "bigint" }).notNull().default(sql`0`),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    // A keyed hash of a signed-out visitor's latest address, so a block can reach a cleared browser.
    lastIpHash: text("last_ip_hash"),
    // When a signed-out visitor's browser token was last used, to a day. One unused for a year stops
    // working. A visitor from before this column counts from the upgrade.
    tokenUsedAt: timestamp("token_used_at", { withTimezone: true }).notNull().defaultNow(),
    // A short line such as "Chrome on macOS", made from the widget's User-Agent, which is not kept.
    device: text("device"),
    // The page the widget last reported, as origin and path, and when.
    lastPage: text("last_page"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    // Private to operators: what the team wrote about this person.
    note: text("note"),
    // ISO 3166-1 alpha-2, from the address of the widget's last beat, which is not kept.
    country: text("country"),
    // IANA, such as Europe/Paris, from the browser's last beat.
    timeZone: text("time_zone"),
    // The widget's language, from its last context report, for the emails and the chat page.
    locale: visitorLocale("locale"),
    // Made by a bot's simulated visitor message, to test it. Lists and analytics leave it out.
    isTest: boolean("is_test").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    // A workspace's test visitors, which are few, to clear them.
    index("visitor_test_idx").on(table.workspaceId).where(sql`${table.isTest}`),
    // Contacts, newest seen first, paged by (seen, id). A visitor never seen counts from its start.
    index("visitor_seen_idx").on(
      table.workspaceId,
      sql`coalesce(${table.lastSeenAt}, ${table.createdAt})`,
      table.id,
    ),
    // Contacts, newest first.
    index("visitor_created_idx").on(table.workspaceId, table.createdAt, table.id),
    // A contact's other visitors with the same email, which the contact page joins.
    index("visitor_email_idx")
      .on(table.workspaceId, sql`lower(${table.email})`)
      .where(sql`${table.email} is not null`),
    check("visitor_note_length", sql`char_length(${table.note}) <= 5000`),
    check("visitor_country", sql`${table.country} ~ '^[A-Z]{2}$'`),
    check("visitor_time_zone_length", sql`char_length(${table.timeZone}) <= 64`),
    index("visitor_blocked_idx").on(table.workspaceId).where(sql`${table.blockedAt} is not null`),
    // Search finds a substring of a visitor's name, email or user ID, which only a trigram index can
    // serve. The workspace leads it, as on messages.
    index("visitor_search_trgm_idx").using(
      "gin",
      table.workspaceId,
      table.name.op("gin_trgm_ops"),
      table.email.op("gin_trgm_ops"),
      table.userId.op("gin_trgm_ops"),
    ),
    // The Contacts search includes company alongside name, email and user ID.
    index("visitor_company_trgm_idx").using(
      "gin",
      table.workspaceId,
      sql`(${table.attributes}->>'company') gin_trgm_ops`,
    ),
    unique("visitor_user_id_key").on(table.workspaceId, table.userId),
    unique("visitor_token_hash_key").on(table.tokenHash),
    // A visitor is signed in or signed out, so one identity can never merge into the other.
    check("visitor_one_identity", sql`num_nonnulls(${table.userId}, ${table.tokenHash}) = 1`),
  ],
);

export const conversation = pgTable(
  "conversation",
  {
    workspaceId: workspaceId(),
    id: id(),
    visitorId: uuid("visitor_id").notNull(),
    status: conversationStatus("status").notNull().default("open"),
    assigneeOperatorId: uuid("assignee_operator_id"),
    // The page where the visitor started it, as origin and path. Never a query string or hash.
    startedPage: text("started_page"),
    // Cloud only. One side of a welcome chat between a new workspace and Dinghy's own, which
    // analytics leave out. The link below joins the two sides.
    welcome: boolean("welcome").notNull().default(false),
    // Set by a bot's handoff or an operator's reply, and cleared when a bot resumes. Bots stay quiet
    // while it is set, so a human and a bot never answer over each other.
    humanSince: timestamp("human_since", { withTimezone: true }),
    // The key that handed the conversation off, for the line in its header.
    handoffByApiKeyId: uuid("handoff_by_api_key_id"),
    // `team` when an outbound message started it, so the inbox and analytics can tell it apart.
    startedBy: text("started_by")
      .$type<(typeof CONVERSATION_STARTERS)[number]>()
      .notNull()
      .default("visitor"),
    // An operator snoozed it: it stays open but waits for nobody until `snoozed_until`, or with
    // none until the visitor writes. A visitor message, a close and a reopen clear both.
    snoozedAt: timestamp("snoozed_at", { withTimezone: true }),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    // The last message a sent transcript carried. A close's transcript starts after it. It is kept
    // here because finished deliveries are deleted after 30 days.
    transcriptSentSeq: bigint("transcript_sent_seq", { mode: "bigint" }),
    // A history merge can lower the visitor-wide cursor without undoing reads in this conversation.
    visitorReadSeq: bigint("visitor_read_seq", { mode: "bigint" }).notNull().default(sql`0`),
    // When the visitor's first chat message since the team's latest one, or since the visitor last
    // reopened it, was sent. Null when the team wrote last. The message_waiting triggers keep it
    // right, so no writer can forget it. A close, a reopen by the team or a snooze leaves it, so a
    // query for who waits checks the status and the snooze too.
    waitingSince: timestamp("waiting_since", { withTimezone: true, precision: 3 }),
    createdAt: createdAt(),
    // Milliseconds, the precision of a JSON date, so a paging cursor can name a row exactly.
    updatedAt: timestamp("updated_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "conversation_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }),
    foreignKey({
      name: "conversation_assignee_fk",
      columns: [table.workspaceId, table.assigneeOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    foreignKey({
      name: "conversation_handoff_api_key_fk",
      columns: [table.workspaceId, table.handoffByApiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }),
    // A key's delete checks this foreign key, and the conversation table is the largest but one.
    index("conversation_handoff_api_key_idx").on(table.workspaceId, table.handoffByApiKeyId),
    index("conversation_visitor_idx").on(table.workspaceId, table.visitorId),
    // The inbox lists, newest activity first, paged by (updated_at, id): everyone's, then one
    // assignee's or no one's. One index per status, because Postgres does not count an enum's
    // equality as leakproof, so under row-level security `status` cannot be an index condition.
    index("conversation_open_idx")
      .on(table.workspaceId, table.updatedAt, table.id)
      .where(sql`${table.status} = 'open'`),
    index("conversation_closed_idx")
      .on(table.workspaceId, table.updatedAt, table.id)
      .where(sql`${table.status} = 'closed'`),
    index("conversation_open_assignee_idx")
      .on(table.workspaceId, table.assigneeOperatorId, table.updatedAt, table.id)
      .where(sql`${table.status} = 'open'`),
    index("conversation_closed_assignee_idx")
      .on(table.workspaceId, table.assigneeOperatorId, table.updatedAt, table.id)
      .where(sql`${table.status} = 'closed'`),
    // Analytics read the conversations started in a period.
    index("conversation_created_idx").on(table.workspaceId, table.createdAt),
    // The list asks when the workspace's next timed snooze ends.
    index("conversation_snooze_end_idx")
      .on(table.workspaceId, table.snoozedUntil)
      .where(sql`${table.snoozedUntil} is not null`),
    // Who waits for a reply, longest first. The last three columns let a count read the index only.
    index("conversation_waiting_idx")
      .on(
        table.workspaceId,
        table.waitingSince,
        table.id,
        table.assigneeOperatorId,
        table.snoozedAt,
        table.snoozedUntil,
      )
      .where(sql`${table.status} = 'open' and ${table.waitingSince} is not null`),
    // Only an open conversation is snoozed, and a snooze's end needs a snooze.
    check(
      "conversation_snooze",
      sql`${table.snoozedAt} is null and ${table.snoozedUntil} is null or ${table.snoozedAt} is not null and ${table.status} = 'open'`,
    ),
    enumCheck("conversation_started_by", table.startedBy, CONVERSATION_STARTERS),
  ],
);

export const message = pgTable(
  "message",
  {
    workspaceId: workspaceId(),
    id: id(),
    conversationId: uuid("conversation_id").notNull(),
    // The event's sequence. History sorts by this, because a timestamp does not show commit order.
    seq: bigint("seq", { mode: "bigint" }).notNull(),
    kind: messageKind("kind").notNull(),
    authorOperatorId: uuid("author_operator_id"),
    authorVisitorId: uuid("author_visitor_id"),
    // A reply sent with a workspace API key. The key's name is its author name.
    authorApiKeyId: uuid("author_api_key_id"),
    // Generated by the sender, so a retry cannot create a duplicate.
    clientId: text("client_id").notNull(),
    body: text("body"),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    // The earlier message of the same conversation that this one quotes. Its foreign key, which
    // sets only this column to null, is in a custom migration, because Drizzle cannot name the column.
    replyToMessageId: uuid("reply_to_message_id"),
    // When its author last changed its text.
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // A deleted message keeps its row, so positions, receipts and quotes still work, with no body.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // When the visitor's read position first passed this reply. Null before it, and for older rows.
    readAt: timestamp("read_at", { withTimezone: true }),
    // The position of its last edit or delete, so the visitor's stream sends it again.
    changedSeq: bigint("changed_seq", { mode: "bigint" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "message_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }),
    foreignKey({
      name: "message_author_operator_fk",
      columns: [table.workspaceId, table.authorOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    foreignKey({
      name: "message_author_visitor_fk",
      columns: [table.workspaceId, table.authorVisitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }),
    foreignKey({
      name: "message_author_api_key_fk",
      columns: [table.workspaceId, table.authorApiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }),
    check(
      "message_one_author",
      sql`num_nonnulls(${table.authorOperatorId}, ${table.authorVisitorId}, ${table.authorApiKeyId}) = 1`,
    ),
    unique("message_operator_client_key").on(
      table.workspaceId,
      table.authorOperatorId,
      table.clientId,
    ),
    unique("message_visitor_client_key").on(
      table.workspaceId,
      table.authorVisitorId,
      table.clientId,
    ),
    unique("message_api_key_client_key").on(
      table.workspaceId,
      table.authorApiKeyId,
      table.clientId,
    ),
    unique("message_seq_key").on(table.workspaceId, table.seq),
    index("message_conversation_idx").on(table.workspaceId, table.conversationId, table.seq),
    index("message_conversation_change_idx").on(
      table.workspaceId,
      table.conversationId,
      sql`coalesce(${table.changedSeq}, ${table.seq})`,
    ),
    // Deleting a quoted row clears its replies' quote, which this finds.
    index("message_reply_to_idx").on(table.workspaceId, table.replyToMessageId),
    // The widget's stream reads the messages an edit or a delete sent again after its cursor.
    index("message_changed_idx")
      .on(table.workspaceId, table.changedSeq)
      .where(sql`${table.changedSeq} is not null`),
    // A conversation's handler is the key that wrote last: one backward probe per conversation.
    index("message_api_key_conversation_idx")
      .on(table.workspaceId, table.conversationId, table.seq)
      .where(sql`${table.authorApiKeyId} is not null`),
    // Analytics count each conversation's newest rating, which the line of its close holds.
    index("message_rating_idx")
      .on(table.workspaceId, table.conversationId, table.seq)
      .where(sql`${table.metadata} ? 'rating'`),
    // The widget's header shows the members who replied last: one short read per member.
    index("message_operator_seq_idx")
      .on(table.workspaceId, table.authorOperatorId, table.seq)
      .where(sql`${table.authorOperatorId} is not null`),
    // Search finds a substring of a message, which only a trigram index can serve. The workspace
    // leads it, so a search reads only its own workspace's entries.
    index("message_workspace_body_trgm_idx").using(
      "gin",
      table.workspaceId,
      table.body.op("gin_trgm_ops"),
    ),
  ],
);

export const attachment = pgTable(
  "attachment",
  {
    workspaceId: workspaceId(),
    id: id(),
    messageId: uuid("message_id").notNull(),
    storageKey: text("storage_key").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    contentType: text("content_type").notNull(),
    // An image's size in pixels. A file has none.
    width: integer("width"),
    height: integer("height"),
    // A file's cleaned name. An image has none.
    filename: text("filename"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "attachment_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [message.workspaceId, message.id],
    }),
    index("attachment_message_idx").on(table.workspaceId, table.messageId),
    // The cloud's storage limit sums a workspace's bytes under the workspace lock: an index-only scan.
    index("attachment_bytes_idx").on(table.workspaceId, table.byteSize),
    // The cloud deletes images and files after 12 months, oldest first.
    index("attachment_created_idx").on(table.createdAt),
    check(
      "attachment_image_or_file",
      sql`${table.filename} is null and ${table.width} is not null and ${table.height} is not null or ${table.filename} is not null and ${table.width} is null and ${table.height} is null`,
    ),
  ],
);

/** What happened to an outbound message, as the change log and the webhooks name it. */
const OUTBOUND_EVENT_KINDS = [
  "outbound_message.sent",
  "outbound_message.delivered",
  "outbound_message.read",
  "outbound_message.clicked",
  "outbound_message.replied",
  "outbound_message.dismissed",
  "outbound_message.cancelled",
  "outbound_message.expired",
] as const;
export type OutboundEventKind = (typeof OUTBOUND_EVENT_KINDS)[number];

/** A campaign was created, changed, paused, resumed or ended. The payload is a CampaignPayload. */
const CAMPAIGN_EVENT_KINDS = ["campaign.updated"] as const;

// The ordered feed. Payloads hold IDs, never message text, so a delete removes the content.
/**
 * Every kind of event on a workspace's feed. The operator app branches on them, so a new kind goes
 * here first. The column stays text, so a new kind needs no migration.
 */
const EVENT_KINDS = [
  "message.created",
  // An operator edited a reply, or someone deleted a message. The payload is as message.created's.
  "message.updated",
  "message.deleted",
  "conversation.closed",
  "conversation.reopened",
  "conversation.assigned",
  // Snoozed or unsnoozed. The visitor never hears of it.
  "conversation.snoozed",
  "conversation.deleted",
  "conversation.moderated",
  // An operator asked to email the visitor the conversation. The worker sends it.
  "transcript.requested",
  // An operator asked to send a failed reply email again. The payload is a StatusPayload, and its
  // message is the reply.
  "reply_email.requested",
  // A key's draft reply was made, became stale, or was sent, discarded or replaced.
  "draft.changed",
  // An operator asked the key that wrote a draft to rewrite it. The payload is a
  // ChangeRequestedPayload.
  "draft.change_requested",
  // A conversation's handler changed: a person took it, a bot handed it off, or a person gave
  // it back to the bots.
  "conversation.handled",
  // A label was added to a conversation or removed from it. The payload is a LabeledPayload.
  "conversation.labeled",
  "team.changed",
  "billing.changed",
  "workspace.changed",
  // The payload is an OutboundPayload.
  ...OUTBOUND_EVENT_KINDS,
  ...CAMPAIGN_EVENT_KINDS,
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * The payload of a `draft.change_requested` event. `apiKeyId` is the key that wrote the draft, whose
 * event stream alone gets it.
 */
export interface ChangeRequestedPayload {
  conversationId: string;
  changeRequestId: string;
  apiKeyId: string;
}

/**
 * The payload of a `message.created`, `message.updated` or `message.deleted` event, which the alert
 * and webhook fan-outs read back.
 */
export interface MessagePayload {
  messageId: string;
  conversationId: string;
  fromVisitor: boolean;
  /** This message started its conversation, so a webhook also gets `conversation.created`. */
  conversationCreated?: boolean;
  /** The members a note's alert goes to: all it mentions when written, the new ones on an edit. */
  mentions?: string[];
}

/** The payload of an outbound message's event. */
export interface OutboundPayload {
  outboundMessageId: string;
  visitorId: string;
}

/** The payload of a campaign's event. */
export interface CampaignPayload {
  campaignId: string;
}

/** The payload of a `conversation.labeled` event. */
export interface LabeledPayload {
  conversationId: string;
  labelId: string;
  added: boolean;
}

export const event = pgTable(
  "event",
  {
    workspaceId: workspaceId(),
    seq: bigint("seq", { mode: "bigint" }).notNull(),
    kind: text("kind").$type<EventKind>().notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    // True until the worker has created this event's delivery rows.
    needsAlert: boolean("needs_alert").notNull().default(false),
    // True until the worker has created this event's webhook deliveries. Set only when the
    // workspace had an enabled webhook at the time.
    needsWebhook: boolean("needs_webhook").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.seq] }),
    index("event_needs_alert_idx").on(table.createdAt).where(sql`${table.needsAlert}`),
    index("event_needs_webhook_idx").on(table.createdAt).where(sql`${table.needsWebhook}`),
    index("event_created_idx").on(table.createdAt),
  ],
);

/** A temporary block on a signed-out visitor's address, which clearing a browser does not avoid. */
export const ipBlock = pgTable(
  "ip_block",
  {
    workspaceId: workspaceId(),
    ipHash: text("ip_hash").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // One row per visitor, so unblocking one person at an address does not free another.
    primaryKey({ columns: [table.workspaceId, table.ipHash, table.visitorId] }),
    foreignKey({
      name: "ip_block_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    index("ip_block_visitor_idx").on(table.workspaceId, table.visitorId),
    index("ip_block_expires_idx").on(table.expiresAt),
  ],
);

/** A stored file whose row is gone. The worker retries until the object store has deleted it. */
export const storageDeletion = pgTable(
  "storage_deletion",
  {
    workspaceId: workspaceId(),
    id: id(),
    storageKey: text("storage_key").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    index("storage_deletion_due_idx").on(table.nextAttemptAt),
  ],
);

/** A setting of this whole server. It is global, and holds nothing secret. */
export const instanceSetting = pgTable("instance_setting", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * When a worker last finished a pass, over every worker instance. One row. `/readyz` and `/metrics`
 * show it, so a stalled worker shows while the web role stays green.
 */
export const workerHeartbeat = pgTable(
  "worker_heartbeat",
  {
    id: boolean("id").primaryKey().default(true),
    passedAt: timestamp("passed_at", { withTimezone: true }).notNull(),
  },
  (table) => [check("worker_heartbeat_one_row", sql`${table.id}`)],
);

/**
 * The link in a reply email that opens the conversation on this server. Only the token's hash is
 * stored. It works many times until it expires, and goes with its conversation.
 */
export const chatLink = pgTable(
  "chat_link",
  {
    workspaceId: workspaceId(),
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    visitorId: uuid("visitor_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "chat_link_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "chat_link_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    index("chat_link_conversation_idx").on(table.workspaceId, table.conversationId),
    index("chat_link_visitor_idx").on(table.workspaceId, table.visitorId),
    index("chat_link_expires_idx").on(table.expiresAt),
  ],
);

/**
 * The Reply-To address of an email to a visitor: a reply to it goes into this conversation. Only
 * the token's hash is stored. It works until 90 days after its last use, and goes with its
 * conversation.
 */
export const replyAddress = pgTable(
  "reply_address",
  {
    workspaceId: workspaceId(),
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    visitorId: uuid("visitor_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "reply_address_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "reply_address_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    index("reply_address_conversation_idx").on(table.workspaceId, table.conversationId),
    index("reply_address_visitor_idx").on(table.workspaceId, table.visitorId),
    index("reply_address_last_used_idx").on(table.lastUsedAt),
  ],
);

/**
 * A page a visitor who chatted went through, as the widget reported it. Only visitors who already
 * have a conversation get rows, at most 100 each, and the worker deletes rows after 90 days.
 */
export const pageView = pgTable(
  "page_view",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    visitorId: uuid("visitor_id").notNull(),
    // The page's origin and path. Never a query string or hash.
    path: text("path").notNull(),
    title: text("title"),
    viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "page_view_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    index("page_view_visitor_idx").on(table.workspaceId, table.visitorId, table.viewedAt.desc()),
    index("page_view_viewed_idx").on(table.viewedAt),
  ],
);

/**
 * One hour of the site's traffic, copied by the worker from the Valkey hour that the beats count in,
 * with no cookie and no stored ID. Kept 182 days for the Visitors page.
 */
export const siteHour = pgTable(
  "site_hour",
  {
    workspaceId: ownedByWorkspace(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    visits: integer("visits").notNull(),
    pageViews: integer("page_views").notNull(),
    // The most tabs open at once in one minute of the hour, and that minute.
    peak: integer("peak").notNull(),
    peakAt: timestamp("peak_at", { withTimezone: true }),
    // Page to views, referrer origin ("" for none) to visits, and page to its latest title.
    pages: jsonb("pages").$type<Record<string, number>>().notNull(),
    referrers: jsonb("referrers").$type<Record<string, number>>().notNull(),
    titles: jsonb("titles").$type<Record<string, string>>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.hour] }),
    index("site_hour_hour_idx").on(table.hour),
  ],
);

/** An invite to one email address. Only the token's hash is stored, and it works once. */
export const invite = pgTable(
  "invite",
  {
    workspaceId: workspaceId(),
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    role: memberRole("role").notNull(),
    // Lowercase. Only an operator with this email can use the invite.
    email: text("email").notNull(),
    // The server emailed the token, so nobody else saw it, and opening it proves the mailbox.
    mailed: boolean("mailed").notNull(),
    createdBy: uuid("created_by").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedBy: uuid("used_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "invite_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    check("invite_not_owner", sql`${table.role} <> 'owner'`),
  ],
);

/**
 * An address that used the stop link in a reply email. It is per address and not per visitor,
 * because a new visitor can type the same stranger's address. It holds a hash, so a stopped address
 * does not stay here in readable form.
 */
export const emailStop = pgTable(
  "email_stop",
  {
    workspaceId: workspaceId(),
    addressHash: text("address_hash").notNull(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.addressHash] })],
);

/** One browser on one device. It is global, like a session, because it belongs to the operator. */
export const pushSubscription = pgTable(
  "push_subscription",
  {
    id: id().primaryKey(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operator.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("push_subscription_operator_idx").on(table.operatorId)],
);

/** One installed native operator app. It is global, like a session, and belongs to the operator. */
export const nativePushDevice = pgTable(
  "native_push_device",
  {
    id: id().primaryKey(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operator.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => session.id, { onDelete: "cascade" }),
    provider: text("provider").$type<NativePushProvider>().notNull(),
    token: text("token").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    enumCheck("native_push_device_provider", table.provider, NATIVE_PUSH_PROVIDERS),
    unique("native_push_device_provider_token_key").on(table.provider, table.token),
    index("native_push_device_operator_idx").on(table.operatorId),
    index("native_push_device_session_idx").on(table.sessionId),
  ],
);

/** One row per operator, removed with the account. */
const operatorKey = () =>
  uuid("operator_id")
    .primaryKey()
    .references(() => operator.id, { onDelete: "cascade" });

/** An operator's unused link to connect Telegram. It is global, like a push subscription. */
export const telegramPairing = pgTable("telegram_pairing", {
  operatorId: operatorKey(),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

/** The operator's Telegram chat for alerts. It is global, like a push subscription. */
export const telegramChat = pgTable("telegram_chat", {
  operatorId: operatorKey(),
  chatId: text("chat_id").notNull(),
  chatName: text("chat_name").notNull(),
  createdAt: createdAt(),
});

/** One recipient and channel for one event. Delivery is at-least-once: a crash can repeat a send. */
export const alertDelivery = pgTable(
  "alert_delivery",
  {
    workspaceId: workspaceId(),
    id: id(),
    // No foreign key, because event pruning must not depend on this table.
    eventSeq: bigint("event_seq", { mode: "bigint" }).notNull(),
    conversationId: uuid("conversation_id").notNull(),
    messageId: uuid("message_id").notNull(),
    operatorId: uuid("operator_id"),
    visitorId: uuid("visitor_id"),
    channel: alertChannel("channel").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    firstClaimedAt: timestamp("first_claimed_at", { withTimezone: true }),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: alertOutcome("outcome"),
    emailFailure: text("email_failure").$type<EmailFailure>(),
    // The positions of the first and last message a reply email or a transcript carried, set when
    // it is planned. A reply email carries every unread reply in that range, and a transcript every
    // message of its conversation in it, so "Sent by email" and the edit lock read them exactly.
    coveredFromSeq: bigint("covered_from_seq", { mode: "bigint" }),
    coveredToSeq: bigint("covered_to_seq", { mode: "bigint" }),
    // The hash of the address an email to a visitor went to, for the daily limits.
    recipientHash: text("recipient_hash"),
    // The email went from the workspace's own address, for which Shipmail reports bounces and spam.
    fromOwnAddress: boolean("from_own_address").notNull().default(false),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    complainedAt: timestamp("complained_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "alert_delivery_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "alert_delivery_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [message.workspaceId, message.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "alert_delivery_operator_fk",
      columns: [table.workspaceId, table.operatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    foreignKey({
      name: "alert_delivery_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    check(
      "alert_delivery_one_recipient",
      sql`num_nonnulls(${table.operatorId}, ${table.visitorId}) = 1`,
    ),
    unique("alert_delivery_recipient_key")
      .on(table.workspaceId, table.eventSeq, table.channel, table.operatorId, table.visitorId)
      .nullsNotDistinct(),
    // Pushes and emails are claimed apart. With the channel in the index, a claim passes the other
    // kind's waiting rows without reading them from the table.
    index("alert_delivery_due_channel_idx")
      .on(table.nextAttemptAt, table.channel)
      .where(sql`${table.finishedAt} is null`),
    index("alert_delivery_finished_idx").on(table.finishedAt),
    index("alert_delivery_conversation_idx").on(
      table.workspaceId,
      table.conversationId,
      table.createdAt,
    ),
    index("alert_delivery_visitor_idx").on(table.workspaceId, table.visitorId, table.createdAt),
    // A message delete cascades here, once per message, under the workspace lock.
    index("alert_delivery_message_idx").on(table.workspaceId, table.messageId),
    index("alert_delivery_recipient_idx")
      .on(table.workspaceId, table.recipientHash, table.finishedAt)
      .where(sql`${table.recipientHash} is not null`),
    index("alert_delivery_visitor_email_idx")
      .on(table.workspaceId, table.finishedAt)
      .where(sql`${table.recipientHash} is not null`),
  ],
);

/**
 * What an API key reaches: `conversations`, the conversation routes and tools, or `setup`, those
 * and the webhooks, so an agent can connect a workspace by itself. No key reaches keys, members,
 * billing, export or the workspace's deletion.
 */
export const API_KEY_LEVELS = ["conversations", "setup"] as const;
export type ApiKeyLevel = (typeof API_KEY_LEVELS)[number];

/**
 * How a key came to be: `static`, made in Settings with a token shown once, or `oauth`, a grant an
 * operator approved for an OAuth client such as an AI agent. A grant's tokens are in
 * `api_key_credential`, so everything else that works for a key works for a grant.
 */
export const API_KEY_SOURCES = ["static", "oauth"] as const;
export type ApiKeySource = (typeof API_KEY_SOURCES)[number];

/**
 * What a key may do beyond its level: `send_as_member` sends outbound messages as a member, and
 * `send_email` sends outbound messages with `sendEmail: true`, which a reply email carries.
 */
export const API_KEY_PERMISSIONS = ["send_as_member", "send_email"] as const;
export type ApiKeyPermission = (typeof API_KEY_PERMISSIONS)[number];

/** What a key's reply does: `send` goes to the visitor, and `draft` waits for an operator. */
export const REPLY_MODES = ["send", "draft"] as const;
export type ReplyMode = (typeof REPLY_MODES)[number];

/**
 * A workspace API key, for scripts and AI agents. Only the token's hash is stored, and the token is
 * shown once. A revoked key keeps its row, so the replies it sent keep their author name.
 */
export const apiKey = pgTable(
  "api_key",
  {
    workspaceId: workspaceId(),
    id: id(),
    // The author name visitors and operators see on the key's replies. A grant starts with its
    // client's name.
    name: text("name").notNull(),
    level: text("level").$type<ApiKeyLevel>().notNull().default("conversations"),
    source: text("source").$type<ApiKeySource>().notNull().default("static"),
    // A static key's token. A grant has none: its tokens are credentials, which expire.
    tokenHash: text("token_hash").unique(),
    // A new key drafts, so a new bot cannot write to visitors before someone has read its replies.
    // The migration set `send` on the keys made before this, so no bot changed behavior.
    replyMode: text("reply_mode").$type<ReplyMode>().notNull().default("draft"),
    // Its bot answers an operator's "Ask to change" with a new draft, so the operator app offers it.
    rewritesDrafts: boolean("rewrites_drafts").notNull().default(false),
    permissions: text("permissions")
      .array()
      .$type<ApiKeyPermission[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    // A grant's OAuth client: a client ID that Dinghy signed at registration, or a metadata URL.
    clientId: text("client_id"),
    createdBy: uuid("created_by").notNull(),
    // To a minute, so a busy key does not write on every request.
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "api_key_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    check("api_key_name_length", sql`char_length(${table.name}) between 1 and 60`),
    enumCheck("api_key_level", table.level, API_KEY_LEVELS),
    enumCheck("api_key_source", table.source, API_KEY_SOURCES),
    enumCheck("api_key_reply_mode", table.replyMode, REPLY_MODES),
    check(
      "api_key_permissions",
      sql`${table.permissions} <@ array[${sql.raw(API_KEY_PERMISSIONS.map((one) => `'${one}'`).join(", "))}]::text[]`,
    ),
    check("api_key_token", sql`(${table.source} = 'static') = (${table.tokenHash} is not null)`),
    check("api_key_client", sql`(${table.source} = 'oauth') = (${table.clientId} is not null)`),
  ],
);

const CREDENTIAL_KINDS = ["code", "access", "refresh"] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

/**
 * One token of an OAuth grant: an authorization code, an access token or a refresh token. Only the
 * token's SHA-256 is stored. A grant's revoke or delete removes them all, and the worker prunes the
 * expired ones.
 */
export const apiKeyCredential = pgTable(
  "api_key_credential",
  {
    workspaceId: workspaceId(),
    id: id(),
    apiKeyId: uuid("api_key_id").notNull(),
    kind: text("kind").$type<CredentialKind>().notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // A code or a refresh token works once. A second use is a replay.
    usedAt: timestamp("used_at", { withTimezone: true }),
    // Every refresh token of one grant's chain, so a replayed one revokes the whole chain.
    familyId: uuid("family_id"),
    // A code's PKCE challenge (S256), address and resource, which its exchange must match.
    codeChallenge: text("code_challenge"),
    redirectUri: text("redirect_uri"),
    resource: text("resource"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "api_key_credential_api_key_fk",
      columns: [table.workspaceId, table.apiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }).onDelete("cascade"),
    // A request finds its token before it knows the workspace.
    unique("api_key_credential_token_hash_key").on(table.tokenHash),
    index("api_key_credential_api_key_idx").on(table.workspaceId, table.apiKeyId),
    index("api_key_credential_expires_idx").on(table.expiresAt),
    enumCheck("api_key_credential_kind", table.kind, CREDENTIAL_KINDS),
    // Only a code carries the values its exchange checks.
    check(
      "api_key_credential_code",
      sql`${table.kind} = 'code' or num_nonnulls(${table.codeChallenge}, ${table.redirectUri}, ${table.resource}) = 0`,
    ),
  ],
);

/** How a draft reply ended: an operator sent or discarded it, or its key wrote a new one for it. */
const DRAFT_RESOLUTIONS = ["sent", "discarded", "replaced"] as const;
export type DraftResolution = (typeof DRAFT_RESOLUTIONS)[number];

/**
 * A reply that a key in draft mode wrote, which waits for an operator to send or discard it. It is a
 * table of its own and not a message kind, so the visitor cannot see it before it is sent. Sending
 * it writes a message, which `sent_message_id` names.
 */
export const draftReply = pgTable(
  "draft_reply",
  {
    workspaceId: workspaceId(),
    id: id(),
    conversationId: uuid("conversation_id").notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    // Generated by the key's client, so a retry cannot create a duplicate.
    clientId: text("client_id").notNull(),
    body: text("body").notNull(),
    replyToMessageId: uuid("reply_to_message_id"),
    createdAt: createdAt(),
    // A newer visitor message arrived, so the draft may answer an old question.
    staleAt: timestamp("stale_at", { withTimezone: true }),
    // Null while the draft waits.
    resolved: text("resolved").$type<DraftResolution>(),
    resolvedByOperatorId: uuid("resolved_by_operator_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    sentMessageId: uuid("sent_message_id"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "draft_reply_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }),
    foreignKey({
      name: "draft_reply_api_key_fk",
      columns: [table.workspaceId, table.apiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }),
    foreignKey({
      name: "draft_reply_reply_to_fk",
      columns: [table.workspaceId, table.replyToMessageId],
      foreignColumns: [message.workspaceId, message.id],
    }),
    foreignKey({
      name: "draft_reply_sent_message_fk",
      columns: [table.workspaceId, table.sentMessageId],
      foreignColumns: [message.workspaceId, message.id],
    }),
    foreignKey({
      name: "draft_reply_resolved_by_fk",
      columns: [table.workspaceId, table.resolvedByOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    unique("draft_reply_client_key").on(table.workspaceId, table.apiKeyId, table.clientId),
    check(
      "draft_reply_body_length",
      sql`char_length(${table.body}) between 1 and ${sql.raw(String(MESSAGE_MAX))}`,
    ),
    enumCheck("draft_reply_resolved", table.resolved, DRAFT_RESOLUTIONS),
    check(
      "draft_reply_resolved_at",
      sql`(${table.resolved} is null) = (${table.resolvedAt} is null)`,
    ),
    check(
      "draft_reply_sent_message",
      sql`coalesce(${table.resolved} = 'sent', false) = (${table.sentMessageId} is not null)`,
    ),
    index("draft_reply_conversation_idx").on(
      table.workspaceId,
      table.conversationId,
      table.createdAt,
    ),
    // The drafts that wait, which the inbox shows and a new visitor message marks stale.
    index("draft_reply_open_idx")
      .on(table.workspaceId, table.conversationId)
      .where(sql`${table.resolved} is null`),
    // A message's delete checks these foreign keys.
    index("draft_reply_reply_to_idx").on(table.workspaceId, table.replyToMessageId),
    index("draft_reply_sent_message_idx").on(table.workspaceId, table.sentMessageId),
  ],
);

/** The longest instruction an operator gives with "Ask to change", in characters. */
export const CHANGE_INSTRUCTION_MAX = 500;

/**
 * `pending` waits for the key's new draft, `fulfilled` got it, and `cancelled` ended without it: an
 * operator cancelled it, or sent or discarded the draft, or the visitor wrote again.
 */
export const CHANGE_REQUEST_STATUSES = ["pending", "fulfilled", "cancelled"] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

/**
 * An operator's instruction to the key that wrote a draft, such as "shorter". The key answers with
 * a new draft that replaces this one. The visitor never sees it.
 */
export const draftChangeRequest = pgTable(
  "draft_change_request",
  {
    workspaceId: workspaceId(),
    id: id(),
    draftId: uuid("draft_id").notNull(),
    operatorId: uuid("operator_id").notNull(),
    // Generated by the operator app, so a retry cannot ask twice.
    clientId: text("client_id").notNull(),
    instruction: text("instruction").notNull(),
    status: text("status").$type<ChangeRequestStatus>().notNull().default("pending"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    replacementDraftId: uuid("replacement_draft_id"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "draft_change_request_draft_fk",
      columns: [table.workspaceId, table.draftId],
      foreignColumns: [draftReply.workspaceId, draftReply.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "draft_change_request_operator_fk",
      columns: [table.workspaceId, table.operatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    // Cascades too: a delete that takes both drafts at once must not trip on the order it takes them.
    foreignKey({
      name: "draft_change_request_replacement_fk",
      columns: [table.workspaceId, table.replacementDraftId],
      foreignColumns: [draftReply.workspaceId, draftReply.id],
    }).onDelete("cascade"),
    unique("draft_change_request_client_key").on(table.workspaceId, table.draftId, table.clientId),
    // One request waits on a draft at a time.
    uniqueIndex("draft_change_request_pending_key")
      .on(table.workspaceId, table.draftId)
      .where(sql`${table.status} = 'pending'`),
    // A draft's delete checks this foreign key.
    index("draft_change_request_replacement_idx").on(table.workspaceId, table.replacementDraftId),
    check(
      "draft_change_request_instruction_length",
      sql`char_length(${table.instruction}) between 1 and ${sql.raw(String(CHANGE_INSTRUCTION_MAX))}`,
    ),
    enumCheck("draft_change_request_status", table.status, CHANGE_REQUEST_STATUSES),
    check(
      "draft_change_request_resolved_at",
      sql`(${table.status} = 'pending') = (${table.resolvedAt} is null)`,
    ),
    check(
      "draft_change_request_replacement",
      sql`(${table.status} = 'fulfilled') = (${table.replacementDraftId} is not null)`,
    ),
  ],
);

/**
 * A site that loaded the widget, for Settings to list where it runs. The widget's beat writes it at
 * most once an hour per origin per instance, as with `widget_seen_at`.
 */
export const widgetSiteSeen = pgTable(
  "widget_site_seen",
  {
    workspaceId: ownedByWorkspace(),
    // An exact origin, such as https://app.example.com.
    origin: text("origin").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.origin] })],
);

/** The kinds of change a webhook can ask for. */
export const WEBHOOK_EVENTS = [
  "conversation.created",
  "message.created",
  "message.updated",
  "message.deleted",
  "conversation.closed",
  "conversation.reopened",
  "conversation.assigned",
  // A bot handed a conversation to people, and a person gave it back to the bots.
  "conversation.handoff",
  "conversation.given_back",
  "conversation.labeled",
  // An operator asked a key to rewrite its draft. A key's event stream gets it only for its own.
  "draft.change_requested",
  ...OUTBOUND_EVENT_KINDS,
  ...CAMPAIGN_EVENT_KINDS,
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** An address that gets a signed POST for each change it asks for. */
export const webhook = pgTable(
  "webhook",
  {
    workspaceId: workspaceId(),
    id: id(),
    url: text("url").notNull(),
    // Signs each request. It must be kept to sign, so it is stored, and only shown once.
    secret: text("secret").notNull(),
    events: text("events").array().$type<WebhookEvent[]>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    // Who added it: an operator or a Setup API key. Both null for a webhook from before this.
    createdByOperatorId: uuid("created_by_operator_id"),
    createdByApiKeyId: uuid("created_by_api_key_id"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "webhook_created_by_operator_fk",
      columns: [table.workspaceId, table.createdByOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    foreignKey({
      name: "webhook_created_by_api_key_fk",
      columns: [table.workspaceId, table.createdByApiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }),
    check(
      "webhook_one_creator",
      sql`num_nonnulls(${table.createdByOperatorId}, ${table.createdByApiKeyId}) <= 1`,
    ),
  ],
);

/** The characters of a failed answer's body that a delivery keeps: about 2 KB. */
export const RESPONSE_EXCERPT_MAX = 2048;

/** One event for one webhook. Delivery is at-least-once: a crash can repeat a send. */
export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    workspaceId: workspaceId(),
    id: id(),
    webhookId: uuid("webhook_id").notNull(),
    // The same for every webhook and every retry of one change, so a receiver can drop a repeat.
    eventId: uuid("event_id").notNull(),
    type: text("type").$type<WebhookEvent>().notNull(),
    // Null for an outbound message's or a campaign's event, which names it instead.
    conversationId: uuid("conversation_id"),
    messageId: uuid("message_id"),
    outboundMessageId: uuid("outbound_message_id"),
    campaignId: uuid("campaign_id"),
    // A `draft.change_requested` delivery's request. Its conversation is set too.
    changeRequestId: uuid("change_request_id"),
    // A `conversation.labeled` delivery's label, and whether it was added or removed, both null on
    // other deliveries, as webhook_delivery_label checks. Not a foreign key, so a delivery still says
    // which label went after someone deletes it.
    labelId: uuid("label_id"),
    labelAdded: boolean("label_added"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").$type<"sent" | "failed">(),
    // The last answer's HTTP status, or the reason no answer came.
    lastStatus: integer("last_status"),
    lastError: text("last_error"),
    // The start of a failed answer's body, so Settings can show why a receiver refused it.
    responseExcerpt: text("response_excerpt"),
    // The delivery this one sends again. Not a foreign key: the worker prunes old deliveries in any
    // order.
    replayOf: uuid("replay_of"),
    // When someone replayed it. Its day of retries counts from here, while createdAt stays the
    // change's own time, which the payload carries.
    replayedAt: timestamp("replayed_at", { withTimezone: true }),
    // When the change happened.
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "webhook_delivery_webhook_fk",
      columns: [table.workspaceId, table.webhookId],
      foreignColumns: [webhook.workspaceId, webhook.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "webhook_delivery_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "webhook_delivery_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [message.workspaceId, message.id],
    }).onDelete("cascade"),
    // A webhook's recent deliveries, for Settings, newest first by their last send.
    index("webhook_delivery_webhook_idx").on(
      table.workspaceId,
      table.webhookId,
      sql`coalesce(${table.replayedAt}, ${table.createdAt})`,
    ),
    index("webhook_delivery_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.finishedAt} is null`),
    index("webhook_delivery_finished_idx").on(table.finishedAt),
    index("webhook_delivery_conversation_idx").on(table.workspaceId, table.conversationId),
    index("webhook_delivery_message_idx").on(table.workspaceId, table.messageId),
    foreignKey({
      name: "webhook_delivery_outbound_message_fk",
      columns: [table.workspaceId, table.outboundMessageId],
      foreignColumns: [outboundMessage.workspaceId, outboundMessage.id],
    }).onDelete("cascade"),
    index("webhook_delivery_outbound_message_idx").on(table.workspaceId, table.outboundMessageId),
    foreignKey({
      name: "webhook_delivery_campaign_fk",
      columns: [table.workspaceId, table.campaignId],
      foreignColumns: [campaign.workspaceId, campaign.id],
    }).onDelete("cascade"),
    index("webhook_delivery_campaign_idx").on(table.workspaceId, table.campaignId),
    foreignKey({
      name: "webhook_delivery_change_request_fk",
      columns: [table.workspaceId, table.changeRequestId],
      foreignColumns: [draftChangeRequest.workspaceId, draftChangeRequest.id],
    }).onDelete("cascade"),
    index("webhook_delivery_change_request_idx").on(table.workspaceId, table.changeRequestId),
    check(
      "webhook_delivery_one_subject",
      sql`num_nonnulls(${table.conversationId}, ${table.outboundMessageId}, ${table.campaignId}) = 1`,
    ),
    check(
      "webhook_delivery_label",
      sql`(${table.labelId} is null) = (${table.labelAdded} is null)`,
    ),
    check(
      "webhook_delivery_response_excerpt_length",
      sql`char_length(${table.responseExcerpt}) <= ${sql.raw(String(RESPONSE_EXCERPT_MAX))}`,
    ),
  ],
);

/** Cloud only. A workspace's Stripe billing. Stripe holds the truth, and this copies it. */
export const subscription = pgTable(
  "subscription",
  {
    workspaceId: workspaceId().primaryKey(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    // Only the fixed cancellation choice. Never keep a free-form comment.
    cancellationFeedback: text("cancellation_feedback"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    // Only a paid subscription changes the workspace's limits.
    plan: text("plan", { enum: ["cloud", "plus", "business"] })
      .notNull()
      .default("cloud"),
    // Stripe's own status, such as active or past_due.
    status: text("status"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    // The owner canceled, and service ends with the paid period.
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    // The first time the workspace turned on, by a payment or a free trial. A signup that never got
    // there has no lifecycle to run.
    activatedAt: timestamp("paid_at", { withTimezone: true }),
    // When the free trial ends or ended. Null for a workspace that never had one.
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    // The first invoice that Stripe settled, after the trial if there was one. The trial's limits
    // hold until then.
    firstPaidAt: timestamp("first_paid_at", { withTimezone: true }),
    // The trial's emails to visitors since the day began, and when the next day begins. Kept here,
    // because deleting a conversation deletes its deliveries.
    trialEmailsSent: integer("trial_emails_sent").notNull().default(0),
    trialEmailsResetAt: timestamp("trial_emails_reset_at", { withTimezone: true }),
    // The trial sent its emails of the day, and replies by email wait until then.
    trialEmailsWaitUntil: timestamp("trial_emails_wait_until", { withTimezone: true }),
    // The first failed payment of a run of failures. A repeat keeps it, and a payment clears it.
    paymentFailedAt: timestamp("payment_failed_at", { withTimezone: true }),
    // The widget is off and operators cannot write from here on. Deletion follows after 90 days.
    readOnlyAt: timestamp("read_only_at", { withTimezone: true }),
    // A worker holds this row until then, so two workers do not act on it at once.
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    nextUsageCheck: timestamp("next_usage_check", { withTimezone: true }).notNull().defaultNow(),
    storageWarning: boolean("storage_warning").notNull().default(false),
    seatWarning: boolean("seat_warning").notNull().default(false),
    // Part of the Checkout create's idempotency key, and tagged on each session it makes. Requests at
    // the same moment share one key, so Stripe makes one session.
    checkoutAttempt: integer("checkout_attempt").notNull().default(0),
    // A create under the current attempt got a 5xx, whose session Stripe may still have made. The
    // attempt moves on only once a session tagged with it turns up, or after 10 minutes without one.
    checkoutFailedAt: timestamp("checkout_failed_at", { withTimezone: true }),
    // The workspace is deleted and the worker has expired its Checkouts and canceled its
    // subscriptions since, so the purge may remove this row.
    billingClearedAt: timestamp("billing_cleared_at", { withTimezone: true }),
    // Each write adds one, so a slow webhook cannot overwrite a newer state that it did not read.
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("subscription_usage_idx")
      .on(table.nextUsageCheck)
      .where(
        sql`${table.status} in ('active', 'trialing') and ${table.readOnlyAt} is null and not ${table.cancelAtPeriodEnd}`,
      ),
  ],
);

export const lifecycleEmailKind = pgEnum("lifecycle_email_kind", [
  "ready",
  "install",
  "team",
  "check_in",
  "review",
  "cancellation",
  "ending_soon",
  "payment_failed",
  "payment_reminder",
  "payment_last_day",
  "payment_recovered",
  "read_only",
  "welcome_back",
  "deletion_30",
  "deletion_7",
  "deleted",
  "checkout",
  "campaigns",
  "analytics",
  "week_six",
  "week_eight",
  "updates",
  "quiet",
  "lost",
  "inviteexpiry",
  "seats",
  "storage",
  "up",
  "down",
  "undo",
  "first_payment",
]);

/**
 * Cloud only. An email to a workspace's owners about its plan, queued when the change that causes
 * it commits and sent by the worker once it is due. The key is the workspace, the kind and the time
 * that starts the occurrence, such as the first failed payment, so each goes once per occurrence.
 */
export const lifecycleEmail = pgTable(
  "lifecycle_email",
  {
    workspaceId: workspaceId(),
    kind: lifecycleEmailKind("kind").notNull(),
    targetId: uuid("target_id"),
    plan: text("plan", { enum: ["cloud", "plus", "business"] }),
    occurrenceAt: timestamp("occurrence_at", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    // A worker holds this row until then, so two workers do not send it at once.
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    // Null while it waits. An email whose reason passed before it was due is deleted instead.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.kind, table.occurrenceAt] }),
    index("lifecycle_email_due_idx").on(table.dueAt).where(sql`${table.sentAt} is null`),
  ],
);

/** Cloud only. A Stripe event that was applied. A repeated delivery does nothing. */
export const stripeEvent = pgTable(
  "stripe_event",
  {
    workspaceId: workspaceId(),
    eventId: text("event_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.eventId] }),
    unique("stripe_event_id_key").on(table.eventId),
  ],
);

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });

/**
 * The workspace's logo, at most 256 pixels a side and encoded as WebP by the server. It lives in
 * Postgres rather than the object store because it is small, and it does not count as stored images and files.
 * When it last changed is in `widget_settings`, which the widget reads.
 */
export const workspaceLogo = pgTable("workspace_logo", {
  workspaceId: ownedByWorkspace().primaryKey(),
  data: bytea("data").notNull(),
});

/**
 * An operator's picture, 128 pixels square and encoded as WebP by the server, as a logo is. It is
 * global, like the operator: one face in every workspace. It does not count as stored images and files.
 */
export const operatorPicture = pgTable("operator_picture", {
  operatorId: operatorKey(),
  data: bytea("data").notNull(),
});

/**
 * An operator's two-step sign-in. Global, as the operator is, and never exported: it belongs to the
 * account, not to a workspace.
 */
export const operatorTwoFactor = pgTable("operator_two_factor", {
  operatorId: operatorKey(),
  // The TOTP secret, encrypted with a key derived from AUTH_SECRET: nonce, ciphertext and tag.
  secret: bytea("secret").notNull(),
  // Null while the setup waits for its first code. Two-step sign-in is on once this is set.
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  // The last time step a code was accepted for, so the same code never works twice.
  lastStep: bigint("last_step", { mode: "number" }),
  // Keyed hashes of the recovery codes not used yet. A use removes its hash.
  recoveryCodes: text("recovery_codes").array().notNull().default(sql`'{}'::text[]`),
});

/**
 * A request to remove two-step sign-in from an account that lost its authenticator app and its
 * recovery codes. It completes after a wait unless someone cancels it. Global, as the operator is:
 * one account, whatever its workspaces.
 */
export const twoFactorRemoval = pgTable(
  "two_factor_removal",
  {
    id: id().primaryKey(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operator.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    // The wait counts from the first warning, so the worker moves it when that warning goes out.
    completesAt: timestamp("completes_at", { withTimezone: true }).notNull(),
    // SHA-256 of the token in the cancel link. It works only while the request waits.
    cancelTokenHash: text("cancel_token_hash").notNull().unique(),
    // When the first warnings went out. The request never completes before.
    warnedAt: timestamp("warned_at", { withTimezone: true }),
    // When the reminder before the end went out.
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    // When the worker sends the next warning, or tries a failed one again. A claim moves it ahead,
    // so a worker that dies leaves it to another. Null once the reminder went out.
    nextWarningAt: timestamp("next_warning_at", { withTimezone: true }).defaultNow(),
    // Claims of the next warning, for the wait before a retry. Zero again after each warning.
    warningAttempts: integer("warning_attempts").notNull().default(0),
    // A request waits while both are null. A cancel blocks new requests for a while.
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    // One waiting request per account, so a second ask changes nothing.
    uniqueIndex("two_factor_removal_waiting_idx")
      .on(table.operatorId)
      .where(sql`${table.cancelledAt} is null and ${table.completedAt} is null`),
    index("two_factor_removal_operator_idx").on(table.operatorId, table.cancelledAt),
    // The worker's completions.
    index("two_factor_removal_due_idx")
      .on(table.completesAt)
      .where(sql`${table.cancelledAt} is null and ${table.completedAt} is null`),
    // The worker's warnings.
    index("two_factor_removal_warning_idx")
      .on(table.nextWarningAt)
      .where(sql`${table.cancelledAt} is null and ${table.completedAt} is null`),
    check(
      "two_factor_removal_one_end",
      sql`${table.cancelledAt} is null or ${table.completedAt} is null`,
    ),
  ],
);

/**
 * How the widget looks and what it says, one row per workspace, made with the workspace. It is
 * apart from `workspace`, because each message locks the workspace row, and a save must not wait
 * for that lock or hold it. Null texts and colors mean the widget's own.
 */
export const widgetSettings = pgTable(
  "widget_settings",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    title: text("title"),
    greeting: text("greeting"),
    away: text("away"),
    // Part of the logo's address, so a new upload gets a new address past every cache. Null with
    // no logo.
    logoUpdatedAt: timestamp("logo_updated_at", { withTimezone: true }),
    // Full hex colors, as the snippet's data-primary and data-accent take them.
    primary: text("primary_color"),
    accent: text("accent_color"),
    position: widgetPosition("position").notNull().default(WIDGET_DEFAULTS.position),
    theme: widgetTheme("theme").notNull().default(WIDGET_DEFAULTS.theme),
    launcher: widgetLauncher("launcher").notNull().default(WIDGET_DEFAULTS.launcher),
    // The gull in an empty chat.
    mascot: boolean("mascot").notNull().default(WIDGET_DEFAULTS.mascot),
    // Pixels, for the chat's corners and the launcher's.
    radius: smallint("radius").notNull().default(WIDGET_DEFAULTS.radius),
    emailAsk: widgetEmailAsk("email_ask").notNull().default(WIDGET_DEFAULTS.emailAsk),
    // A chime in the widget for a reply the visitor is not looking at.
    sound: boolean("sound").notNull().default(WIDGET_DEFAULTS.sound),
    // The visitor gets the conversation by email when it closes.
    transcript: boolean("transcript").notNull().default(WIDGET_DEFAULTS.transcript),
    // The widget asks how the chat went when it closes.
    rating: boolean("rating").notNull().default(WIDGET_DEFAULTS.rating),
    // Visitors may send files as well as images. Operators always may.
    visitorFiles: boolean("visitor_files").notNull().default(WIDGET_DEFAULTS.visitorFiles),
    // When an owner or admin first saved these settings, for the Get started steps.
    customizedAt: timestamp("customized_at", { withTimezone: true }),
    // Operators see what a visitor types before they send it. Nothing stores the draft.
    typingPreview: boolean("typing_preview").notNull().default(WIDGET_DEFAULTS.typingPreview),
    headerFaces: widgetHeaderFaces("header_faces").notNull().default(WIDGET_DEFAULTS.headerFaces),
    headerFaceCount: smallint("header_face_count")
      .notNull()
      .default(WIDGET_DEFAULTS.headerFaceCount),
    headerDot: boolean("header_dot").notNull().default(WIDGET_DEFAULTS.headerDot),
    headerStatus: widgetHeaderStatus("header_status")
      .notNull()
      .default(WIDGET_DEFAULTS.headerStatus),
    // The operators that `chosen` shows, in order. Not a foreign key: a member who leaves is
    // skipped when the widget reads it, and comes back in place if they join again.
    headerMembers: uuid("header_members").array().notNull().default(sql`'{}'::uuid[]`),
    language: widgetLanguage("language").notNull().default(WIDGET_DEFAULTS.language),
  },
  (table) => [
    check("widget_settings_primary_color", sql`${table.primary} ~ '^#[0-9a-f]{6}$'`),
    check("widget_settings_accent_color", sql`${table.accent} ~ '^#[0-9a-f]{6}$'`),
    check(
      "widget_settings_radius",
      sql`${table.radius} between 0 and ${sql.raw(String(RADIUS_MAX_PX))}`,
    ),
    check(
      "widget_settings_header_face_count",
      sql`${table.headerFaceCount} between 1 and ${sql.raw(String(HEADER_FACES_MAX))}`,
    ),
  ],
);

/**
 * When the team answers, which the widget reads with its appearance. Apart from `workspace` for the
 * same reason as `widget_settings`. A workspace without a row has the hours off.
 */
export const businessHours = pgTable(
  "business_hours",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    // IANA, such as Europe/Paris. The server checks the name with Intl, which the database cannot.
    timeZone: text("time_zone").notNull(),
    week: jsonb("week").$type<BusinessHours["week"] & Pick<BusinessHours, "holidays">>().notNull(),
  },
  (table) => [check("business_hours_time_zone_length", sql`char_length(${table.timeZone}) <= 64`)],
);

/**
 * Cloud only. A welcome chat: a new workspace's conversation with Dinghy's founder, and its other
 * side in Dinghy's own workspace. A reply on one side becomes a visitor message on the other. Each
 * workspace sees the row, so either side can find the other. It goes with either conversation.
 */
export const welcomeLink = pgTable(
  "welcome_link",
  {
    customerWorkspaceId: uuid("customer_workspace_id").notNull(),
    customerConversationId: uuid("customer_conversation_id").notNull(),
    founderWorkspaceId: uuid("founder_workspace_id").notNull(),
    founderConversationId: uuid("founder_conversation_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.customerWorkspaceId, table.customerConversationId] }),
    unique("welcome_link_founder_key").on(table.founderWorkspaceId, table.founderConversationId),
    foreignKey({
      name: "welcome_link_customer_fk",
      columns: [table.customerWorkspaceId, table.customerConversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "welcome_link_founder_fk",
      columns: [table.founderWorkspaceId, table.founderConversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
  ],
);

/** A reply the team writes once, and an operator inserts in the composer by typing `/`. */
export const savedReply = pgTable(
  "saved_reply",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    // What follows `/` in the composer, such as `refund-policy`.
    shortcut: text("shortcut").notNull(),
    body: text("body").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    unique("saved_reply_shortcut_key").on(table.workspaceId, table.shortcut),
    check(
      "saved_reply_shortcut",
      sql`${table.shortcut} ~ ${sql.raw(`'${SAVED_REPLY_SHORTCUT.source}'`)}`,
    ),
    check(
      "saved_reply_body_length",
      sql`char_length(${table.body}) between 1 and ${sql.raw(String(SAVED_REPLY_BODY_MAX))}`,
    ),
  ],
);

/**
 * How far each operator has read a conversation: up to `read_seq`, a message's `seq`. A visitor
 * message above it makes the conversation unread for that operator. An API key has no row.
 */
export const conversationRead = pgTable(
  "conversation_read",
  {
    workspaceId: workspaceId(),
    conversationId: uuid("conversation_id").notNull(),
    operatorId: uuid("operator_id").notNull(),
    readSeq: bigint("read_seq", { mode: "bigint" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.conversationId, table.operatorId] }),
    foreignKey({
      name: "conversation_read_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_read_member_fk",
      columns: [table.workspaceId, table.operatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }).onDelete("cascade"),
    index("conversation_read_member_idx").on(table.workspaceId, table.operatorId),
  ],
);

export const LABEL_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
] as const;
export const labelColor = pgEnum("label_color", LABEL_COLORS);

/** A label the team puts on conversations, such as "billing", to sort and count them. */
export const label = pgTable(
  "label",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    name: text("name").notNull(),
    color: labelColor("color").notNull().default("gray"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    // "Billing" and "billing" are one label, so the picker never offers both.
    uniqueIndex("label_name_key").on(table.workspaceId, sql`lower(${table.name})`),
    check(
      "label_name_length",
      sql`char_length(${table.name}) between 1 and ${sql.raw(String(LABEL_NAME_MAX))}`,
    ),
  ],
);

export const conversationLabel = pgTable(
  "conversation_label",
  {
    workspaceId: ownedByWorkspace(),
    conversationId: uuid("conversation_id").notNull(),
    labelId: uuid("label_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.conversationId, table.labelId] }),
    foreignKey({
      name: "conversation_label_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversation.workspaceId, conversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_label_label_fk",
      columns: [table.workspaceId, table.labelId],
      foreignColumns: [label.workspaceId, label.id],
    }).onDelete("cascade"),
    // The Inbox's label filter, the analytics count and the label foreign key.
    index("conversation_label_label_idx").on(
      table.workspaceId,
      table.labelId,
      table.conversationId,
    ),
  ],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** A language of the help center, such as `en` or `pt-br`, as its addresses write it. */
const helpLocale = () => text("locale").notNull().default("en");

/**
 * The team's public help center. A workspace has a row once an owner sets it up. `hostname` is the
 * team's own domain, which serves the pages once DNS proves that the team controls it.
 */
export const helpCenter = pgTable(
  "help_center",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    // The name in the default address, such as `acme`.
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    isPublic: boolean("is_public").notNull().default(false),
    // Off keeps search engines away from every page.
    isIndexed: boolean("is_indexed").notNull().default(true),
    defaultLocale: text("default_locale").notNull().default("en"),
    hostname: text("hostname"),
    // What the TXT record that proves the domain holds.
    hostnameToken: text("hostname_token"),
    hostnameVerifiedAt: timestamp("hostname_verified_at", { withTimezone: true }),
    // The address of a subfolder on the team's own site that forwards here, such as
    // https://acme.com/help.
    folderUrl: text("folder_url"),
    // The old tool's own address for this help center, such as https://acme.crisp.help.
    formerOrigin: text("former_origin"),
    // How the pages look, where the team changed it. `readDesign` adds the rest.
    design: jsonb("design").$type<Partial<HelpDesign>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("help_center_slug_key").on(table.slug),
    // Anyone may ask for a domain. Only one workspace can prove it.
    uniqueIndex("help_center_hostname_key")
      .on(table.hostname)
      .where(sql`${table.hostnameVerifiedAt} is not null`),
    index("help_center_claim_idx").on(table.hostname),
  ],
);

/**
 * How far a team's sender address is: `waiting` for the DNS records, `ready`, or `broken`, when
 * records that were there are gone.
 */
export const SENDER_STATUSES = ["waiting", "ready", "broken"] as const;
export type SenderStatus = (typeof SENDER_STATUSES)[number];

/** A DNS record that lets Shipmail send from the team's domain. */
export interface SenderRecord {
  type: string;
  host: string;
  value: string;
  /** Only for an MX record. */
  priority: number | null;
  isFound: boolean;
}

/** The team's own address that emails to visitors come from. */
export const senderAddress = pgTable(
  "sender_address",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    address: text("address").notNull(),
    name: text("name").notNull(),
    // The part of the address after the @. One workspace has it.
    domain: text("domain").notNull().unique("sender_address_domain_key"),
    // Who set it up, and hears when it is ready.
    createdBy: uuid("created_by")
      .notNull()
      .references(() => operator.id),
    status: text("status").$type<SenderStatus>().notNull().default("waiting"),
    // Null while Shipmail makes the domain.
    shipmailDomainId: text("shipmail_domain_id"),
    records: jsonb("records").$type<SenderRecord[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (table) => [enumCheck("sender_address_status", table.status, SENDER_STATUSES)],
);

/** What an article and a collection share: a language, an address and where an import found them. */
const helpEntry = () => ({
  locale: helpLocale(),
  // The same in each translation.
  groupId: uuid("group_id").notNull().defaultRandom(),
  position: integer("position").notNull().default(0),
  // The short ID at the end of the address, such as `1fkjw73`. An address with another title before
  // it still finds the page.
  code: text("code"),
  // The page's address, with no domain. It never changes once the page was public.
  path: text("path"),
  // The tool and its ID for this page, such as `crisp:<website>:en:orders/refunds.md`.
  sourceId: text("source_id"),
  // A hash of what the last import wrote. When the page no longer matches, the team edited it here.
  importedHash: text("imported_hash"),
});

/** A category of help articles in one language, or a section of a category. */
export const helpCollection = pgTable(
  "help_collection",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    ...helpEntry(),
    // Null for a category. A section names its category.
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "help_collection_parent_fk",
      columns: [table.workspaceId, table.parentId],
      foreignColumns: [table.workspaceId, table.id],
    }).onDelete("cascade"),
    unique("help_collection_group_key").on(table.workspaceId, table.groupId, table.locale),
    unique("help_collection_path_key").on(table.workspaceId, table.path),
    unique("help_collection_source_key").on(table.workspaceId, table.sourceId),
    index("help_collection_code_idx").on(table.workspaceId, table.code),
    index("help_collection_parent_idx").on(table.workspaceId, table.parentId),
  ],
);

/** A help article in one language, which visitors read in the widget and on the help center. */
export const article = pgTable(
  "article",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    ...helpEntry(),
    collectionId: uuid("collection_id"),
    title: text("title").notNull(),
    // One or two sentences for search engines and lists.
    description: text("description").notNull().default(""),
    // Markdown, with the article marks of article-markdown.ts.
    body: text("body").notNull(),
    // Null while it is a draft, which only the team sees.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    // `simple` because articles can be in any language.
    search: tsvector("search")
      .notNull()
      .generatedAlwaysAs(
        sql`setweight(to_tsvector('simple'::regconfig, title), 'A') || setweight(to_tsvector('simple'::regconfig, body), 'B')`,
      ),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "article_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [helpCollection.workspaceId, helpCollection.id],
    }),
    unique("article_group_key").on(table.workspaceId, table.groupId, table.locale),
    unique("article_path_key").on(table.workspaceId, table.path),
    unique("article_source_key").on(table.workspaceId, table.sourceId),
    index("article_code_idx").on(table.workspaceId, table.code),
    index("article_collection_idx").on(table.workspaceId, table.collectionId),
    check(
      "article_title_length",
      sql`char_length(${table.title}) between 1 and ${sql.raw(String(ARTICLE_TITLE_MAX))}`,
    ),
    check(
      "article_body_length",
      sql`char_length(${table.body}) between 1 and ${sql.raw(String(ARTICLE_BODY_MAX))}`,
    ),
  ],
);

/** An old address that forwards to a page of the help center, or to another site. */
export const helpRedirect = pgTable(
  "help_redirect",
  {
    workspaceId: ownedByWorkspace(),
    path: text("path").notNull(),
    target: text("target").notNull(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.path] })],
);

/** An image of the help articles. An article names it as `image:<id>`. Anyone may read it. */
export const helpImage = pgTable(
  "help_image",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    // Where an import found it, so the next import does not store it again.
    sourceUrl: text("source_url"),
    createdAt: createdAt(),
    // When the worker looked whether an article shows it, a day after it came.
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    unique("help_image_source_key").on(table.workspaceId, table.sourceUrl),
    index("help_image_bytes_idx").on(table.workspaceId, table.byteSize),
    index("help_image_unchecked_idx").on(table.createdAt).where(sql`${table.checkedAt} is null`),
  ],
);

/** The imported articles and categories that the team deleted here. The next import leaves them out. */
export const helpDeleted = pgTable(
  "help_deleted",
  {
    workspaceId: ownedByWorkspace(),
    sourceId: text("source_id").notNull(),
    // Its address, because a page can have another ID in the old tool by then.
    path: text("path"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.sourceId] }),
    index("help_deleted_path_idx").on(table.workspaceId, table.path),
  ],
);

/** How many readers an article helped, and how many it did not. */
export const articleVote = pgTable(
  "article_vote",
  {
    workspaceId: ownedByWorkspace(),
    articleId: uuid("article_id").notNull(),
    helped: integer("helped").notNull().default(0),
    notHelped: integer("not_helped").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.articleId] }),
    foreignKey({
      name: "article_vote_article_fk",
      columns: [table.workspaceId, table.articleId],
      foreignColumns: [article.workspaceId, article.id],
    }).onDelete("cascade"),
  ],
);

/** A search that found no article, and how many times. */
export const helpMiss = pgTable(
  "help_miss",
  {
    workspaceId: ownedByWorkspace(),
    locale: text("locale").notNull(),
    query: text("query").notNull(),
    times: integer("times").notNull().default(1),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.locale, table.query] }),
    index("help_miss_last_idx").on(table.workspaceId, table.lastAt),
  ],
);

/** What can be wrong with an old address once Dinghy serves it. */
export const HELP_PAGE_PROBLEMS = [
  "missing",
  "unreachable",
  "address",
  "title",
  "language",
  "headings",
  "text",
  "images",
  "links",
  "not_forwarded",
] as const;
export type HelpPageProblem = (typeof HELP_PAGE_PROBLEMS)[number];

/** An address of the old help center, and how the page Dinghy serves there compares with it. */
export const helpOldPage = pgTable(
  "help_old_page",
  {
    workspaceId: ownedByWorkspace(),
    path: text("path").notNull(),
    title: text("title").notNull(),
    // Null until the check opened it.
    problems: text("problems").array().$type<HelpPageProblem[]>(),
    // When a check last took it, which sets it before the check opens the page.
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.path] }),
    index("help_old_page_due_idx").on(table.workspaceId).where(sql`${table.problems} is null`),
  ],
);

/** A page whose new chats get a label. The pattern is a campaign's, such as `/pricing*`. */
export interface PageLabel {
  page: string;
  labelId: string;
}

/**
 * What a workspace does with a new chat by itself. Apart from `workspace` for the same reason as
 * `widget_settings`. A workspace without a row does none of it.
 */
export const automation = pgTable(
  "automation",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    // A new chat goes to the member online whose turn is the oldest.
    assignInTurn: boolean("assign_in_turn").notNull().default(false),
    // A label deleted since is skipped, so its delete does not have to look here.
    pageLabels: jsonb("page_labels").$type<PageLabel[]>().notNull().default([]),
    // The team gets an alert when a visitor waits this long. Null while that is off.
    waitAlertMinutes: smallint("wait_alert_minutes").$type<WaitAlertMinutes>(),
    // When it was last turned on, so the chats that waited before then send no alert.
    waitAlertSince: timestamp("wait_alert_since", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "automation_wait_alert_minutes",
      sql`${table.waitAlertMinutes} in (${sql.raw(WAIT_ALERT_MINUTES.join(", "))})`,
    ),
  ],
);

/**
 * A change to who can do what in a workspace, for its owners to read. It holds IDs and public
 * values only, never an email, a token or a secret. The app may add rows and never change one.
 */
export const auditEntry = pgTable(
  "audit_entry",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    event: text("event").notNull(),
    // Who made the change: a person or a key. Neither is a foreign key, so the history outlives both.
    operatorId: uuid("operator_id"),
    apiKeyId: uuid("api_key_id"),
    fields: jsonb("fields").$type<Record<string, unknown>>().notNull().default({}),
    // Milliseconds, the precision of a JSON date, so a paging cursor can name a row exactly.
    createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    // The history, newest first, paged by (created_at, id).
    index("audit_entry_list_idx").on(table.workspaceId, table.createdAt, table.id),
  ],
);

/**
 * Where an outbound message stands. `scheduled` waits for `send_at`, `sent` waits for the widget,
 * and the last five are ends.
 */
export const OUTBOUND_STATUSES = [
  "scheduled",
  "sent",
  "delivered",
  "read",
  "replied",
  "dismissed",
  "cancelled",
  "expired",
] as const;
export type OutboundStatus = (typeof OUTBOUND_STATUSES)[number];

/**
 * Why an outbound message waits or was cancelled. `unless_matched` also covers a campaign's
 * `exitWhen`, and `control_group` marks a campaign's contact who gets no message, so its goal still
 * counts.
 */
export const OUTBOUND_STATUS_REASONS = [
  "open_conversation",
  "open_conversation_skipped",
  "human_handling",
  "bots_paused",
  "blocked",
  "permission_revoked",
  "workspace_inactive",
  "unless_matched",
  "cancelled_by_request",
  "conversation_deleted",
  "audience_unmatched",
  "frequency_capped",
  "goal_reached",
  "outside_business_hours",
  "outside_send_window",
  "campaign_paused",
  "campaign_ended",
  "control_group",
] as const;
export type OutboundStatusReason = (typeof OUTBOUND_STATUS_REASONS)[number];

/** When an outbound message goes in a conversation: when the visitor answers, or at once. */
export const START_CONVERSATION = ["on_reply", "now"] as const;
type StartConversation = (typeof START_CONVERSATION)[number];
/** How the widget shows it: the launcher's badge, a card above the launcher, or the open chat. */
export const OUTBOUND_SHOWS = ["badge", "preview", "chat"] as const;
export type OutboundShow = (typeof OUTBOUND_SHOWS)[number];
/** What happens while the visitor has an open conversation: wait, go in it, or cancel. */
export const IF_CONVERSATION_OPEN = ["hold", "join", "skip"] as const;
type IfConversationOpen = (typeof IF_CONVERSATION_OPEN)[number];
/** Who the visitor sees: a member, the workspace, or the message's author. */
export const SENDER_KINDS = ["member", "team", "author"] as const;

/** A button on an outbound message: it answers with its label, opens a page, or dismisses. */
export type OutboundButton =
  | { label: string; value: string }
  | { label: string; url: string; value?: string | undefined }
  | { label: string; dismiss: true; value?: string | undefined };

/** The button a visitor chose, as a reply, a dismiss or a click carries it. */
export interface ChosenButton {
  value: string | null;
  label: string;
}

/**
 * A message from the team to one visitor, which may exist before any conversation. The API, MCP and
 * a member by hand create them. Its body goes 30 days after it ends, and its row stays for
 * `outbound_dedupe`.
 */
export const outboundMessage = pgTable(
  "outbound_message",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    visitorId: uuid("visitor_id").notNull(),
    // Who made it: a member by hand, or an API key.
    authorOperatorId: uuid("author_operator_id"),
    authorApiKeyId: uuid("author_api_key_id"),
    // `mcp` when a key made it through the MCP server, null otherwise.
    via: text("via").$type<"mcp">(),
    senderKind: text("sender_kind").$type<(typeof SENDER_KINDS)[number]>().notNull(),
    // The member the visitor sees, for a `member` sender.
    senderOperatorId: uuid("sender_operator_id"),
    body: text("body"),
    buttons: jsonb("buttons").$type<OutboundButton[]>().notNull().default([]),
    // The button the visitor chose last.
    chosenButton: jsonb("chosen_button").$type<ChosenButton>(),
    // The sender's own keys and values, for its webhooks and lists. The visitor never sees them.
    metadata: jsonb("metadata").$type<Record<string, string>>().notNull().default({}),
    startConversation: text("start_conversation").$type<StartConversation>().notNull(),
    show: text("show").$type<OutboundShow>().notNull(),
    ifConversationOpen: text("if_conversation_open").$type<IfConversationOpen>().notNull(),
    // Assign the conversation to the member sender when the visitor answers.
    assignOnReply: boolean("assign_on_reply").notNull(),
    // Whether a reply email may carry it.
    sendEmail: boolean("send_email").notNull(),
    dedupeKey: text("dedupe_key"),
    clientId: text("client_id").notNull(),
    status: text("status").$type<OutboundStatus>().notNull(),
    statusReason: text("status_reason").$type<OutboundStatusReason>(),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull().defaultNow(),
    // A condition on the contact, checked at `send_at`, that cancels it when it matches.
    unless: jsonb("unless").$type<Condition>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    // When the worker looks at it next: its `send_at`, or a check again while it waits.
    dueAt: timestamp("due_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    // Set once it is in a conversation. Their foreign keys, which set only these columns to null,
    // are in a custom migration, because Drizzle cannot name the columns.
    conversationId: uuid("conversation_id"),
    messageId: uuid("message_id"),
    // The campaign that made it, the schedule's run, and the A/B variant it got.
    campaignId: uuid("campaign_id"),
    campaignRunId: uuid("campaign_run_id"),
    variant: text("variant"),
    // A campaign's send from code, which skips its audience whatever its trigger.
    fromCode: boolean("from_code").notNull().default(false),
    // When it became sent, for the workspace's gap between two campaign messages.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // When the contact first matched the campaign's goal within its time.
    goalReachedAt: timestamp("goal_reached_at", { withTimezone: true }),
    // When an `on_reply` message still unread goes in a conversation and out by email.
    emailIfUnreadAt: timestamp("email_if_unread_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "outbound_message_campaign_fk",
      columns: [table.workspaceId, table.campaignId],
      foreignColumns: [campaign.workspaceId, campaign.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "outbound_message_campaign_run_fk",
      columns: [table.workspaceId, table.campaignRunId],
      foreignColumns: [campaignRun.workspaceId, campaignRun.id],
    }).onDelete("cascade"),
    // A schedule's run reaches each contact once, even after a crash.
    unique("outbound_message_run_visitor_key").on(
      table.workspaceId,
      table.campaignRunId,
      table.visitorId,
    ),
    // A campaign's messages to one contact: its frequency, its exit and its goal. Whole, as the
    // campaign's foreign key needs it.
    index("outbound_message_campaign_idx").on(
      table.workspaceId,
      table.campaignId,
      table.visitorId,
      table.createdAt,
    ),
    // The workspace's gap between two campaign messages to one visitor.
    index("outbound_message_campaign_sent_idx")
      .on(table.workspaceId, table.visitorId, table.sentAt)
      .where(sql`${table.campaignId} is not null and ${table.sentAt} is not null`),
    check(
      "outbound_message_variant",
      sql`(${table.variant} is null) or (${table.campaignId} is not null)`,
    ),
    foreignKey({
      name: "outbound_message_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    // The purge deletes members and keys before the workspace row, so these go with them.
    foreignKey({
      name: "outbound_message_author_operator_fk",
      columns: [table.workspaceId, table.authorOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }).onDelete("cascade"),
    foreignKey({
      name: "outbound_message_author_api_key_fk",
      columns: [table.workspaceId, table.authorApiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "outbound_message_sender_fk",
      columns: [table.workspaceId, table.senderOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }).onDelete("cascade"),
    check(
      "outbound_message_one_author",
      sql`num_nonnulls(${table.authorOperatorId}, ${table.authorApiKeyId}) = 1`,
    ),
    check(
      "outbound_message_sender",
      sql`(${table.senderKind} = 'member') = (${table.senderOperatorId} is not null)`,
    ),
    enumCheck("outbound_message_sender_kind", table.senderKind, SENDER_KINDS),
    enumCheck("outbound_message_status", table.status, OUTBOUND_STATUSES),
    enumCheck("outbound_message_status_reason", table.statusReason, OUTBOUND_STATUS_REASONS),
    enumCheck("outbound_message_start_conversation", table.startConversation, START_CONVERSATION),
    enumCheck("outbound_message_show", table.show, OUTBOUND_SHOWS),
    enumCheck(
      "outbound_message_if_conversation_open",
      table.ifConversationOpen,
      IF_CONVERSATION_OPEN,
    ),
    check("outbound_message_via", sql`${table.via} = 'mcp'`),
    check(
      "outbound_message_body_length",
      sql`char_length(${table.body}) between 1 and ${sql.raw(String(MESSAGE_MAX))}`,
    ),
    unique("outbound_message_operator_client_key").on(
      table.workspaceId,
      table.authorOperatorId,
      table.clientId,
    ),
    unique("outbound_message_api_key_client_key").on(
      table.workspaceId,
      table.authorApiKeyId,
      table.clientId,
    ),
    // The list, newest first, and one visitor's.
    index("outbound_message_created_idx").on(table.workspaceId, table.createdAt, table.id),
    index("outbound_message_visitor_idx").on(
      table.workspaceId,
      table.visitorId,
      table.createdAt,
      table.id,
    ),
    // A visitor's waiting messages: the widget's fetch and the limit per visitor.
    index("outbound_message_waiting_idx")
      .on(table.workspaceId, table.visitorId)
      .where(
        sql`${table.status} in ('scheduled', 'sent', 'delivered', 'read') and ${table.conversationId} is null`,
      ),
    // The worker's due messages, across workspaces.
    index("outbound_message_due_idx").on(table.dueAt).where(sql`${table.dueAt} is not null`),
    // The worker's expiry, across workspaces. A read message never expires.
    index("outbound_message_expires_idx")
      .on(table.expiresAt)
      .where(
        sql`${table.status} in ('scheduled', 'sent', 'delivered') and ${table.conversationId} is null`,
      ),
    // The prune of old bodies, across workspaces.
    index("outbound_message_body_idx").on(table.createdAt).where(sql`${table.body} is not null`),
    // The list's filter by dedupe key.
    index("outbound_message_dedupe_key_idx")
      .on(table.workspaceId, table.dedupeKey)
      .where(sql`${table.dedupeKey} is not null`),
    // The unique key above already covers (workspace_id, author_api_key_id) on deletion.
    index("outbound_message_conversation_idx").on(table.workspaceId, table.conversationId),
    index("outbound_message_message_idx").on(table.workspaceId, table.messageId),
  ],
);

/** A business dedupe key, unique per visitor. A cancel deletes its row, and nothing prunes it. */
export const outboundDedupe = pgTable(
  "outbound_dedupe",
  {
    workspaceId: ownedByWorkspace(),
    visitorId: uuid("visitor_id").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    outboundMessageId: uuid("outbound_message_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.visitorId, table.dedupeKey] }),
    foreignKey({
      name: "outbound_dedupe_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "outbound_dedupe_outbound_message_fk",
      columns: [table.workspaceId, table.outboundMessageId],
      foreignColumns: [outboundMessage.workspaceId, outboundMessage.id],
    }).onDelete("cascade"),
    index("outbound_dedupe_outbound_message_idx").on(table.workspaceId, table.outboundMessageId),
  ],
);

/** Where a campaign stands. Only its own routes change it, never a save of its definition. */
export const CAMPAIGN_STATUSES = ["draft", "live", "paused", "ended"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/**
 * A saved rule that creates outbound messages: who, when, what, how it shows, and limits. The
 * definition is the JSON that the API and the editor share, checked by its schema on each save.
 * New messages carry the member or key that saved it last.
 */
export const campaign = pgTable(
  "campaign",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    status: text("status").$type<CampaignStatus>().notNull().default("draft"),
    definition: jsonb("definition").$type<CampaignDefinition>().notNull(),
    // One more on each save, so an editor can tell that someone else saved in between.
    version: integer("version").notNull().default(1),
    authorOperatorId: uuid("author_operator_id"),
    authorApiKeyId: uuid("author_api_key_id"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // When it last went live, and when it ended.
    liveAt: timestamp("live_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    unique("campaign_key_key").on(table.workspaceId, table.key),
    foreignKey({
      name: "campaign_author_operator_fk",
      columns: [table.workspaceId, table.authorOperatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_author_api_key_fk",
      columns: [table.workspaceId, table.authorApiKeyId],
      foreignColumns: [apiKey.workspaceId, apiKey.id],
    }).onDelete("cascade"),
    check(
      "campaign_one_author",
      sql`num_nonnulls(${table.authorOperatorId}, ${table.authorApiKeyId}) = 1`,
    ),
    enumCheck("campaign_status", table.status, CAMPAIGN_STATUSES),
    check("campaign_key_format", sql`${table.key} ~ '^[a-z0-9][a-z0-9_-]{0,63}$'`),
    check("campaign_name_length", sql`char_length(${table.name}) between 1 and 100`),
    // The live campaigns, which the triggers and the worker read.
    index("campaign_live_idx").on(table.workspaceId).where(sql`${table.status} = 'live'`),
    index("campaign_api_key_idx").on(table.workspaceId, table.authorApiKeyId),
  ],
);

/**
 * One pass of a campaign over its audience: a schedule's occurrence, or the daily pass of a match
 * campaign that emails. It goes in visitor ID order, and each batch commits its messages and its
 * cursor together, so a crash resumes with no double and no gap.
 */
export const campaignRun = pgTable(
  "campaign_run",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    campaignId: uuid("campaign_id").notNull(),
    // The time this run stands for: the schedule's occurrence, or the day of a daily pass.
    occurrence: timestamp("occurrence", { withTimezone: true }).notNull(),
    // The last visitor ID done, or null before the first batch.
    cursor: uuid("cursor"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "campaign_run_campaign_fk",
      columns: [table.workspaceId, table.campaignId],
      foreignColumns: [campaign.workspaceId, campaign.id],
    }).onDelete("cascade"),
    unique("campaign_run_occurrence_key").on(table.workspaceId, table.campaignId, table.occurrence),
    // The worker's unfinished runs, across workspaces.
    index("campaign_run_open_idx").on(table.createdAt).where(sql`${table.finishedAt} is null`),
  ],
);

/**
 * The contact fields that a campaign reads, so a change to a contact checks only the campaigns that
 * read a changed field. A save rewrites its rows.
 */
export const campaignTrigger = pgTable(
  "campaign_trigger",
  {
    workspaceId: ownedByWorkspace(),
    campaignId: uuid("campaign_id").notNull(),
    field: text("field").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.campaignId, table.field] }),
    foreignKey({
      name: "campaign_trigger_campaign_fk",
      columns: [table.workspaceId, table.campaignId],
      foreignColumns: [campaign.workspaceId, campaign.id],
    }).onDelete("cascade"),
    index("campaign_trigger_field_idx").on(table.workspaceId, table.field),
  ],
);

/**
 * A campaign's results for one day in UTC and one variant (empty without variants). It outlives the
 * pruning of message bodies. Test visitors are left out.
 */
export const campaignDay = pgTable(
  "campaign_day",
  {
    workspaceId: ownedByWorkspace(),
    campaignId: uuid("campaign_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    variant: text("variant").notNull().default(""),
    // Contacts it reached: a message made, or a place in the control group.
    entered: integer("entered").notNull().default(0),
    sent: integer("sent").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    read: integer("read").notNull().default(0),
    replied: integer("replied").notNull().default(0),
    dismissed: integer("dismissed").notNull().default(0),
    goalReached: integer("goal_reached").notNull().default(0),
    conversationsStarted: integer("conversations_started").notNull().default(0),
    // Clicks by button value.
    clicks: jsonb("clicks").$type<Record<string, number>>().notNull().default({}),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.campaignId, table.day, table.variant] }),
    foreignKey({
      name: "campaign_day_campaign_fk",
      columns: [table.workspaceId, table.campaignId],
      foreignColumns: [campaign.workspaceId, campaign.id],
    }).onDelete("cascade"),
  ],
);

/**
 * A fact that the customer's server tracked about a contact, such as `export.finished`: one row per
 * contact and name, with how often and when. Its properties are never stored.
 */
export const contactEvent = pgTable(
  "contact_event",
  {
    workspaceId: ownedByWorkspace(),
    visitorId: uuid("visitor_id").notNull(),
    name: text("name").notNull(),
    count: integer("count").notNull().default(0),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    // The IDs of the last few tracks, so a retry with the same ID counts once.
    recentIds: text("recent_ids").array().notNull().default(sql`'{}'::text[]`),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.visitorId, table.name] }),
    foreignKey({
      name: "contact_event_visitor_fk",
      columns: [table.workspaceId, table.visitorId],
      foreignColumns: [visitor.workspaceId, visitor.id],
    }).onDelete("cascade"),
  ],
);

export const IMPORT_STATUSES = ["running", "done", "failed", "cancelled"] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
/** Who wrote an imported message. A bot is the old tool's automation. */
export const IMPORTED_SIDES = ["visitor", "teammate", "bot"] as const;
export type ImportedSide = (typeof IMPORTED_SIDES)[number];

/**
 * One import from another tool. Its credential is sealed with AES-256-GCM and cleared when the job
 * ends. The worker finds running jobs through `import_jobs_due()`, which returns IDs only.
 */
export const importJob = pgTable(
  "import_job",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    // The tool, such as `crisp` or `csv`.
    source: text("source").notNull(),
    // The account in that tool, such as Crisp's website ID, which scopes every source ID.
    sourceAccount: text("source_account").notNull(),
    status: text("status").$type<ImportStatus>().notNull().default("running"),
    options: jsonb("options").$type<ImportOptions>().notNull(),
    secret: bytea("secret"),
    cursor: jsonb("cursor").$type<ImportCursor>().notNull().default(sql`'{}'::jsonb`),
    counts: jsonb("counts").$type<ImportCounts>().notNull().default(sql`'{}'::jsonb`),
    skipped: jsonb("skipped").$type<Skipped[]>().notNull().default(sql`'[]'::jsonb`),
    error: text("error"),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "import_job_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    enumCheck("import_job_status", table.status, IMPORT_STATUSES),
    check(
      "import_job_secret_while_running",
      sql`${table.status} = 'running' or ${table.secret} is null`,
    ),
    uniqueIndex("import_job_running_key")
      .on(table.workspaceId)
      .where(sql`${table.status} = 'running'`),
    index("import_job_list_idx").on(table.workspaceId, table.createdAt),
  ],
);

/** A record's identity in the old tool. */
const sourceIdentity = () => ({
  source: text("source").notNull(),
  sourceAccount: text("source_account").notNull(),
  sourceId: text("source_id").notNull(),
});

/** A person from the old tool. Operators find their history by email, or by a confirmed user ID. */
export const importedContact = pgTable(
  "imported_contact",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    ...sourceIdentity(),
    email: text("email"),
    name: text("name"),
    // The team's own user ID, set only when the team confirmed that the tool holds its app's IDs.
    appUserId: text("app_user_id"),
    attributes: jsonb("attributes")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    unique("imported_contact_source_key").on(
      table.workspaceId,
      table.source,
      table.sourceAccount,
      table.sourceId,
    ),
    index("imported_contact_created_idx").on(table.workspaceId, table.createdAt, table.id),
    // On the plain column, which holds lowercase: under row-level security Postgres cannot use an
    // index on lower(email), as that function is not leakproof.
    index("imported_contact_lowercase_email_idx").on(table.workspaceId, table.email),
    index("imported_contact_app_user_idx")
      .on(table.workspaceId, table.appUserId)
      .where(sql`${table.appUserId} is not null`),
    // Search finds a substring of an imported contact's name or email.
    index("imported_contact_search_trgm_idx").using(
      "gin",
      table.workspaceId,
      table.name.op("gin_trgm_ops"),
      table.email.op("gin_trgm_ops"),
    ),
  ],
);

export const importedConversation = pgTable(
  "imported_conversation",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    ...sourceIdentity(),
    // The person who started it. Null when the tool named nobody.
    contactId: uuid("contact_id"),
    subject: text("subject"),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "imported_conversation_contact_fk",
      columns: [table.workspaceId, table.contactId],
      foreignColumns: [importedContact.workspaceId, importedContact.id],
    }).onDelete("cascade"),
    unique("imported_conversation_source_key").on(
      table.workspaceId,
      table.source,
      table.sourceAccount,
      table.sourceId,
    ),
    index("imported_conversation_contact_idx").on(table.workspaceId, table.contactId),
    // Search reads the newest ones first.
    index("imported_conversation_started_idx").on(table.workspaceId, table.startedAt, table.id),
  ],
);

/**
 * The other people of a thread with several, such as an Intercom group conversation. Operators see
 * it from each of them.
 */
export const importedParticipant = pgTable(
  "imported_participant",
  {
    workspaceId: ownedByWorkspace(),
    conversationId: uuid("conversation_id").notNull(),
    contactId: uuid("contact_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.conversationId, table.contactId] }),
    foreignKey({
      name: "imported_participant_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [importedConversation.workspaceId, importedConversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "imported_participant_contact_fk",
      columns: [table.workspaceId, table.contactId],
      foreignColumns: [importedContact.workspaceId, importedContact.id],
    }).onDelete("cascade"),
    index("imported_participant_contact_idx").on(table.workspaceId, table.contactId),
  ],
);

export const importedMessage = pgTable(
  "imported_message",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    // sourceId includes the conversation's ID where message IDs are local to a conversation.
    ...sourceIdentity(),
    conversationId: uuid("conversation_id").notNull(),
    // Its order in the source, such as a timestamp in milliseconds. The thread sorts by it.
    position: bigint("position", { mode: "number" }).notNull(),
    side: text("side").$type<ImportedSide>().notNull(),
    // The name the old tool showed, kept even when no member matches.
    authorName: text("author_name"),
    // The member whose email matched the old teammate's, or null.
    operatorId: uuid("operator_id"),
    // Dinghy Markdown.
    body: text("body").notNull(),
    // Only the team saw it in the old tool.
    note: boolean("note").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "imported_message_conversation_fk",
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [importedConversation.workspaceId, importedConversation.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "imported_message_operator_fk",
      columns: [table.workspaceId, table.operatorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.operatorId],
    }),
    enumCheck("imported_message_side", table.side, IMPORTED_SIDES),
    unique("imported_message_source_key").on(
      table.workspaceId,
      table.source,
      table.sourceAccount,
      table.sourceId,
    ),
    index("imported_message_conversation_idx").on(
      table.workspaceId,
      table.conversationId,
      table.position,
    ),
    index("imported_message_workspace_body_trgm_idx").using(
      "gin",
      table.workspaceId,
      table.body.op("gin_trgm_ops"),
    ),
  ],
);

/** An imported message's image or file, stored like an attachment and counted in the same quota. */
export const importedFile = pgTable(
  "imported_file",
  {
    workspaceId: ownedByWorkspace(),
    id: id(),
    ...sourceIdentity(),
    messageId: uuid("message_id").notNull(),
    // The cleaned file name. An image has none.
    name: text("name"),
    contentType: text("content_type").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull(),
    // The import time, not the source's.
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      name: "imported_file_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [importedMessage.workspaceId, importedMessage.id],
    }).onDelete("cascade"),
    unique("imported_file_source_key").on(
      table.workspaceId,
      table.source,
      table.sourceAccount,
      table.sourceId,
    ),
    index("imported_file_message_idx").on(table.workspaceId, table.messageId),
    index("imported_file_bytes_idx").on(table.workspaceId, table.byteSize),
    index("imported_file_created_idx").on(table.createdAt),
  ],
);

/**
 * An object an import stores before the page that uses it commits. The row comes first, so a worker
 * that stops between the upload and the commit leaves a key that the job's next page, the worker's
 * sweep of ended jobs (`import_staged_ended()`), retention or the workspace's purge can delete.
 */
export const importStagedFile = pgTable(
  "import_staged_file",
  {
    workspaceId: ownedByWorkspace(),
    storageKey: text("storage_key").notNull(),
    jobId: uuid("job_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.storageKey] }),
    index("import_staged_file_job_idx").on(table.workspaceId, table.jobId),
    index("import_staged_file_created_idx").on(table.createdAt),
  ],
);

// Cloud only. Totals at the last successful sample of a UTC day. No workspace identifiers.
export const cloudDay = pgTable("cloud_day", {
  day: date("day").primaryKey(),
  sampledAt: timestamp("sampled_at", { withTimezone: true }).notNull(),
  subscriptions: integer("subscriptions").notNull(),
  listUsd: integer("list_usd").notNull(),
  atRiskUsd: integer("at_risk_usd").notNull(),
  endingUsd: integer("ending_usd").notNull(),
  installed: integer("installed").notNull(),
  chatting: integer("chatting").notNull(),
  replying: integer("replying").notNull(),
  chats: integer("chats").notNull(),
  waiting: integer("waiting").notNull(),
  lostWidgets: integer("lost_widgets").notNull(),
});

/** One installation. Only the first workspace can share its activity or change the choice. */
export const telemetry = pgTable(
  "telemetry",
  {
    workspaceId: ownedByWorkspace().primaryKey(),
    installationId: uuid("installation_id").notNull().defaultRandom(),
    enabled: boolean("enabled").notNull().default(false),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => [uniqueIndex("telemetry_one_installation").on(sql`(true)`)],
);

/** Cloud only. One report per installation per UTC day. */
export const installationReport = pgTable(
  "installation_report",
  {
    day: date("day").notNull().default(sql`(now() at time zone 'UTC')::date`),
    installationId: uuid("installation_id").notNull(),
    usage: jsonb("usage").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.installationId] })],
);
