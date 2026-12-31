/**
 * The App Store listing of the Dinghy Chat app, in en-US. `scripts/app-store.ts push` writes it to
 * App Store Connect, and `check` compares it with what App Store Connect has.
 * Apple's limits: name and subtitle 30 characters, promotional text 170, keywords 100, description
 * 4000. Apple refuses other apps' names in the keywords.
 */
export const LISTING = {
  locale: "en-US",
  name: "Dinghy Chat",
  subtitle: "Live chat inbox for your site",
  promotionalText:
    "Answer the people on your website from your phone. See who is on your site, reply in seconds and hand a chat to a teammate.",
  description: `Dinghy is live chat for your website. This app is for your support team: it puts your chat inbox on your phone.

Reply from anywhere
• Read every chat from your website's widget and answer it from your phone.
• Write with bold, lists and links, or insert saved replies and links to help articles.
• Leave a private note that only your team sees.
• A reply written without a connection waits on the phone and sends when the connection returns.

Know who you are talking to
• See the visitors on your site right now and the page each one reads.
• Open a contact to read their past chats, their company, their country and their local time.

Work as a team
• Assign a chat to yourself or to a teammate, and close it when it is done.
• Set yourself available or away.
• Get a notification when a new chat arrives.
• Invite a teammate from Settings.

Track your support
• See how many chats came in, how fast your team answered and how many got a reply within 5 minutes.
• Check ratings, see site traffic and open the chats behind each result.

The app needs a Dinghy account. Sign in to Dinghy Cloud, or enter the address of your own Dinghy server: Dinghy is open source, and you can host it yourself.`,
  keywords:
    "live chat,support,helpdesk,customer service,inbox,website chat,chat widget,crm,messaging",
  /** What changed since the version people have now. Google Play takes the same text, up to 500. */
  whatsNew: `• See reply counts as you switch workspaces. Sort chats by longest wait.
• Search help articles and tap quotes to read the original.
• See who replied by email. Check an edited suggestion if a new message arrives.
• See ratings and site traffic. Open the chats behind each count.
• Invite teammates. Cancel a request to remove two-step sign-in.
• Enter sign-in codes on a number pad. Old alerts clear at sign-in.
• Reply from an Android alert when the app is closed.`,
  supportUrl: "https://dinghy.chat/support",
  marketingUrl: "https://dinghy.chat",
  privacyPolicyUrl: "https://dinghy.chat/privacy",
  copyright: "2026 OnceByte, LLC",
  primaryCategory: "BUSINESS",
  secondaryCategory: "PRODUCTIVITY",
  /**
   * The review notes, which answer App Review's Guideline 2.1 questions so each submission carries
   * them. Apple's limit is 4000 characters. The demo account's email and code come from the
   * environment at push time.
   */
  reviewNotes: `PURPOSE AND AUDIENCE
Dinghy is live chat for websites. A business puts the Dinghy chat widget on its website, and visitors write to the business from it. This app is for the business's support team (operators). It lets them answer those chats from a phone, see who is on the website now, read a contact's past chats, and get a notification when a new chat arrives. Without the app, an operator must stay at a computer to answer customers. Any business can use it, from a one-person shop to a support team. It is not built for one company.

SIGN IN AND MAIN FEATURES
1. Open the app and keep "Dinghy Cloud" selected.
2. Enter the demo email, then tap "Email me a code".
3. Enter the demo code, then tap "Continue". The code is fixed for this account, so no email is needed.
The account belongs to a demo workspace, Harbor Coffee, with conversations, contacts and analytics.
- Inbox: open a chat, write a reply, insert a saved reply, add a photo, or write a private note for the team.
- Visitors: the people on the website now, and the page each one reads. The demo website has no live traffic, so this list is often empty.
- Contacts: open a contact to see their details and past chats.
- Analytics: chat volume and reply times.
- Settings: profile, availability, notifications, sign out and account deletion.

ACCOUNTS
The app does not create accounts. A workspace owner creates the account on dinghy.chat, or on their own Dinghy server, and invites teammates there. The app only signs in. Account deletion is in the app: Settings, "Delete my account", then type the email to confirm. After the demo account is deleted, it cannot sign in for 10 minutes. Then it signs in again for the next review.

USER-GENERATED CONTENT
Messages come from visitors of the business's own website and go only to that business's team. Nothing is public, and visitors cannot see each other. To block a visitor: in Contacts, open the contact, open the menu, and tap "Block". A blocked visitor cannot send messages until the team unblocks them. To report abuse of the service, write to support@dinghy.chat.

EXTERNAL SERVICES
- Dinghy Cloud, our own server, stores the account and the chats. A customer can run their own Dinghy server instead and enter its address at sign-in.
- Apple Push Notification service sends new chat alerts.
- An email delivery service sends the sign-in code. The demo account needs no email.
The app uses no AI service, no ads, no analytics and no third-party sign-in.

REGIONS
The app works the same in every region where it is available. No feature or content changes by region.

REGULATED INDUSTRY OR THIRD-PARTY MATERIAL
Not applicable. The app holds no protected third-party content and does not operate in a regulated industry.

PURCHASES
The app has no In-App Purchase and no paid content. It sells nothing and links to no purchase. Dinghy Cloud plans are sold to businesses on dinghy.chat. Operators who sign in from the app use the workspace their business already has.`,
} as const;

/** The screenshots in App Store order, each with the headline the compose step puts above it. */
export const SLIDES = [
  { name: "01-inbox", headline: "Live chat for your site,", accent: "on your iPhone" },
  { name: "02-conversation", headline: "Reply to customers", accent: "in real time" },
  { name: "03-visitors", headline: "See who is on", accent: "your website now" },
  { name: "04-contact", headline: "See each customer's", accent: "details and chats" },
  { name: "05-analytics", headline: "Track how fast", accent: "your team replies" },
] as const;

/**
 * The Google Play listing, in en-US. `scripts/play-store.ts push` writes it, and `check` compares it
 * with what Google Play has. Google's limits: title 30 characters, short description 80, full
 * description 4000. The privacy policy URL is set in Play Console under App content, because the
 * API has no field for it.
 */
export const PLAY_LISTING = {
  language: "en-US",
  title: LISTING.name,
  shortDescription:
    "Answer the people on your website from your phone and hand chats to teammates.",
  fullDescription: LISTING.description,
  contactEmail: "support@dinghy.chat",
  contactWebsite: "https://dinghy.chat",
} as const;

/** The Google Play screenshots: the same slides, with an accent that names no brand of phone. */
export const PLAY_SLIDES = SLIDES.map((slide) =>
  slide.name === "01-inbox" ? { ...slide, accent: "on your phone" } : slide,
);
