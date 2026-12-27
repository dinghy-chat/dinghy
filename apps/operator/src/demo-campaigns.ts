// Harbor Coffee's campaigns in the public demo, with results that add up.
import {
  addCounts,
  CAMPAIGN_COUNTS,
  type Counts,
  emptyCounts,
} from "../../server/src/campaign-parts.ts";
import { DAY_MS } from "../../server/src/demo-data.ts";
import type { Campaign, CampaignDefinition, CampaignResults, OutboundMessage } from "./api.ts";
import { AVA } from "./demo-chats.ts";
import { iso, me, member, newId, people, threads } from "./demo-story.ts";

const NOW = Date.now();
const dayOf = (at: number) => iso(at).slice(0, 10);
const SHOP_ZONE = "America/Los_Angeles";

type Parts = Pick<CampaignDefinition, "key" | "name" | "trigger" | "message"> &
  Partial<CampaignDefinition>;
const define = (parts: Parts): CampaignDefinition => ({
  presentation: { startConversation: "on_reply", show: "preview", ifConversationOpen: "skip" },
  delivery: { sendEmail: false },
  ...parts,
  rules: { frequency: "once", businessHours: false, endsAt: null, ...parts.rules },
});

interface Sent {
  /** The days it has run, and the messages of one of them. */
  days: number;
  perDay: number;
  /** Shares of the messages sent. */
  read: number;
  replied: number;
  goal?: number;
  /** Shares of the replies, by the button's value. */
  clicks?: Record<string, number>;
}
interface Story {
  definition: CampaignDefinition;
  status: Campaign["status"];
  savedBy: "nora" | "kenji";
  /** Days since it was made, and since it ended. */
  made: number;
  ended?: number;
  sent?: Sent;
  waitingNow?: number;
}

