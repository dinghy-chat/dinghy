import type { SettingsPage } from "./settings.tsx";
import type { View } from "./sidebar.tsx";
import { readStored, store } from "./stored.ts";

// The changes an operator sees under What's new in the sidebar, and dinghy.chat/changelog shows.
// CHANGELOG.md lists every change for self-hosters, with the API and the settings. This list keeps
// the ones a team notices, in plain words. The entries are in English only, as the site is.

/** Where a change lives in the app: a page in the sidebar, or a page of Settings. */
export type UpdatePlace = { view: Exclude<View, "settings"> } | { settings: SettingsPage };

/** What an update is, shown as a tag beside it. */
export type UpdateKind = "feature" | "improvement" | "fix";

export interface Update {
  /** Never changes once released: the app remembers the newest one each operator saw. */
  id: string;
  /** The day it shipped, as YYYY-MM-DD. */
  date: string;
  kind: UpdateKind;
  title: string;
  text: string;
  /** A docs page with more, such as "campaigns" or "agents#ask-to-change". */
  docs?: string;
  /** The page with the change, which a button in What's new opens. */
  opens?: UpdatePlace;
}

/**
 * Newest first. Add a new entry at the top, in the pull request that makes the change.
 *
 * The title says what the operator can now do, not the feature's name: "Get alerts in Telegram",
 * not "Telegram alerts". The text says where to find it and, when the change could worry someone,
 * what stays as it was. Set `opens` when the change lives on one page.
 */
