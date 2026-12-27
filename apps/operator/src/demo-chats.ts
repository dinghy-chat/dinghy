// What the public demo adds to Harbor Coffee's story: longer chats with screenshots and files, and
// what the shop knows about its customers. The seed and the store screenshots keep the short story of
// demo-harbor.ts.
import type { Rating } from "../../../packages/widget/src/shared.ts";
import {
  CHICAGO,
  type ConversationSeed,
  DENVER,
  DUBLIN,
  daysAgo,
  LONDON,
  MADRID,
  MILAN,
  MINUTE_MS,
  minutesAgo,
  NY,
  PARIS,
  routineHistory,
  SAO_PAULO,
  SF,
  STOCKHOLM,
  SYDNEY,
  TOKYO,
  type VisitorSeed,
  visitor,
} from "../../server/src/demo-data.ts";
import * as harbor from "../../server/src/demo-harbor.ts";
import type { FileAttachment, Message } from "./api.ts";

type TeamKey = keyof typeof harbor.TEAM;
type LabelName = keyof typeof harbor.LABELS;
type Author = "visitor" | "bot" | TeamKey;
type Picture = Extract<Message["attachment"], { width: number }>;

/** Where build.ts puts demo-files/. */
export const FILES = "/assets/demo/";
const picture = (name: string, width: number, height: number): Picture => ({
  type: "image",
  url: `${FILES}${name}.webp`,
  width,
  height,
});
const PICTURES = {
  tracking: picture("order-tracking", 780, 1400),
  checkout: picture("checkout-error", 1400, 886),
  pause: picture("pause-button", 1300, 786),
  parcel: picture("damaged-parcel", 1000, 750),
  handle: picture("loose-handle", 1000, 750),
  flatWhite: picture("flat-white", 1000, 750),
};
const file = (name: string, size: number): FileAttachment => ({
  type: "file",
  url: `${FILES}${name}`,
  name,
  size,
});
const PRICE_LIST = file("wholesale-prices.pdf", 20_657);
const INVOICE = file("invoice-HC-1987.pdf", 20_777);

/** One line of a chat, `gap` minutes after the line before it. */
export interface ChatLine {
  by: Author;
  gap: number;
  kind: Message["kind"];
  body: string | null;
  attachment?: Picture | FileAttachment;
  rating?: Rating;
  mentions?: TeamKey[];
  /** A bot's note that hands the chat to a teammate. */
  handoffTo?: TeamKey;
  isByEmail?: true;
  /** The label of the campaign button that the visitor chose. */
  button?: string;
  isCampaign?: true;
}
export interface Chat {
  visitor: VisitorSeed;
  status: ConversationSeed["status"];
  labels: string[];
  /** Each visit to the chat, oldest first. One after a close opens the chat again. */
  parts: { at: Date; lines: ChatLine[] }[];
  /** Who has it, when that is not the first teammate who answered. */
  assignee?: TeamKey;
}

type Extra = Partial<Omit<ChatLine, "by" | "body" | "gap">>;
const says = (by: Author, body: string, gap = 2, extra: Extra = {}): ChatLine => ({
  by,
  gap,
  kind: "text",
  body,
  ...extra,
});
const shows = (by: Author, attachment: Picture, gap = 1): ChatLine => ({
  by,
  gap,
  kind: "image",
  body: null,
  attachment,
});
const sends = (by: Author, attachment: FileAttachment, gap = 1): ChatLine => ({
  by,
  gap,
  kind: "file",
  body: null,
  attachment,
});
const notes = (by: Author, body: string, gap: number, extra: Extra = {}): ChatLine =>
  says(by, body, gap, { kind: "note", ...extra });
const closes = (by: TeamKey, rating?: Rating, gap = 15): ChatLine => ({
  by,
  gap,
  kind: "closed",
  body: null,
  ...(rating && { rating }),
});