const STORIES: Story[] = [
  {
    status: "live",
    savedBy: "nora",
    made: 64,
    waitingNow: 3,
    sent: { days: 30, perDay: 3, read: 0.82, replied: 0.31, goal: 0.24 },
    definition: define({
      key: "first-order-check-in",
      name: "Check in after the first order",
      trigger: { type: "event", name: "order.delivered", delay: "2d" },
      audience: { field: "attributes.orders", op: "eq", value: 1 },
      message: {
        sender: { operatorId: me.id },
        body: 'Hi {{ firstName | default: "there" }}, how was your first bag? If it tastes sour or bitter, tell me how you brew it and I\'ll help.',
      },
      delivery: { sendEmail: false, emailIfUnread: "1d" },
      rules: {
        frequency: "once",
        businessHours: true,
        endsAt: null,
        goal: { field: "attributes.orders", op: "gte", value: 2, within: "30d" },
      },
      variants: [
        { key: "brew-help", weight: 50 },
        {
          key: "short",
          weight: 50,
          message: {
            sender: { operatorId: me.id },
            body: "How was your first bag? Reply here, I read every answer.",
          },
        },
      ],
    }),
  },
  {
    status: "live",
    savedBy: "kenji",
    made: 41,
    sent: {
      days: 30,
      perDay: 6,
      read: 0.64,
      replied: 0.18,
      clicks: { "send-prices": 0.7, samples: 0.3 },
    },
    definition: define({
      key: "wholesale-help",
      name: "Help on the wholesale page",
      trigger: { type: "page", url: "/wholesale*", seconds: 40 },
      message: {
        sender: { operatorId: member("kenji").id },
        body: "Looking for coffee for your café or office? I can send you our prices or a few samples.",
        buttons: [
          { label: "Send me the prices", value: "send-prices" },
          { label: "I'd like samples", value: "samples" },
        ],
      },
      rules: { frequency: { every: "30d" }, businessHours: true, endsAt: null },
    }),
  },
  {
    status: "live",
    savedBy: "nora",
    made: 6,
    waitingNow: 12,
    sent: {
      days: 6,
      perDay: 38,
      read: 0.71,
      replied: 0.27,
      goal: 0.21,
      clicks: { yes: 0.78, no: 0.22 },
    },
    definition: define({
      key: "holiday-blend",
      name: "The Holiday Blend is back",
      trigger: {
        type: "schedule",
        repeat: "daily",
        time: "10:00",
        startDate: dayOf(NOW - 6 * DAY_MS),
        timeZone: SHOP_ZONE,
      },
      audience: { field: "attributes.plan", op: "eq", value: "Subscriber" },
      message: {
        sender: { operatorId: me.id },
        body: 'Hi {{ firstName | default: "there" }}, the Holiday Blend is back for a few weeks. Shall I add a bag to your next delivery?',
        buttons: [
          { label: "Yes, add one", value: "yes" },
          { label: "Not this time", dismiss: true, value: "no" },
        ],
      },
      rules: {
        frequency: "once",
        businessHours: false,
        endsAt: iso(NOW + 14 * DAY_MS),
        goal: { field: "events.holiday_blend.added.count", op: "gte", value: 1, within: "7d" },
      },
    }),
  },
  {
    status: "paused",
    savedBy: "nora",
    made: 88,
    sent: { days: 20, perDay: 2, read: 0.58, replied: 0.22, goal: 0.35 },
    definition: define({
      key: "paused-subscription",
      name: "Subscription paused for 6 weeks",
      trigger: { type: "match", delay: "42d" },
      audience: { field: "attributes.subscriptionStatus", op: "eq", value: "paused" },
      message: {
        sender: "team",
        body: "Your subscription has been paused for 6 weeks. Do you want to start it again, or change the coffee first?",
      },
      delivery: { sendEmail: true },
      rules: {
        frequency: { every: "90d" },
        businessHours: false,
        endsAt: null,
        goal: { field: "attributes.subscriptionStatus", op: "eq", value: "active", within: "14d" },
      },
    }),
  },
  {
    status: "ended",
    savedBy: "kenji",
    made: 52,
    ended: 45,
    sent: { days: 1, perDay: 214, read: 0.76, replied: 0.12, clicks: { grinder: 1 } },
    definition: define({
      key: "new-grinder",
      name: "New hand grinder in the shop",
      trigger: {
        type: "schedule",
        repeat: "once",
        time: "10:00",
        startDate: dayOf(NOW - 46 * DAY_MS),
        timeZone: SHOP_ZONE,
      },
      message: {
        sender: "team",
        body: "Our new hand grinder is in the shop. It grinds for espresso, moka pot and filter.",
        buttons: [
          { label: "See the grinder", url: "https://harborcoffee.example/shop", value: "grinder" },
        ],
      },
      presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    }),
  },
  {
    status: "draft",
    savedBy: "nora",
    made: 1,
    definition: define({
      key: "tasting-box",
      name: "Tasting box for new subscribers",
      trigger: { type: "match", delay: "7d" },
      audience: {
        all: [
          { field: "attributes.plan", op: "eq", value: "Subscriber" },
          { field: "attributes.orders", op: "lte", value: 3 },
        ],
      },
      message: {
        sender: { operatorId: me.id },
        body: "Not sure which coffee you like best? We made a box with 4 small bags. Want one with your next delivery?",
        buttons: [
          { label: "Yes, please", value: "yes" },
          { label: "No, thanks", dismiss: true, value: "no" },
        ],
      },
    }),
  },
];

/** One day of one variant, a little different each day. */
function countsOn(sent: Sent, day: number, share: number, lift: number): Counts {
  const wave = 1 + 0.35 * Math.sin(day * 1.7);
  const count = Math.max(1, Math.round(sent.perDay * share * wave));
  const part = (one: number) => Math.min(count, Math.round(count * one * lift));
  const replied = part(sent.replied);
  return {
    ...emptyCounts(),
    entered: count,
    sent: count,
    delivered: count,
    read: Math.max(replied, part(sent.read)),
    replied,
    dismissed: part(sent.clicks?.no === undefined ? 0 : 0.08),
    goalReached: part(sent.goal ?? 0),
    conversationsStarted: replied,
    clicks: Object.fromEntries(
      Object.entries(sent.clicks ?? {}).map(([value, one]) => [value, Math.round(replied * one)]),
    ),
  };
}

