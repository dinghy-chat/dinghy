// What the public demo's settings show: a workspace that uses each feature.
import { DEFAULT_HELP_DESIGN } from "../../../packages/widget/src/help-design.ts";
import { WIDGET_DEFAULTS } from "../../../packages/widget/src/shared.ts";
import { DAY_MS } from "../../server/src/demo-data.ts";
import * as harbor from "../../server/src/demo-harbor.ts";
import type {
  ApiKey,
  Article,
  AuditEntry,
  Automations,
  BlockedVisitor,
  BusinessHoursSettings,
  HelpCategory,
  HelpCenterOverview,
  ImportedContact,
  ImportedConversation,
  ImportedMessage,
  ImportJob,
  ListedWebhook,
  OperatorAppearance,
  PendingInvite,
  SenderAddress,
  SuggestedReply,
  WebhookDelivery,
} from "./api.ts";
import { FILES } from "./demo-chats.ts";
import {
  BOT,
  DRAFTER,
  iso,
  labels,
  me,
  member,
  members,
  newId,
  threads,
  WORKSPACE_ID,
} from "./demo-story.ts";

const NOW = Date.now();
const ago = (days: number) => iso(NOW - days * DAY_MS);
export const LOGO_URL = `${FILES}logo.webp`;

const WORKDAY: [string, string][] = [["08:00", "18:00"]];
const year = new Date(NOW).getFullYear();
export const businessHours: BusinessHoursSettings = {
  enabled: true,
  timeZone: "America/Los_Angeles",
  week: {
    mon: WORKDAY,
    tue: WORKDAY,
    wed: WORKDAY,
    thu: WORKDAY,
    fri: WORKDAY,
    sat: [["09:00", "13:00"]],
    sun: [],
  },
  holidays: [`${year}-12-25`, `${year + 1}-01-01`, `${year + 1}-07-04`],
};

const faces = [...members.values()].map(({ id, name, pictureUrl }) => ({ id, name, pictureUrl }));
export const appearance: OperatorAppearance = {
  ...WIDGET_DEFAULTS,
  title: harbor.WORKSPACE_NAME,
  greeting: "Hi! Ask us about coffee, your order or wholesale. We usually reply in a few minutes.",
  away: "We're closed right now. Leave a message and we'll answer by email.",
  primary: "#024b4d",
  accent: "#c2571a",
  rating: true,
  headerFaces: "chosen",
  headerMembers: faces.slice(0, 3).map((one) => one.id),
  logoUrl: LOGO_URL,
  team: faces.slice(0, 3),
  faces: faces.slice(0, 3),
  hours: businessHours,
  hasArticles: true,
};

const HELP_URL = `https://help.${new URL(harbor.SITE).hostname.replace(/^www\./, "")}`;
const category = (name: string, description: string): HelpCategory => ({
  id: newId(),
  locale: "en",
  groupId: newId(),
  parentId: null,
  name,
  description,
  url: HELP_URL,
});
const orders = category("Orders and delivery", "Delivery times, tracking and damaged parcels.");
const coffee = category("Coffee and subscriptions", "Grind sizes, subscriptions and wholesale.");
export const helpCenter: HelpCenterOverview = {
  center: {
    name: harbor.WORKSPACE_NAME,
    slug: "harbor-house",
    isPublic: true,
    isIndexed: true,
    defaultLocale: "en",
    url: HELP_URL,
    defaultUrl: "https://harbor-house.dinghy.help",
    domain: {
      hostname: new URL(HELP_URL).hostname,
      isVerified: true,
      records: [
        { type: "TXT", name: `_dinghy.${new URL(HELP_URL).hostname}`, value: "dinghy-demo" },
        { type: "CNAME", name: new URL(HELP_URL).hostname, value: "dinghy-demo.dinghy.help" },
      ],
    },
    folderUrl: null,
    formerOrigin: null,
    design: {
      ...DEFAULT_HELP_DESIGN,
      icons: { [orders.groupId]: "truck", [coffee.groupId]: "coffee" },
    },
    headerImageUrl: null,
  },
  suggested: {
    slug: "harbor-house",
    name: harbor.WORKSPACE_NAME,
    url: "https://harbor-house.dinghy.help",
    defaultLocale: "en",
  },
  categories: [orders, coffee],
  oldPages: 0,
};
/** The searches of its readers that found nothing. */
export const helpSearches = [
  { query: "decaf", locale: "en", times: 9, lastAt: ago(1) },
  { query: "gift card", locale: "en", times: 6, lastAt: ago(3) },
  { query: "invoice", locale: "en", times: 4, lastAt: ago(8) },
];