const known = new Map(
  [...harbor.CONVERSATIONS.map((one) => one.visitor), ...harbor.QUIET_CONTACTS].flatMap((one) =>
    one.contact ? [[one.contact.userId, one] as const] : [],
  ),
);
function customer(userId: string): VisitorSeed {
  const found = known.get(userId);
  if (found === undefined) throw new Error(`No customer ${userId} in the demo`);
  return found;
}

const ELENA = visitor(...MILAN, "Safari on iPhone", ["/account/orders", "/brew-guides/moka-pot"], {
  userId: "c_1702",
  name: "Elena Rossi",
  email: "elena.rossi@limonaia.example",
  plan: "Subscriber",
});
const TOM = visitor(...LONDON, "Chrome on Windows", ["/shop", "/subscriptions", "/checkout"], {
  userId: "c_2318",
  name: "Tom Fletcher",
  email: "tom@fletcherhome.example",
  plan: "Subscriber",
});
const SOFIA = visitor(...STOCKHOLM, "Chrome on macOS", ["/wholesale", "/wholesale/samples"], {
  userId: "c_2405",
  name: "Sofia Lindqvist",
  email: "sofia@norrskenkafe.example",
  company: "Norrsken Kafé",
  plan: "Wholesale",
});
export const AVA = visitor(...SYDNEY, "Safari on iPhone", ["/", "/shop/holiday-blend"], {
  userId: "c_1955",
  name: "Ava Thompson",
  email: "ava.thompson@bayside.example",
  plan: "Subscriber",
});
const BEN = visitor(...CHICAGO, "Chrome on Android", ["/account/subscription"], {
  userId: "c_1120",
  name: "Ben Carter",
  email: "ben@carterandsons.example",
  company: "Carter & Sons",
  plan: "Subscriber",
});
const GRACE = visitor(...NY, "Safari on macOS", ["/checkout", "/account/orders"], {
  userId: "c_2077",
  name: "Grace Kim",
  email: "grace.kim@hudsonmail.example",
});