const made = STORIES.map((story) => {
  const { definition, sent, ended = 0 } = story;
  const variants = definition.variants?.map((one) => one.key) ?? [null];
  const days = Array.from({ length: sent?.days ?? 0 }, (_, day) =>
    variants.map((variant, index) => ({
      day: dayOf(NOW - (ended + day) * DAY_MS),
      variant,
      // The first variant does a little better, so the A/B test has a winner.
      ...countsOn(sent as Sent, day, 1 / variants.length, index === 0 ? 1.1 : 0.85),
    })),
  ).flat();
  const sum = (rows: Counts[]) => rows.reduce(addCounts, emptyCounts());
  const results: CampaignResults = {
    waitingNow: story.waitingNow ?? 0,
    days,
    variants: variants.map((variant) => ({
      variant,
      ...sum(days.filter((one) => one.variant === variant)),
    })),
  };
  const createdAt = iso(NOW - story.made * DAY_MS);
  const campaign: Campaign = {
    id: newId(),
    status: story.status,
    version: 1,
    savedByName: member(story.savedBy).name,
    definition,
    totals: sum(days),
    createdAt,
    updatedAt: createdAt,
    liveAt: story.status === "draft" ? null : createdAt,
    endedAt: story.ended === undefined ? null : iso(NOW - story.ended * DAY_MS),
  };
  return { campaign, results };
});

export const campaigns = made.map((one) => one.campaign);
export const campaignResults = (id: string) => made.find((one) => one.campaign.id === id)?.results;
export const sentLastWeek = made
  .flatMap((one) => one.results.days)
  .filter((one) => one.day > dayOf(NOW - 7 * DAY_MS))
  .reduce((sum, one) => sum + one[CAMPAIGN_COUNTS[1]], 0);

/** Who got which campaign, by user ID, with what became of the message and when. */
const RECEIVED: [
  userId: string,
  key: string,
  status: "replied" | "read" | "delivered" | "dismissed",
  hours: number,
][] = [
  ["c_1955", "holiday-blend", "replied", 2.7],
  ["c_1209", "holiday-blend", "read", 26],
  ["c_1873", "holiday-blend", "read", 51],
  ["c_0388", "holiday-blend", "dismissed", 75],
  ["c_1366", "holiday-blend", "read", 50],
  ["c_1702", "holiday-blend", "delivered", 3],
  ["c_1457", "holiday-blend", "delivered", 27],
  ["c_2210", "new-grinder", "read", 46 * 24],
  ["c_0934", "new-grinder", "read", 46 * 24],
  ["c_1544", "new-grinder", "replied", 46 * 24],
  ["c_2077", "first-order-check-in", "replied", 19 * 24],
  ["c_2405", "wholesale-help", "read", 8 * 24],
];

/** The messages the team sent to one contact, newest first. */
export function outboundTo(visitorId: string): OutboundMessage[] {
  const person = people.find((one) => one.visitor.id === visitorId);
  return RECEIVED.filter(([userId]) => userId === person?.visitor.userId).flatMap(
    ([userId, key, status, hours]) => {
      const campaign = campaigns.find((one) => one.definition.key === key);
      if (campaign === undefined) return [];
      const at = iso(NOW - hours * 3_600_000);
      const name = person?.visitor.name?.split(" ")[0] ?? "there";
      const thread = userId === AVA.contact?.userId ? startedThread : undefined;
      return {
        id: newId(),
        status,
        statusReason: null,
        visitorId,
        body: campaign.definition.message.body.replace(/\{\{.*?\}\}/, name),
        sender: null,
        author: { kind: "operator", id: me.id, name: campaign.savedByName ?? me.name, via: null },
        conversationId: thread?.row.id ?? null,
        sendAt: at,
        readAt: status === "delivered" ? null : at,
        repliedAt: status === "replied" ? at : null,
        dismissedAt: status === "dismissed" ? at : null,
        cancelledAt: null,
        createdAt: at,
      };
    },
  );
}
const startedThread = threads.find((one) => one.row.startedBy === "team");