export const UPDATES: Update[] = [
  {
    id: "business-hours-edit-time",
    date: "2026-12-19",
    kind: "fix",
    title: "Keep the weekly schedule visible as you edit business hours",
    text: "In Settings, typing a closing time such as 23:00 could hide the whole week. You can now finish the edit and save it.",
    opens: { settings: "business-hours" },
  },
  {
    id: "composer-draft-keystrokes",
    date: "2026-12-19",
    kind: "fix",
    title: "Keep typing after a pause without losing letters or spaces",
    text: "In the web inbox, saving a draft could erase the next character you typed. Replies and private notes now keep that character.",
    opens: { view: "inbox" },
  },
  {
    id: "mobile-refresh-open-chat-on-return",
    date: "2026-12-19",
    kind: "fix",
    title: "See new messages right away when returning to a chat on mobile",
    text: "When you switch back to Dinghy with a conversation open, or receive a notification for it, the latest messages now load right away without leaving and reopening the chat.",
  },
  {
    id: "hide-deleted-messages-in-widget",
    date: "2026-12-19",
    kind: "improvement",
    title: "Deleted messages disappear cleanly for visitors",
    text: "When you delete a message, it now disappears from the visitor’s chat instead of leaving a “Message deleted” bubble. Your team still sees “Message deleted” in the inbox.",
    opens: { view: "inbox" },
  },
  {
    id: "composer-list-selected-lines",
    date: "2026-12-19",
    kind: "fix",
    title: "Turn only the selected lines into a list",
    text: "In the reply box, selecting lines separated by Shift+Enter and clicking Bulleted list or Numbered list now turns just those lines into list items instead of the whole message.",
    opens: { view: "inbox" },
  },
  {
    id: "wrap-message-code-blocks",
    date: "2026-12-18",
    kind: "fix",
    title: "Read code blocks without scrolling sideways",
    text: "Long lines now wrap in the inbox and chat widget, even on a phone. When you copy the text, it keeps its original line breaks and indentation.",
    opens: { view: "inbox" },
  },
  {
    id: "mobile-edit-and-visitor-details",
    date: "2026-12-18",
    kind: "improvement",
    title: "Edit messages without losing your draft on mobile",
    text: "Press and hold a message, then tap Edit. Your draft comes back when you save or cancel. Tap the visitor’s name to copy individual details or share the full page.",
  },
  {
    id: "conversation-open-bottom",
    date: "2026-12-15",
    kind: "fix",
    title: "See the full newest message when opening a conversation",
    text: "Opening a conversation now scrolls all the way to the bottom of the newest message and its receipt, and keeps them in view as the reply box grows.",
    opens: { view: "inbox" },
  },
  {
    id: "mobile-layout-cursors",
    date: "2026-12-14",
    kind: "fix",
    title: "See more of your screen on iPhone",
    text: "The tab bar now sits lower, and a conversation shows its loading spinner in the middle. On desktop, the cross that clears a search shows a pointer.",
  },
  {
    id: "mobile-bubble-space",
    date: "2026-12-13",
    kind: "fix",
    title: "Read long messages on iPhone without a gap",
    text: "In the iPhone app, a message that wraps over several lines no longer leaves an empty space at the bottom of its bubble.",
  },
  {
    id: "cloud-plans",
    date: "2026-12-12",
    kind: "improvement",
    title: "Add up to 50 teammates on Dinghy Cloud",
    text: "The $9 plan now includes 5 GB of files. Owners can compare plans for 5, 15 or 50 teammates in Settings > Billing. Your price stays the same unless you change plans. If you need more than 50 teammates or 100 GB, contact us from Billing.",
    docs: "operator-guide#plan-and-usage",
    opens: { settings: "billing" },
  },
  {
    id: "inbox-filter-height",
    date: "2026-12-12",
    kind: "fix",
    title: "See all conversation filters at once",
    text: "In the Inbox, the filter panel now scrolls only when the window is too short to show all the filters.",
    opens: { view: "inbox" },
  },
  {
    id: "find-keyboard-shortcuts",
    date: "2026-12-12",
    kind: "improvement",
    title: "Find a keyboard shortcut by action or key",
    text: "Open Keyboard shortcuts in Help and search for an action or key. An arrow shows which key to press next. A plus sign means you press the keys together.",
    docs: "operator-guide#keyboard-shortcuts",
  },
  {
    id: "notification-preview",
    date: "2026-12-12",
    kind: "improvement",
    title: "Preview the sound for new messages",
    text: "In Notifications, select Preview to hear the chime even when sound is off. Each unavailable channel tells you what’s missing. Select anywhere on its row for setup instructions.",
    opens: { settings: "notifications" },
  },
  {
    id: "dashboard-address-mismatch",
    date: "2026-12-12",
    kind: "fix",
    title: "Know when to check the dashboard address",
    text: "If the server refuses a change because you opened Dinghy at a different address, the message now explains which address to use.",
  },
  {
    id: "import-source-grid",
    date: "2026-12-12",
    kind: "improvement",
    title: "Review your import before starting",
    text: "Pick a source in Settings > Import. Follow the setup steps or drop in your files, then review what to bring. You can return to the grid while an import runs.",
    opens: { settings: "import" },
  },
  {
    id: "label-dialog",
    date: "2026-12-12",
    kind: "improvement",
    title: "Preview a label before saving",
    text: "Choose a name and color in Settings > Labels. You can see how the label will look in the Inbox. Use the trash icon to delete a label.",
    opens: { settings: "labels" },
  },
  {
    id: "saved-reply-editor",
    date: "2026-12-12",
    kind: "improvement",
    title: "Format saved replies as you write",
    text: "Search by shortcut or reply text. Open a reply to add bold, italic, code, links or lists with the same controls you use in the Inbox.",
    opens: { settings: "saved-replies" },
  },
  {
    id: "integration-dialogs",
    date: "2026-12-12",
    kind: "improvement",
    title: "Set up API keys and webhooks in dialogs",
    text: "Choose permissions for a new key. For webhooks, select a whole category or expand it to pick individual events. The action buttons stay in view as you scroll.",
    opens: { settings: "developers" },
  },
  {
    id: "install-progress",
    date: "2026-12-12",
    kind: "improvement",
    title: "Check your installation",
    text: "Settings > Install shows when your site loaded the widget and whether a visitor has sent a message. Use Check again after you open the chat on your site.",
    opens: { settings: "install" },
  },
  {
    id: "appearance-colors",
    date: "2026-12-12",
    kind: "improvement",
    title: "Preview the chat button as you edit",
    text: "In Settings > Appearance, select a color swatch to try a new shade. See the chat and its button together. Switch between online, away and closed to check what visitors see.",
    opens: { settings: "appearance" },
  },
  {
    id: "waiting-views",
    date: "2026-12-12",
    kind: "feature",
    title: "Start with the longest wait",
    text: "Select the red Inbox count to see who needs your reply. Save your filters under Views. When you set yourself away, you can hand off conversations with a private note.",
    opens: { view: "inbox" },
  },
  {
    id: "filtered-contact-export",
    date: "2026-12-12",
    kind: "fix",
    title: "Export just the contacts you selected",
    text: "Open a contact from anywhere on the row. Under Filters, narrow the list by company or plan. The export button shows how many contacts match. You can still download everyone who chatted separately.",
    opens: { view: "contacts" },
  },
  {
    id: "schedule-exceptions",
    date: "2026-12-12",
    kind: "feature",
    title: "Set holiday closures",
    text: "Use the clock to set hours and the calendar to pick holidays. Hover over the break or copy button to see which day it affects. Dinghy asks before you leave with unsaved changes.",
    opens: { settings: "business-hours" },
  },
  {
    id: "live-tabs",
    date: "2026-12-12",
    kind: "improvement",
    title: "See where visitors need help",
    text: "Hover over a country to see its active tabs in one card. Filter by page or source. Waiting puts the longest wait first and shows the assignment.",
    opens: { view: "visitors" },
  },
  {
    id: "first-reply-report",
    date: "2026-12-12",
    kind: "feature",
    title: "Find conversations without a first reply",
    text: "The daily chart fills its card. Hover over a bar for the count. See who replied under “Got a reply”, or open “No first reply” to check each conversation’s status and start time.",
    opens: { view: "analytics" },
  },
  {
    id: "campaign-review",
    date: "2026-12-12",
    kind: "improvement",
    title: "Review a campaign before it goes live",
    text: "Search for a city, country or language when building an audience. Choose a number and unit for delays. Pick dates and times in schedules and rules. Check who qualifies and who sends the message before launch.",
    opens: { view: "campaigns" },
  },
  {
    id: "reuse-answers",
    date: "2026-12-12",
    kind: "feature",
    title: "Turn a sent message into a saved reply",
    text: "Open a sent message's menu and review the draft before sharing it with your team. Use the book button in the composer to insert a saved reply.",
    opens: { settings: "saved-replies" },
  },
  {
    id: "restored-conversation-history",
    date: "2026-12-12",
    kind: "fix",
    title: "See the right messages after a restore",
    text: "If an image link expires while your team restores a backup, the web inbox now removes replies missing from that backup.",
    opens: { view: "inbox" },
  },
  {
    id: "inbox-pages",
    date: "2026-12-12",
    kind: "improvement",
    title: "Open a large inbox sooner",
    text: "The phone shows the first 100 conversations that match your filter. Select Load more for older ones. The waiting count still includes everyone waiting for you. On the web, the inbox keeps your place as new replies move to the top.",
    opens: { view: "inbox" },
    docs: "operator-guide#find-a-conversation",
  },
  {
    id: "recover-unsent-replies",
    date: "2026-12-12",
    kind: "improvement",
    title: "Recover a reply after closing the tab",
    text: "Reopen the inbox in the same browser within 24 hours. Look for Check send, then open the conversation to retry or discard the reply, note or file. Signing out clears saved sends.",
    opens: { view: "inbox" },
    docs: "operator-guide#recover-an-interrupted-send",
  },
  {
    id: "retry-inbox",
    date: "2026-12-12",
    kind: "fix",
    title: "Retry the inbox without reloading the page",
    text: "If the list cannot update, the inbox keeps the last conversations it loaded and warns you that they may be out of date. Select Retry inbox to check again.",
    opens: { view: "inbox" },
  },
  {
    id: "retry-contact-message",
    date: "2026-12-12",
    kind: "fix",
    title: "Retry a message from Contacts",
    text: "If you lose the connection after you press Send, retry the same text in the open window. The contact gets it once. If you change the text, the contact can get both messages.",
    opens: { view: "contacts" },
  },
  {
    id: "retry-after-switching-conversations",
    date: "2026-12-12",
    kind: "fix",
    title: "Retry a failed reply after switching conversations",
    text: "Look for Not sent in the list. Open that conversation to retry or discard the reply or file.",
  },
  {
    id: "inbox-catch-up-after-a-gap",
    date: "2026-12-12",
    kind: "fix",
    title: "See edits and deletions after reconnecting",
    text: "An open conversation now catches up even when the server no longer has the live updates you missed. After a restore, visitors can read the chat history without getting new alerts for old replies.",
  },
  {
    id: "whats-new-opens-the-page",
    date: "2026-12-11",
    kind: "improvement",
    title: "Go from What's new straight to each change",
    text: "An entry here now has a button that opens the page with the change, such as Settings > Business hours, so you can try it at once. Opening a page changes nothing on it.",
  },
  {
    id: "theme-in-user-menu",
    date: "2026-12-09",
    kind: "feature",
    title: "Switch the theme from your menu",
    text: "Open your menu at the foot of the sidebar to switch between light, dark and your device's setting in one click. The menu stays open, so you see the change at once.",
  },
  {
    id: "business-hours-week-card",
    date: "2026-12-09",
    kind: "improvement",
    title: "Set your business hours in fewer steps",
    text: "Settings > Business hours now shows the week on one screen, with a switch to open or close each day. The plus button on a day's line splits a day in two around an hour off, such as lunch.",
    docs: "operator-guide#business-hours",
    opens: { settings: "business-hours" },
  },
  {
    id: "faster-inbox-start-and-switch",
    date: "2026-12-09",
    kind: "improvement",
    title: "The inbox opens and switches faster",
    text: "The inbox shows its conversations sooner when you open the app, and moving from one conversation to another takes less work, most of all on a phone. Photos that visitors send from a phone upload faster, as the chat makes them smaller first.",
  },
  {
    id: "long-conversations-open-faster",
    date: "2026-12-09",
    kind: "improvement",
    title: "Long conversations open faster",
    text: "A conversation with a long history now opens at its newest messages, and older ones load above them without moving what you read. The visitor's details appear sooner, and the Campaigns page keeps its numbers and settings up to date.",
  },
  {
    id: "faster-alerts-and-inbox",
    date: "2026-12-09",
    kind: "improvement",
    title: "Faster alerts, inbox and images",
    text: "A new message now reaches your phone or browser as a notification within a fraction of a second, instead of up to 2 seconds later. The inbox and search answer faster in a busy workspace, the app downloads less, and images in conversations load faster. A large photo is now stored at 2560 pixels on its longest side.",
  },
  {
    id: "thread-opens-without-flicker",
    date: "2026-12-07",
    kind: "fix",
    title: "Long conversations open without flicker",
    text: "A conversation with a long history now appears once it has loaded, already at its newest message, instead of jumping while older messages arrive.",
  },
  {
    id: "files-wait-for-send",
    date: "2026-12-05",
    kind: "improvement",
    title: "Attachments wait for Send",
    text: "An image or a file you attach, paste or drop now waits above the reply box. Add a message or remove it, then press Send.",
  },
  {
    id: "widget-opens-at-newest",
    date: "2026-12-05",
    kind: "fix",
    title: "The chat opens at the newest message",
    text: "The widget opens a conversation at its newest message again, and keeps new replies in view, so visitors no longer scroll down from the oldest one.",
  },
  {
    id: "message-sound",
    date: "2026-12-05",
    kind: "improvement",
    title: "Hear a new message with a short chord",
    text: "A new message now plays a short rising chord of three notes, in the app and in the widget.",
    docs: "operator-guide#get-alerts",
    opens: { settings: "notifications" },
  },
  {
    id: "import-from-another-tool",
    date: "2026-12-03",
    kind: "feature",
    title: "Bring your history from another chat tool",
    text: "Settings > Import brings your contacts, past conversations, saved replies and labels from Crisp, Intercom, Help Scout, Front, Drift, Zendesk, Freshdesk, Freshchat, Gorgias, LiveChat, Chatwoot, Papercups, Tidio, tawk.to or Olark, or from CSV files for any tool. Imported history is for your team. It shows read-only beside a contact's chat, on their contact page and in search.",
    docs: "operator-guide#import-from-another-chat-tool",
    opens: { settings: "import" },
  },
  {
    id: "widget-conversation-ux",
    date: "2026-12-03",
    kind: "improvement",
    title: "Preview attachments and keep your place in chat",
    text: "Visitors can check attachments before sending, return to a draft in the same tab, and read earlier messages while new replies arrive. The larger desktop chat groups replies by speaker. An empty chat shows the interactive inbox gull.",
  },
  {
    id: "mobile-workspace-switcher",
    date: "2026-12-03",
    kind: "improvement",
    title: "Switch workspaces from the mobile Inbox",
    text: "If you are in several workspaces, select the workspace name at the top of the Inbox to switch. A red dot on its logo shows that chats wait in another workspace, and the list shows how many wait in each one.",
  },
  {
    id: "telegram-alerts",
    date: "2026-12-03",
    kind: "feature",
    title: "Get new messages in Telegram",
    text: "Get visitors' messages and mentions in your own Telegram chat. Open Settings, then Notifications, and select Connect Telegram. The button shows when your server has a Telegram bot. Each message has a button that opens the conversation.",
    docs: "operator-guide#get-alerts",
    opens: { settings: "notifications" },
  },
  {
    id: "find-in-conversation",
    date: "2026-11-29",
    kind: "feature",
    title: "Find words in a conversation",
    text: "Search results mark your words and count the matching messages. A conversation you open from a search shows its matches, and Enter steps through them. Press F, or use the … menu, to find words in any conversation. When you scroll up, an arrow takes you back to the newest message. The mobile app does all of this too.",
    docs: "operator-guide#answer-a-chat",
  },
  {
    id: "mobile-offline-replies",
    date: "2026-11-28",
    kind: "fix",
    title: "Mobile replies when the connection drops",
    text: "The app now tells you when it loses its connection. Text replies stay on your phone and send when the app reconnects. The conversation jumps to your newest reply when you send it.",
  },
  {
    id: "hidden-tab-online",
    date: "2026-11-27",
    kind: "fix",
    title: "Online from a background tab",
    text: "If you switched tabs while Dinghy opened, visitors could see Away, we reply now and then. That tab now keeps you online.",
  },
  {
    id: "mobile-pasted-links",
    date: "2026-11-26",
    kind: "fix",
    title: "Pasted links in the mobile app",
    text: "A pasted address such as example.com no longer shows as Markdown in your reply. When a reply can no longer change, the edit sheet says why.",
  },
  {
    id: "mobile-inbox-last-message",
    date: "2026-11-26",
    kind: "fix",
    title: "One message preview per chat",
    text: "Each chat in the mobile inbox shows a single preview of the latest message.",
  },
  {
    id: "nudge-card",
    date: "2026-11-25",
    kind: "feature",
    title: "Offer help from your page",
    text: "Your site can show a short message above the chat button, such as after a failed save, and start the visitor's message with an error ID. Message cards above the chat button look cleaner too.",
    docs: "add-to-your-site#offer-help-from-your-page",
  },
  {
    id: "chat-history-and-inbox-fixes",
    date: "2026-11-25",
    kind: "fix",
    title: "Older chats and read receipts",
    text: "The mobile inbox includes older open conversations in its list and search. Visitors keep their read receipts when they sign in and their chat histories merge.",
  },
  {
    id: "link-previews",
    date: "2026-11-25",
    kind: "feature",
    title: "Show a page's title and picture under a link",
    text: "When a reply has a link, the box shows the page's title and picture before you send it. Remove it with ✕, or send it, and the visitor sees it under your reply. Only the first link gets one, so a reply with many links stays short.",
  },
  {
    id: "visitor-history",
    date: "2026-11-24",
    kind: "improvement",
    title: "A visitor's earlier chats",
    text: "When someone chatted signed out and then signs in on the same browser, their earlier chats move to the signed-in contact. A contact also shows the conversations of other visitors with the same email, on the web and in the mobile app.",
  },
  {
    id: "live-chat-by-dinghy",
    date: "2026-11-24",
    kind: "improvement",
    title: "Live chat by Dinghy",
    text: 'The line under the chat says "Live chat by Dinghy" and shows on every chat. Appearance no longer has a switch to hide it.',
  },
  {
    id: "whats-new-sheet",
    date: "2026-11-23",
    kind: "improvement",
    title: "What's new opens on the right",
    text: "What's new opens as a sheet on the right, and its icon in the sidebar is a gift. On a tablet, the top bar keeps two rows, with the sections in the second.",
  },
  {
    id: "sonar-and-lighthouse",
    date: "2026-11-23",
    kind: "improvement",
    title: "A sonar and a lighthouse",
    text: "While nobody is on your site, Visitors shows a sonar sweeping for people. Analytics with no conversations yet shows a lighthouse keeping watch.",
  },
  {
    id: "welcome-contact-details",
    date: "2026-11-23",
    kind: "fix",
    title: "The welcome contact has its details",
    text: "On Dinghy Cloud, the founder's contact in a new workspace shows a company, a country and when it was last seen.",
  },
  {
    id: "billing-page",
    date: "2026-11-23",
    kind: "feature",
    title: "A Billing page in Settings",
    text: "On Dinghy Cloud, owners see the plan, its price, the usage, the card that pays and the recent invoices in Settings > Billing. Each invoice opens on Stripe, with its PDF.",
    docs: "operator-guide#billing",
    opens: { settings: "billing" },
  },
  {
    id: "get-started-next-step",
    date: "2026-11-23",
    kind: "improvement",
    title: "Get started shows the next step",
    text: "Get started in the sidebar now names the next step. Inviting a teammate is optional, so it no longer counts.",
  },
  {
    id: "welcome-contact",
    date: "2026-11-23",
    kind: "improvement",
    title: "The welcome chat has its contact panel",
    text: "The welcome chat shows the contact panel beside it, and Contacts show the founder's picture. Empty charts show a grey shape, and Analytics shows the gull until the first conversations come.",
  },
  {
    id: "email-links",
    date: "2026-11-23",
    kind: "improvement",
    title: "Links in emails sit behind words",
    text: 'Emails from Dinghy show each link behind a few words, such as "sign in to Dinghy", in place of the whole address.',
  },
  {
    id: "close-opens-next",
    date: "2026-11-23",
    kind: "improvement",
    title: "Close moves on to the next conversation",
    text: "Close now opens the next conversation in the list, as Shift+E does. It stays on the conversation while a reply is still sending, so you can retry it.",
  },
  {
    id: "ask-to-change",
    date: "2026-11-21",
    kind: "feature",
    title: "Ask a bot to change its draft",
    text: 'Under a bot\'s draft, type what to change, such as "shorter" or "in Spanish", and the bot answers with a new draft. An owner or admin turns it on for a key in Settings > API & webhooks.',
    docs: "agents#ask-to-change",
    opens: { settings: "developers" },
  },
  {
    id: "site-analytics",
    date: "2026-11-18",
    kind: "improvement",
    title: "Your site's numbers in Analytics",
    text: "Analytics shows visits, page views, the chat rate, the busiest moment, top pages and sources for 7, 30 or 90 days, next to the support numbers. Dinghy counts them with no cookie and no stored ID.",
    opens: { view: "analytics" },
  },
  {
    id: "visitors-waiting",
    date: "2026-11-18",
    kind: "improvement",
    title: "See who waits in Visitors",
    text: "Visitors has a Waiting filter, and a visitor whose message has no reply shows how long they have waited. New tiles count countries and devices.",
    opens: { view: "visitors" },
  },
  {
    id: "filter-card-edge",
    date: "2026-11-17",
    kind: "fix",
    title: "The filter card keeps its edge",
    text: "The Inbox's filter card no longer loses its left edge when the conversation list is narrow. It opens over the page, lined up with its button.",
  },
  {
    id: "gull",
    date: "2026-11-17",
    kind: "improvement",
    title: "A gull watches the empty inbox",
    text: "An empty inbox shows a pixel gull on a mooring post. It sleeps when every conversation is closed and looks through its telescope when a search finds nothing. A new workspace gets a board to send itself a test chat.",
  },
  {
    id: "duplicate-campaign",
    date: "2026-11-17",
    kind: "feature",
    title: "Duplicate a campaign",
    text: "Duplicate saves a copy of a campaign as a new draft and opens it. It is the main button on an ended campaign.",
    opens: { view: "campaigns" },
  },
  {
    id: "contact-fields",
    date: "2026-11-16",
    kind: "feature",
    title: "The attributes and events your app sends",
    text: "Contacts > Attributes and events lists what your app sends about the 1,000 contacts seen last, how many of them have each one, and the campaigns that read it.",
    opens: { view: "contacts" },
  },
  {
    id: "campaigns",
    date: "2026-11-16",
    kind: "feature",
    title: "Send messages to visitors by a rule",
    text: "Send messages by a rule: who gets them, when, what they say and how often. A campaign starts on a page visit, an event from your server, a schedule or a contact who starts to match, and counts its results per day and per A/B variant.",
    docs: "campaigns",
    opens: { view: "campaigns" },
  },
  {
    id: "outbound-messages",
    date: "2026-11-15",
    kind: "feature",
    title: "Write to a visitor first",
    text: "Send one visitor a message before they write, with Message on a contact or in Visitors, from your server or from an AI agent. A conversation starts when they answer.",
    docs: "outbound-messages",
  },
  {
    id: "shift-e",
    date: "2026-11-15",
    kind: "improvement",
    title: "Shift+E closes a conversation",
    text: "E alone closed it before, so one stray key could close a chat.",
  },
  {
    id: "addresses",
    date: "2026-11-14",
    kind: "fix",
    title: "A reload stays on the same screen",
    text: "A reload or a copied link used to go back to the Inbox. Now it stays on Contacts, a contact, Visitors, Analytics or the open conversation.",
  },
  {
    id: "reload-card",
    date: "2026-11-13",
    kind: "fix",
    title: "A failed screen offers Reload",
    text: "A screen that fails to load shows a card with Reload, not a blank page.",
  },
  {
    id: "saved-replies",
    date: "2026-11-13",
    kind: "feature",
    title: "Write common answers once and insert them with /",
    text: "Write common answers once in Settings > Saved replies. Type / in the reply box to insert one, and change it before you send.",
    opens: { settings: "saved-replies" },
  },
  {
    id: "files",
    date: "2026-11-13",
    kind: "feature",
    title: "Send PDFs, documents and short videos in the chat",
    text: "Visitors and your team can send PDFs, documents, spreadsheets, ZIP files and short videos of up to 10 MB. Turn on visitors' files in Settings > Appearance.",
    opens: { settings: "appearance" },
  },
  {
    id: "mentions",
    date: "2026-11-13",
    kind: "feature",
    title: "Mention a teammate in a note",
    text: "Type @ in a note to pick a teammate. They get an alert with the note, and the conversation is unread for them.",
  },
  {
    id: "business-hours",
    date: "2026-11-13",
    kind: "feature",
    title: "Tell visitors when you are back",
    text: "Set your hours in Settings > Business hours. Outside them, the chat says when you are back, on the visitor's own clock, and asks for an email.",
    opens: { settings: "business-hours" },
  },
  {
    id: "widget-languages",
    date: "2026-11-13",
    kind: "feature",
    title: "The chat speaks French and Spanish",
    text: "Pick a language in Settings > Appearance, or let the chat follow the visitor's browser. Reply emails and transcripts follow it too.",
    opens: { settings: "appearance" },
  },
  {
    id: "email-replies",
    date: "2026-11-13",
    kind: "feature",
    title: "Visitors reply by email",
    text: "On a server set up for it, a visitor's answer to a reply email goes into the conversation, and reopens it when it was closed.",
  },
  {
    id: "two-factor",
    date: "2026-11-13",
    kind: "feature",
    title: "Protect your sign-in with a 6-digit code",
    text: "Turn it on in Profile with an authenticator app. Each new sign-in then asks for a 6-digit code after the email link, and Settings > Team shows who has it on.",
    opens: { settings: "profile" },
  },
  {
    id: "labels",
    date: "2026-11-13",
    kind: "feature",
    title: "Sort conversations with colored labels",
    text: "Press L to put a colored label such as billing or bugs on a conversation. The Inbox filters by label, and Analytics counts conversations by label.",
    opens: { settings: "labels" },
  },
  {
    id: "bulk-actions",
    date: "2026-11-13",
    kind: "feature",
    title: "Bulk actions in the Inbox",
    text: "Pick conversations with the box on each row or with X, then close, assign, label, mark read or delete them at once.",
  },
  {
    id: "keyboard-shortcuts",
    date: "2026-11-13",
    kind: "feature",
    title: "Work through the Inbox from the keyboard",
    text: "Press ? to see them all. / searches, J and K move through the Inbox, R replies, N writes a note, and G then a letter opens a page. A switch in the list turns the single keys off.",
    docs: "operator-guide#keyboard-shortcuts",
  },
  {
    id: "selection-readable",
    date: "2026-11-12",
    kind: "fix",
    title: "Selected text stays readable in the chat",
    text: "On a site that styles its own text selection, text selected in the chat no longer turns invisible.",
  },
  {
    id: "ai-agents",
    date: "2026-11-12",
    kind: "feature",
    title: "Connect Claude Code and other AI agents",
    text: "An AI agent connects with OAuth in the browser, with no secret to copy. It can write drafts for your team to send, hand a chat to a person, and stop when you pause every bot with one switch.",
    docs: "agents",
    opens: { settings: "developers" },
  },
  {
    id: "notes",
    date: "2026-11-12",
    kind: "feature",
    title: "Write notes only your team sees",
    text: "Choose Note above the reply box to write something only your team sees.",
  },
  {
    id: "snooze",
    date: "2026-11-12",
    kind: "feature",
    title: "Snooze a conversation until later",
    text: "Snooze a conversation until the visitor replies, until tomorrow or until next Monday. It does not count as waiting until then.",
  },
  {
    id: "unread",
    date: "2026-11-12",
    kind: "feature",
    title: "See which conversations you have not read",
    text: "The Inbox shows the conversations you have not read in bold, with a blue dot. Each teammate reads on their own.",
  },
  {
    id: "header-faces",
    date: "2026-11-12",
    kind: "improvement",
    title: "Your team's faces in the chat",
    text: "The chat's header shows the teammates online now, or the ones you choose, and can say how fast you usually reply.",
    opens: { settings: "appearance" },
  },
  {
    id: "away",
    date: "2026-11-12",
    kind: "feature",
    title: "Available or away",
    text: "Set yourself away in the menu under your name. While you are away, the chat does not count you online.",
  },
  {
    id: "visitors",
    date: "2026-11-12",
    kind: "feature",
    title: "Visitors: who is on your site now",
    text: "See everyone on your site on a world map, with their page, local time, device and where they came from. Click a country to zoom in.",
    opens: { view: "visitors" },
  },
  {
    id: "contacts",
    date: "2026-11-12",
    kind: "feature",
    title: "Find everyone who has chatted in Contacts",
    text: "Contacts lists everyone who has chatted, with search and a CSV export. A contact's page shows every conversation, the pages they visited and a private note.",
    opens: { view: "contacts" },
  },
  {
    id: "typing-preview",
    date: "2026-11-12",
    kind: "feature",
    title: "See what a visitor types",
    text: "Read a visitor's message while they type it, before they send. Dinghy stores none of it, and Settings > Workspace turns it off.",
    opens: { settings: "workspace" },
  },
  {
    id: "formatting",
    date: "2026-11-12",
    kind: "feature",
    title: "Use bold, links and lists in your replies",
    text: "Bold, italic, code, links and lists show in the chat, in the app and in reply emails. The reply box has a button for each.",
  },
  {
    id: "receipts",
    date: "2026-11-12",
    kind: "feature",
    title: "See when a visitor read your reply",
    text: "Under your last reply, the thread shows whether it was sent, emailed or read in the chat, and it changes as the visitor reads.",
  },
  {
    id: "quote-reply",
    date: "2026-11-12",
    kind: "feature",
    title: "Reply to one message",
    text: "Quote a message in your reply, as in WhatsApp or Slack. Each message also has a menu to copy, edit, delete or link to it.",
  },
  {
    id: "transcripts",
    date: "2026-11-12",
    kind: "feature",
    title: "Send visitors their conversation by email",
    text: "A visitor who gave an email can get the conversation by email 5 minutes after it closes, once your team has replied. Settings > Appearance turns it off.",
    opens: { settings: "appearance" },
  },
  {
    id: "get-started",
    date: "2026-11-12",
    kind: "feature",
    title: "Set up Dinghy in six steps",
    text: "Owners and admins see six first steps at the foot of the sidebar, from installing the chat to sending a test chat.",
  },
  {
    id: "settings",
    date: "2026-11-11",
    kind: "improvement",
    title: "Settings on one page",
    text: "Settings groups its pages into You, Workspace, Chat widget and Developers, and each page has its own address.",
  },
  {
    id: "appearance",
    date: "2026-11-11",
    kind: "feature",
    title: "Change the chat's look without code",
    text: "Settings > Appearance sets the words, the colors, the side, the theme and the chat button, with a live preview.",
    opens: { settings: "appearance" },
  },
  {
    id: "pictures",
    date: "2026-11-11",
    kind: "improvement",
    title: "Show visitors your face on your replies",
    text: "Add a picture in Profile. Visitors see it with your first name on each of your replies.",
    opens: { settings: "profile" },
  },
  {
    id: "api",
    date: "2026-11-10",
    kind: "feature",
    title: "Connect your own tools and bots",
    text: "Connect your own tools and bots from Settings > API & webhooks. An AI agent can answer chats through the MCP server, and its replies show the key's name.",
    docs: "api",
    opens: { settings: "developers" },
  },
  {
    id: "invites",
    date: "2026-11-10",
    kind: "feature",
    title: "Invite teammates by email",
    text: "Invite a teammate with their email address. Someone new joins with only their name.",
    opens: { settings: "team" },
  },
  {
    id: "dark-theme",
    date: "2026-11-09",
    kind: "feature",
    title: "Use the app in a dark theme",
    text: "The app follows your device's theme, or stays light or dark.",
    opens: { settings: "profile" },
  },
  {
    id: "search-analytics",
    date: "2026-11-09",
    kind: "feature",
    title: "Search conversations and see your support numbers",
    text: "Search conversations by name, email or message text. Analytics shows conversations per day, the first reply time and the busiest hours.",
    opens: { view: "analytics" },
  },
  {
    id: "sign-in-links",
    date: "2026-11-08",
    kind: "feature",
    title: "Sign in with an email link",
    text: "Dinghy has no passwords. Each sign-in link works once, for 15 minutes.",
  },
];