const inEnglish = { locale: "en", description: "" };
export const articles: Article[] = [
  {
    title: "How long does delivery take?",
    body: "We roast on Mondays and Thursdays and ship within 1 business day.\n\n- **US:** 2 to 4 days\n- **Canada:** 4 to 7 days\n- **UK, EU and Australia:** 5 to 10 days\n\nYou get a tracking link by email when your parcel leaves.",
    days: 12,
    category: orders,
    helped: 41,
    notHelped: 3,
  },
  {
    title: "Pause, skip or change your subscription",
    body: "Go to **Account**, then **Subscription**.\n\n1. **Skip next bag** moves your next delivery to the one after.\n2. **Pause** stops it for 1 to 8 weeks.\n3. **Change coffee** applies from your next bag.\n\nYou pay nothing while it's paused.",
    days: 30,
    category: coffee,
    helped: 33,
    notHelped: 4,
  },
  {
    title: "Which grind size do I need?",
    body: "- **Espresso:** fine\n- **Moka pot:** fine, a little coarser than espresso\n- **V60 and pour-over:** medium-fine, like table salt\n- **French press:** coarse, like sea salt\n\nIf it tastes sour, go finer. If it tastes bitter, go coarser.",
    days: 41,
    category: coffee,
    helped: 27,
    notHelped: 2,
  },
  {
    title: "Wholesale: prices and minimum order",
    body: "Wholesale starts at 10 kg a month. Harbor House Espresso is $18.50 per kg, or $16.00 per kg from 20 kg.\n\nShipping is free. You can change the amount each month.",
    days: 55,
    category: coffee,
    helped: 8,
    notHelped: 0,
  },
  {
    title: "My parcel arrived damaged",
    body: "Send us a photo of the box in the chat. We ship a new bag with the next roast, and you keep the old one.",
    days: 58,
    category: orders,
    helped: 12,
    notHelped: 1,
  },
].map(({ title, body, days, category: { id: categoryId }, helped, notHelped }) => ({
  ...inEnglish,
  id: newId(),
  groupId: newId(),
  categoryId,
  title,
  body,
  url: HELP_URL,
  helped,
  notHelped,
  publishedAt: ago(days),
  updatedAt: ago(days / 2),
}));
articles.push({
  ...inEnglish,
  id: newId(),
  groupId: newId(),
  categoryId: null,
  url: null,
  helped: 0,
  notHelped: 0,
  title: "Coffee gifts for your team",
  body: "We pack 10 or more gift boxes with a card from you.",
  publishedAt: null,
  updatedAt: ago(1),
});

const labelId = (name: keyof typeof harbor.LABELS) =>
  labels.find((one) => one.name === name)?.id ?? "";
export const automations: Automations = {
  assignInTurn: true,
  waitAlertMinutes: 15,
  pageLabels: [
    { page: "/wholesale*", labelId: labelId("Wholesale") },
    { page: "/account/orders*", labelId: labelId("Order") },
    { page: "/account/subscription*", labelId: labelId("Subscription") },
  ],
};

export const invites: PendingInvite[] = [
  {
    id: newId(),
    email: "mateo@harborcoffee.example",
    role: "member",
    expiresAt: iso(NOW + 5 * DAY_MS),
  },
];

export const blockedVisitors: BlockedVisitor[] = [
  { id: newId(), email: "deals@seo-rank-boost.example", userId: null, name: "SEO Boost", days: 9 },
  { id: newId(), email: null, userId: null, name: null, days: 33 },
].map(({ days, ...one }) => ({ ...one, blockedAt: ago(days) }));