/** The chats that only the demo has, open ones first. */
const MORE_CHATS: (Omit<Chat, "labels"> & { labels?: LabelName[] })[] = [
  {
    visitor: ELENA,
    status: "open",
    labels: ["Order", "VIP"],
    parts: [
      {
        at: daysAgo(6, 9, 20),
        lines: [
          says("visitor", "Good morning! My parcel arrived like this today"),
          shows("visitor", PICTURES.parcel),
          says("visitor", "The corner is open and there are beans everywhere"),
          says(
            "amara",
            "Oh no, I'm sorry Elena! Is the bag inside torn too, or is it only the box?",
            4,
          ),
          says("visitor", "The bag too, about half of it is gone", 3),
          notes(
            "amara",
            "@Kenji Watanabe can we send 2 bags from tomorrow's roast? The carrier damaged this one.",
            2,
            { mentions: ["kenji"] },
          ),
          notes("kenji", "Yes, packed by 3 pm. I'll use a stronger box.", 9),
          says(
            "amara",
            "2 new bags go out tomorrow, free of charge. Keep what's left of this one.",
            2,
          ),
          says("visitor", "That's so kind, thank you!!", 5),
          closes("amara", "good"),
        ],
      },
      {
        at: daysAgo(2, 10, 5),
        lines: [
          says("visitor", "They arrived today and the box was perfect"),
          shows("visitor", PICTURES.flatWhite),
          says("amara", "That looks great! Thanks for sending the picture.", 6),
          says("visitor", "First cup is already gone", 1),
          says("amara", "Then it was a good one. Enjoy the rest!", 3),
        ],
      },
      {
        at: minutesAgo(17),
        lines: [
          says(
            "visitor",
            "Ciao Amara! One more question, which grind should I pick for a moka pot?",
          ),
        ],
      },
    ],
  },
  {
    visitor: TOM,
    status: "open",
    labels: ["Subscription"],
    parts: [
      {
        at: minutesAgo(95),
        lines: [
          says("visitor", "Hi, my discount code doesn't work at checkout"),
          shows("visitor", PICTURES.checkout),
          says(
            "kenji",
            "Thanks for the screenshot, that helps. WELCOME10 only works on single orders, not on subscriptions.",
            4,
          ),
          says("kenji", "Try SUBSCRIBE10 instead. It takes 10% off your first 3 deliveries.", 1),
          says("visitor", "It worked, thanks! Can I pause it when I'm on holiday?", 8),
          says("kenji", "Yes, any time. The button is here:", 3),
          shows("kenji", PICTURES.pause),
          says("visitor", "Found it, great service!", 5),
          says("kenji", "Enjoy the coffee, Tom!", 2),
        ],
      },
    ],
  },
  {
    visitor: SOFIA,
    status: "open",
    labels: ["Wholesale"],
    assignee: "kenji",
    parts: [
      {
        at: daysAgo(8, 13, 5),
        lines: [
          says("visitor", "Hello! I'm opening a café in February and I'm looking for a roaster."),
          says(
            "visitor",
            "About 15 kg a month to start with, mostly espresso. Can you send me your prices?",
            1,
          ),
          says("lucia", "Hi Sofia, congratulations! Here's our price list.", 7),
          sends("lucia", PRICE_LIST),
          says(
            "lucia",
            "At 15 kg, Harbor House Espresso is $18.50 per kg and shipping is free. Would you like some samples first?",
          ),
          says("visitor", "Yes please. Harbor House and the Colombia Huila", 14),
          notes(
            "lucia",
            "@Kenji Watanabe you do the samples this week, can you take this one?",
            3,
            { mentions: ["kenji"] },
          ),
          says(
            "kenji",
            "Hi Sofia, Kenji here. 2 bags of 250 g are on the way. They take 5 to 7 days.",
            35,
          ),
        ],
      },
      {
        at: daysAgo(1, 10, 30),
        lines: [
          says("visitor", "The samples are here! We all prefer the Harbor House"),
          says("visitor", "What settings do you suggest for our machine?", 1),
          says(
            "kenji",
            "Good choice! Start with this:\n\n- **Dose:** 18 g\n- **Yield:** 38 g\n- **Time:** 27 to 30 seconds\n- **Water:** 93 °C",
            12,
          ),
          says("visitor", "Perfect, I'll try it with our barista and send you the first order", 9),
          says("kenji", "Great. I'll keep 15 kg for you from the next roast.", 4),
        ],
      },
    ],
  },
  {
    visitor: AVA,
    status: "open",
    labels: ["Subscription"],
    parts: [
      {
        at: minutesAgo(160),
        lines: [
          says(
            "nora",
            "Hi Ava, the Holiday Blend is back for a few weeks. Shall I add a bag to your next delivery?",
            0,
            { isCampaign: true },
          ),
          says("visitor", "Yes, add one", 22, { button: "Yes, add one" }),
          says("lucia", "Done! It ships with your next bag on Thursday, no extra shipping.", 6),
          says("visitor", "Love it, thank you", 3),
          says("lucia", "You're welcome, Ava!", 1),
        ],
      },
    ],
    assignee: "lucia",
  },
  {
    visitor: visitor(...MADRID, "Chrome on Android", ["/shop", "/shop/colombia-decaf"]),
    status: "open",
    parts: [
      {
        at: minutesAgo(38),
        lines: [
          says("visitor", "Hi, do you have a decaf?"),
          says(
            "bot",
            "Yes! Our Colombia Decaf is $19 for 250 g. It's decaffeinated with sugarcane, so it keeps its caramel taste.",
            0.2,
          ),
          says("visitor", "Nice. Can I get it ground for a French press?", 1),
          says(
            "bot",
            "You can. Choose **French press** under Grind on the product page, and we grind it on the day we ship it.",
            0.2,
          ),
        ],
      },
    ],
  },
  {
    visitor: BEN,
    status: "open",
    labels: ["Subscription"],
    parts: [
      {
        at: minutesAgo(330),
        lines: [
          says(
            "visitor",
            "Hi, I'm away when my next bag arrives. Can you send it to my office instead?",
            0,
            { isByEmail: true },
          ),
          says("amara", "Sure! What's the address?", 11),
          says("visitor", "Carter & Sons, 120 Pine Street, Chicago. Thanks!", 48, {
            isByEmail: true,
          }),
          says(
            "amara",
            "All set. Only this bag goes to your office, the next ones go to your home again.",
            5,
          ),
        ],
      },
    ],
  },
  {
    visitor: GRACE,
    status: "closed",
    labels: ["Order"],
    parts: [
      {
        at: daysAgo(2, 14, 10),
        lines: [
          says("visitor", "I think I was charged twice for my last order"),
          says(
            "bot",
            "I'm sorry about that. I can't see payments, so I'm passing this to Nora now.",
            0.2,
          ),
          notes(
            "bot",
            "2 charges on one order, says the customer. Please check the payment.",
            0.1,
            {
              handoffTo: "nora",
            },
          ),
          says(
            "nora",
            "Hi Grace, I see both charges. I've refunded the second one, and it takes 3 to 5 days to arrive.",
            6,
          ),
          says("visitor", "That was fast, thank you!", 2),
          closes("nora", "good"),
        ],
      },
    ],
  },
  // Earlier chats of customers who wrote again.
  {
    visitor: customer("c_2210"),
    status: "closed",
    labels: ["Wholesale"],
    parts: [
      {
        at: daysAgo(47, 11, 10),
        lines: [
          says("visitor", "Can we get the next delivery a day earlier? We have an event on Friday"),
          says("kenji", "No problem, it leaves on Wednesday. Is 10 kg enough for the event?", 9),
          says("visitor", "Make it 12 kg please", 3),
          says("kenji", "12 kg it is. Have a good event!", 2),
          closes("kenji", "good"),
        ],
      },
    ],
  },
  {
    visitor: customer("c_1873"),
    status: "closed",
    labels: ["Order"],
    parts: [
      {
        at: daysAgo(12, 16, 25),
        lines: [
          says("visitor", "Do you gift wrap? It's for my sister"),
          says("lucia", "We do, it's free. Tick **This is a gift** at checkout and add a note.", 4),
          says("visitor", "Oh nice, thanks!", 2),
          closes("lucia", "good"),
        ],
      },
    ],
  },
  {
    visitor: customer("c_1209"),
    status: "closed",
    labels: ["Subscription"],
    parts: [
      {
        at: daysAgo(38, 9, 40),
        lines: [
          says("visitor", "Can I get a bag every 3 weeks instead of every 2?"),
          says("amara", "Yes, I've changed it. Your next bag ships in 3 weeks.", 6),
          says("visitor", "Cheers", 1),
          closes("amara"),
        ],
      },
    ],
  },
  {
    visitor: customer("c_0817"),
    status: "closed",
    labels: ["Subscription"],
    parts: [
      {
        at: daysAgo(20, 10, 15),
        lines: [
          says("visitor", "My card expired. Where do I put the new one?"),
          says(
            "nora",
            "Under **Account → Payment**. I'll wait with your next charge until then.",
            5,
          ),
          says("visitor", "Done, thank you", 8),
          closes("nora", "good"),
        ],
      },
    ],
  },
];