/** The page an update's button opens for an operator, or null on a Settings page they cannot open. */
export function placeFor(
  update: Update,
  settingsPages: readonly SettingsPage[],
): UpdatePlace | null {
  const place = update.opens;
  if (place === undefined) return null;
  return "settings" in place && !settingsPages.includes(place.settings) ? null : place;
}

/** Each operator has their own, as two can share one browser. */
const seenKey = (operatorId: string) => `dinghy.updates.seen.${operatorId}`;

/**
 * How many updates came after the one with `seenId`. Nothing seen yet means all of them. An ID
 * this list does not have counts as all seen: it is gone, or a newer app in another tab saved it.
 */
export function updatesAfter(seenId: string | null): number {
  if (seenId === null) return UPDATES.length;
  return Math.max(
    0,
    UPDATES.findIndex((update) => update.id === seenId),
  );
}

export const unseenCount = (operatorId: string) => updatesAfter(readStored(seenKey(operatorId)));

/** Saves the newest update as seen, unless a newer app already saved one this list lacks. */
export function markUpdatesSeen(operatorId: string): void {
  const saved = readStored(seenKey(operatorId));
  const newest = UPDATES[0];
  if (newest && (saved === null || UPDATES.some((update) => update.id === saved)))
    store(seenKey(operatorId), newest.id);
}

/** Calls `onChange` when another tab saves what an operator has seen. */
export function onSeenElsewhere(operatorId: string, onChange: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === seenKey(operatorId)) onChange();
  };
  addEventListener("storage", listener);
  return () => removeEventListener("storage", listener);
}