export const apiKeys: ApiKey[] = [
  {
    ...DRAFTER,
    level: "conversations",
    source: "oauth",
    replyMode: "draft",
    rewritesDrafts: false,
    permissions: [],
    client: { kind: "cimd", host: "claude.ai", local: false },
    createdByName: me.name,
    createdAt: ago(21),
    lastUsedAt: iso(NOW - 4 * 60_000),
  },
  {
    ...BOT,
    level: "conversations",
    source: "static",
    replyMode: "send",
    rewritesDrafts: false,
    permissions: [],
    client: null,
    createdByName: member("kenji").name,
    createdAt: ago(48),
    lastUsedAt: iso(NOW - 37 * 60_000),
  },
  {
    id: newId(),
    name: "Shop orders",
    level: "setup",
    source: "static",
    replyMode: "send",
    rewritesDrafts: false,
    permissions: ["send_as_member"],
    client: null,
    createdByName: member("kenji").name,
    createdAt: ago(70),
    lastUsedAt: iso(NOW - 11 * 60_000),
  },
];

const delivery = (minutes: number, type: string): WebhookDelivery => ({
  id: newId(),
  eventId: newId(),
  type,
  status: "sent",
  attempts: 1,
  lastStatus: 200,
  lastError: null,
  responseExcerpt: null,
  replayOf: null,
  replayedAt: null,
  createdAt: iso(NOW - minutes * 60_000),
  finishedAt: iso(NOW - minutes * 60_000 + 400),
});
export const deliveries: WebhookDelivery[] = [
  delivery(2, "message.created"),
  delivery(9, "conversation.created"),
  delivery(75, "conversation.closed"),
  delivery(96, "conversation.created"),
];
export const webhooks: ListedWebhook[] = [
  {
    id: newId(),
    url: "https://harborcoffee.example/hooks/dinghy",
    events: ["conversation.created", "message.created", "conversation.closed"],
    enabled: true,
    createdBy: { kind: "operator", name: member("kenji").name },
    createdAt: ago(48),
    latestDelivery: { status: "sent", at: iso(NOW - 2 * 60_000), lastStatus: 200 },
  },
];

const change = (
  days: number,
  by: Parameters<typeof member>[0],
  event: AuditEntry["event"],
  target: string | null,
  detail: string | null = null,
): AuditEntry => ({
  id: newId(),
  event,
  createdAt: ago(days),
  actor: { kind: "operator", name: member(by).name },
  target,
  detail,
});
export const history: AuditEntry[] = [
  change(2, "nora", "invite.created", "mateo@harborcoffee.example", "member"),
  change(21, "nora", "api_key.created", DRAFTER.name, "conversations"),
  change(34, "kenji", "origins.changed", null, harbor.SITE),
  change(48, "kenji", "webhook.created", "harborcoffee.example"),
  change(48, "kenji", "api_key.created", BOT.name, "conversations"),
  change(62, "nora", "email_inbox.created", null),
  change(70, "kenji", "api_key.created", "Shop orders", "setup"),
  change(80, "nora", "member.role_changed", member("kenji").name, "admin"),
  change(83, "lucia", "member.joined", member("lucia").name, "member"),
  change(84, "amara", "member.joined", member("amara").name, "member"),
  change(85, "kenji", "member.joined", member("kenji").name, "member"),
  change(86, "nora", "workspace.renamed", harbor.WORKSPACE_NAME),
];

/** The address has the server's own form: the workspace, then a random part. */
export const inboxAddress = `reply+${WORKSPACE_ID.replaceAll("-", "")}.7k2m9x4q1w8e3r6t5y0u2i4o7@in.harborcoffee.example`;

export const senderAddress: SenderAddress = {
  isAvailable: true,
  isRestricted: false,
  sender: {
    address: "support@chat.harborcoffee.example",
    name: harbor.WORKSPACE_NAME,
    status: "ready",
    records: [
      {
        type: "TXT",
        host: "shipmail._domainkey.chat.harborcoffee.example",
        value: "v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC7",
        priority: null,
        isFound: true,
      },
      {
        type: "MX",
        host: "bounce.chat.harborcoffee.example",
        value: "feedback-smtp.eu-central-1.amazonses.com",
        priority: 10,
        isFound: true,
      },
      {
        type: "TXT",
        host: "bounce.chat.harborcoffee.example",
        value: "v=spf1 include:amazonses.com -all",
        priority: null,
        isFound: true,
      },
    ],
  },
};