/** What the demo adds to a chat of harbor.CONVERSATIONS, by its index there. */
const ADDITIONS: Record<
  number,
  {
    earlier?: Chat["parts"][number];
    /** Lines that go in after the line with this index. */
    after?: [index: number, line: ChatLine];
    rating?: Rating;
  }
> = {
  0: {
    earlier: {
      at: daysAgo(24, 10, 15),
      lines: [
        says("visitor", "Hi Nora, could you send me last month's invoice? My accountant needs it"),
        says("nora", "Of course, here it is.", 6),
        sends("nora", INVOICE),
        says("visitor", "Got it, thank you!", 5),
        closes("nora", "good"),
      ],
    },
  },
  1: { after: [1, shows("visitor", PICTURES.tracking, 0.5)] },
  8: { after: [0, shows("visitor", PICTURES.handle, 0.5)], rating: "good" },
  9: { rating: "good" },
  10: { rating: "good" },
  11: { rating: "good" },
};

/** One chat in this many of the routine ones has no rating, and one in this many a bad one. */
const UNRATED_EVERY = 3;
const BAD_EVERY = 20;
const routineRating = (index: number): Rating | undefined =>
  index % UNRATED_EVERY === 0 ? undefined : index % BAD_EVERY === 1 ? "bad" : "good";