export const imports: ImportJob[] = [
  {
    id: newId(),
    source: "crisp",
    status: "done",
    bring: ["contacts", "conversations", "savedReplies", "labels"],
    appUserIdsConfirmed: true,
    counts: {
      contacts: 1_284,
      conversations: 2_916,
      messages: 17_403,
      files: 388,
      savedReplies: 5,
      labels: 4,
    },
    skipped: [{ name: "refund", reason: "shortcut_taken" }],
    error: null,
    retryAt: null,
    createdAt: ago(85),
    finishedAt: iso(NOW - 85 * DAY_MS + 11 * 60_000),
  },
];

interface Imported {
  contact: ImportedContact;
  conversations: { conversation: ImportedConversation; messages: ImportedMessage[] }[];
}
const imported = (
  name: string,
  email: string,
  appUserId: string | null,
  days: number,
  subject: string,
  lines: [side: "visitor" | "teammate", body: string][],
): Imported => {
  const startedAt = NOW - days * DAY_MS;
  return {
    contact: {
      id: newId(),
      source: "crisp",
      name,
      email,
      appUserId,
      attributes: { segment: "customer" },
      createdAt: iso(startedAt),
    },
    conversations: [
      {
        conversation: {
          id: newId(),
          source: "crisp",
          subject,
          labels: ["order"],
          startedAt: iso(startedAt),
          endedAt: iso(startedAt + lines.length * 240_000),
          messageCount: lines.length,
          preview: lines[0]?.[1] ?? null,
          contactName: name,
          contactEmail: email,
        },
        messages: lines.map(([side, body], index) => ({
          id: newId(),
          side,
          authorName: side === "teammate" ? me.name : name,
          operatorId: side === "teammate" ? me.id : null,
          body,
          note: false,
          createdAt: iso(startedAt + index * 240_000),
          files: [],
        })),
      },
    ],
  };
};
export const importedPeople: Imported[] = [
  imported("Rosa Delgado", "rosa@bluedoorcafe.example", "c_2210", 270, "Wholesale", [
    ["visitor", "Hi, do you sell to cafés?"],
    ["teammate", "We do! Wholesale starts at 10 kg a month. Shall I send you a sample?"],
    ["visitor", "Yes please, of your espresso"],
  ]),
  imported("Oliver Bennett", "oliver@bennett.example", "c_0388", 310, "Grinder", [
    ["visitor", "Which hand grinder do you recommend for filter coffee?"],
    ["teammate", "The one in our shop is good for filter. It has 24 steps."],
  ]),
  imported("Wendy Clarke", "wendy@clarkeandco.example", null, 120, "Gift box", [
    ["visitor", "Can you put 2 different coffees in 1 gift box?"],
    ["teammate", "Yes, choose Mixed box and pick both."],
    ["visitor", "Lovely, thank you"],
  ]),
  imported("Matteo Greco", "matteo.greco@portanova.example", null, 134, "Delivery", [
    ["visitor", "Do you deliver to Italy?"],
    ["teammate", "We do, it takes 5 to 10 days."],
  ]),
  imported("Hana Suzuki", "hana.suzuki@aozora.example", null, 151, "Roast date", [
    ["visitor", "Where can I see the roast date?"],
    ["teammate", "It's printed on the back of the bag, under the seal."],
  ]),
  imported("Paul Neumann", "paul@neumann-foto.example", null, 166, "Invoice", [
    ["visitor", "I need an invoice with my company name on it"],
    ["teammate", "Sure, send me the name and I'll update it."],
  ]),
];

const threadOf = (userId: string) =>
  threads.find((one) => one.person.visitor.userId === userId && one.row.status === "open")?.row.id;
/** The replies that Claude wrote and nobody sent yet. */
export const drafts: SuggestedReply[] = [
  {
    conversationId: threadOf("c_1209"),
    body: "Hi Liam, yes you can! Go to **Account → Subscription**, select **Pause** and choose 3 weeks. Nothing ships and nothing is charged until it starts again. Have a good trip!",
  },
  {
    conversationId: threadOf("c_1702"),
    body: "Ciao Elena! For a moka pot, choose **Moka** under Grind. It's fine, but a little coarser than espresso. Fill the basket without pressing the coffee down.",
  },
].flatMap(({ conversationId, body }) =>
  conversationId === undefined
    ? []
    : [
        {
          id: newId(),
          conversationId,
          apiKeyId: DRAFTER.id,
          authorName: DRAFTER.name,
          body,
          status: "open" as const,
          createdAt: iso(NOW - 4 * 60_000),
          canAskToChange: false,
          changeRequest: null,
        },
      ],
);