function fromSeed(seed: ConversationSeed, index: number): Chat {
  const { earlier, after, rating } =
    index < harbor.CONVERSATIONS.length
      ? (ADDITIONS[index] ?? {})
      : { rating: routineRating(index), earlier: undefined, after: undefined };
  const lines = seed.lines.map(([author, body, gap]) => {
    const by = author.replace("note:", "") as Author;
    return author.startsWith("note:") ? notes(by, body, gap ?? 2) : says(by, body, gap);
  });
  if (after) lines.splice(after[0] + 1, 0, after[1]);
  const closer = lines.filter((one) => one.by !== "visitor").at(-1)?.by;
  if (seed.status === "closed" && closer !== undefined)
    lines.push(closes(closer as TeamKey, rating));
  return {
    visitor: seed.visitor,
    status: seed.status,
    labels: seed.labels ?? [],
    parts: [...(earlier ? [earlier] : []), { at: seed.startedAt, lines }],
  };
}

/** More of the short questions, at other times of the day than those of demo-harbor.ts. */
const ROUTINE_SHIFT_MS = 97 * MINUTE_MS;
const MORE_ROUTINE = routineHistory<TeamKey>({
  chats: [
    [
      "Do you roast on Saturdays?",
      "No, on Mondays and Thursdays. An order from Saturday ships on Monday evening.",
      "Ok thanks",
    ],
    [
      "Can I pick up my order at the roastery?",
      "You can, Monday to Friday from 8 to 6. Choose **Pick up** at checkout.",
      "Great, see you tomorrow",
    ],
    [
      "I forgot to add my apartment number",
      "No problem, what is it? I'll add it before the parcel leaves.",
      "It's 4B, thank you!",
    ],
    [
      "What's the difference between Guji and Nyeri?",
      "The Guji tastes of blueberry and jasmine. The Nyeri is brighter, with blackcurrant.",
      "Guji it is",
    ],
    [
      "Can I change my grind size for the next bag?",
      "Yes, under **Account → Subscription → Grind**. I can also do it for you.",
      "Found it, thanks",
    ],
    [
      "Do you sell paper filters?",
      "We do, for the V60 and for drip machines. They're under Shop → Brewing gear.",
      "Perfect",
    ],
    [
      "Is there caffeine in the decaf?",
      "A little, less than 3% of what a normal coffee has.",
      "Good to know",
    ],
  ],
  places: [DENVER, PARIS, STOCKHOLM, NY, SF, DUBLIN, MILAN, LONDON, CHICAGO],
  devices: ["Chrome on Windows", "Safari on iPhone", "Firefox on macOS", "Chrome on Android"],
  repliers: ["kenji", "amara", "lucia", "nora", "amara"],
  pages: ["/", "/shop/brewing-gear"],
}).map((one) => ({ ...one, startedAt: new Date(one.startedAt.getTime() + ROUTINE_SHIFT_MS) }));

/** Every chat. The first ones keep the indexes that harbor.LIVE names. */
export const CHATS: Chat[] = [
  ...[...harbor.CONVERSATIONS, ...harbor.ROUTINE_CONVERSATIONS, ...MORE_ROUTINE].map(fromSeed),
  ...MORE_CHATS.map((one) => ({ labels: [], ...one })),
];

/** Customers who never chatted. */
export const QUIET_CONTACTS: VisitorSeed[] = [
  ...harbor.QUIET_CONTACTS,
  visitor(...TOKYO, "Safari on macOS", ["/wholesale", "/account/orders"], {
    userId: "c_1893",
    name: "Yuki Sato",
    email: "yuki@komorebi.example",
    company: "Komorebi Stand",
    plan: "Wholesale",
  }),
  visitor(...PARIS, "Firefox on Windows", ["/shop", "/account/subscription"], {
    userId: "c_2140",
    name: "Théo Martin",
    email: "theo.martin@canopee.example",
    plan: "Subscriber",
  }),
  visitor(...SF, "Chrome on macOS", ["/office-coffee", "/account/orders"], {
    userId: "c_1677",
    name: "Isabel Navarro",
    email: "isabel@brightdesk.example",
    company: "Brightdesk",
    plan: "Wholesale",
  }),
  visitor(...SAO_PAULO, "Chrome on Android", ["/shop/colombia-huila"], {
    userId: "c_2266",
    name: "Lucas Almeida",
    email: "lucas.almeida@marazul.example",
  }),
  visitor(...DUBLIN, "Safari on iPhone", ["/gift-cards"], {
    userId: "c_2352",
    name: "Aoife Byrne",
    email: "aoife.byrne@liffeyside.example",
  }),
  visitor(...DENVER, "Edge on Windows", ["/shop/brewing-gear", "/checkout"], {
    userId: "c_2381",
    name: "Noah Fischer",
    email: "noah.fischer@mesaridge.example",
  }),
];

interface Details {
  /** Days since they first came. */
  since: number;
  orders: number;
  spent: string;
  favorite: string;
  note?: string;
  /** What the page sends, such as the cart. */
  context?: Record<string, string | number | boolean>;
}
const HOUSE = "Harbor House Espresso";
const GUJI = "Ethiopia Guji";
const HUILA = "Colombia Huila";
/** What the shop's own site says about each customer. */
export const DETAILS: Record<string, Details> = {
  c_2210: {
    since: 290,
    orders: 10,
    spent: "$1,850.00",
    favorite: HOUSE,
    note: "Owner of Blue Door Café. Closed on Mondays. Wants 1 invoice a month by chat.",
    context: { page: "Order form", kgInForm: 20 },
  },
  c_1457: { since: 210, orders: 9, spent: "$171.00", favorite: "Kenya Nyeri" },
  c_0934: {
    since: 480,
    orders: 26,
    spent: "$4,810.00",
    favorite: HOUSE,
    note: "Pays by bank transfer, 30 days.",
  },
  c_1622: { since: 175, orders: 11, spent: "$203.50", favorite: GUJI },
  c_1780: { since: 160, orders: 7, spent: "$129.50", favorite: HUILA },
  c_1873: {
    since: 140,
    orders: 5,
    spent: "$96.00",
    favorite: "Holiday Blend",
    context: { order: "HC-2041", giftWrap: true },
  },
  c_1209: {
    since: 330,
    orders: 14,
    spent: "$259.00",
    favorite: HUILA,
    context: { nextDelivery: "in 5 days" },
  },
  c_0388: { since: 620, orders: 4, spent: "$74.00", favorite: "Kenya Nyeri" },
  c_2301: {
    since: 20,
    orders: 0,
    spent: "$0.00",
    favorite: HOUSE,
    note: "3 samples sent. Compares us with 2 other roasters, decides in January.",
  },
  c_1544: { since: 190, orders: 3, spent: "$148.00", favorite: "Hand grinder" },
  c_0817: { since: 510, orders: 19, spent: "$351.50", favorite: GUJI, note: "Always whole bean." },
  c_1366: { since: 260, orders: 12, spent: "$222.00", favorite: GUJI },
  c_0442: {
    since: 560,
    orders: 3,
    spent: "$2,140.00",
    favorite: "Holiday gift box",
    note: "Orders gift boxes for clients every December.",
  },
  c_1702: {
    since: 180,
    orders: 8,
    spent: "$152.00",
    favorite: HOUSE,
    note: "Uses a moka pot. We sent 2 free bags after a damaged parcel.",
    context: { cart: "1 item", grind: "not chosen" },
  },
  c_2318: {
    since: 3,
    orders: 1,
    spent: "$31.95",
    favorite: HOUSE,
    context: { discountCode: "SUBSCRIBE10" },
  },
  c_2405: {
    since: 9,
    orders: 0,
    spent: "$0.00",
    favorite: HOUSE,
    note: "New café, opens in February. 15 kg a month to start with.",
  },
  c_1955: { since: 240, orders: 10, spent: "$185.00", favorite: "Holiday Blend" },
  c_1120: { since: 400, orders: 17, spent: "$314.50", favorite: HUILA, note: "Prefers email." },
  c_2077: { since: 30, orders: 2, spent: "$55.00", favorite: GUJI },
  c_1893: { since: 220, orders: 8, spent: "$1,680.00", favorite: "Kenya Nyeri" },
  c_2140: { since: 90, orders: 4, spent: "$74.00", favorite: GUJI },
  c_1677: { since: 300, orders: 10, spent: "$2,220.00", favorite: HOUSE },
  c_2266: { since: 40, orders: 1, spent: "$18.50", favorite: HUILA },
  c_2352: { since: 15, orders: 1, spent: "$50.00", favorite: "Gift card" },
  c_2381: { since: 6, orders: 0, spent: "$0.00", favorite: "Gooseneck kettle" },
};

const PAGE_TITLES: Record<string, string> = {
  "/": "Harbor Coffee",
  "/shop": "Shop",
  "/shop/harbor-house-espresso": HOUSE,
  "/shop/ethiopia-guji": GUJI,
  "/shop/colombia-huila": HUILA,
  "/shop/colombia-decaf": "Colombia Decaf",
  "/shop/kenya-nyeri": "Kenya Nyeri",
  "/shop/holiday-blend": "Holiday Blend",
  "/shop/brewing-gear": "Brewing gear",
  "/checkout": "Checkout",
  "/subscriptions": "Coffee subscription",
  "/gift-cards": "Gift cards",
  "/corporate-gifts": "Gifts for companies",
  "/office-coffee": "Coffee for offices",
  "/shipping": "Shipping",
  "/brew-guides/v60": "How to brew a V60",
  "/brew-guides/espresso": "How to pull an espresso",
  "/brew-guides/moka-pot": "How to use a moka pot",
  "/wholesale": "Wholesale",
  "/wholesale/samples": "Wholesale samples",
  "/wholesale/order-form": "Wholesale order form",
  "/account/orders": "Your orders",
  "/account/orders/HC-2041": "Order HC-2041",
  "/account/subscription": "Your subscription",
};
export function pageTitle(path: string): string | null {
  const title = PAGE_TITLES[path];
  return title === undefined || path === "/" ? (title ?? null) : `${title} · Harbor Coffee`;
}

/** The pages of earlier visits, with the hours before the last one. */
type Journey = [path: string, hours: number][];
const JOURNEYS: { wholesale: Journey; subscriber: Journey; shopper: Journey; anonymous: Journey } =
  {
    wholesale: [
      ["/", 0.4],
      ["/account/orders", 49],
      ["/wholesale", 49.1],
      ["/brew-guides/espresso", 146],
      ["/shop/harbor-house-espresso", 146.2],
      ["/wholesale/order-form", 312],
      ["/account/orders", 312.1],
      ["/", 312.2],
    ],
    subscriber: [
      ["/", 0.3],
      ["/shop/ethiopia-guji", 27],
      ["/shop", 27.1],
      ["/brew-guides/v60", 98],
      ["/account/subscription", 170],
      ["/shop/holiday-blend", 170.2],
      ["/", 170.3],
    ],
    shopper: [
      ["/", 0.3],
      ["/checkout", 51],
      ["/shop/harbor-house-espresso", 51.2],
      ["/shop", 51.3],
      ["/shipping", 75],
    ],
    anonymous: [
      ["/shop", 0.2],
      ["/", 0.25],
    ],
  };
export function journeyOf({ contact }: VisitorSeed): Journey {
  if (contact === undefined) return JOURNEYS.anonymous;
  if (contact.plan === "Wholesale") return JOURNEYS.wholesale;
  return contact.plan === "Subscriber" ? JOURNEYS.subscriber : JOURNEYS.shopper;
}
