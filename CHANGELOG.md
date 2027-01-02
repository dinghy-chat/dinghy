# Changelog

This file lists the changes in each release of Dinghy. Its format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Dinghy uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, a minor version may break things, so read **Upgrading** before you upgrade.

## [Unreleased]

## [0.117.0] - 2027-01-02

### Added

- `POST .../conversations/{conversationId}/drafts` lets an API key write a draft that only an operator can send, whatever the key's reply mode. It answers 409 `newer_message` when the conversation has a newer message than the bot read, and `replacesDraftId` replaces the key's own open draft.
- On Dinghy Cloud, `CLOUD_SUPPORT_API_KEY_ID` names the one API key that can read which workspaces a customer has, with their plan, billing state and trial end, from a chat with Dinghy's team. Self-hosted installs leave it unset.

### Fixed

- On Dinghy Cloud, when an operator sends a bot's draft in the welcome chat, or a bot hands the chat to a person with a last message, that message now arrives in the inbox on the other side. Before, only replies that an operator or a bot wrote directly arrived.
- On Dinghy Cloud, when a bot replies or someone edits a message in the welcome chat at the moment that the other side writes, both go through. Before, one of them could fail with a server error.

## [0.116.0] - 2027-01-02

### Changed

- The **New** label in **What's new** is green. It was red, which looked like an error and was hard to read in dark mode.

## [0.115.0] - 2027-01-02

### Changed

- Dinghy Cloud excludes its Cloud admin account from PostHog analytics and session replay. The exclusion also applies to dinghy.chat in the same browser.

### Fixed

- When a visitor writes in a closed conversation, the wait in the inbox counts from that message. It counted from their last unanswered message before the close, such as a thumbs-up days earlier. The order by longest wait, the **Visitors** page and the alert for a long wait follow the same rule. If a teammate reopens the conversation, the earlier wait stays. The upgrade corrects open conversations.

## [0.114.0] - 2027-01-01

### Added

- Select **Email failed** under a reply on the web or phone to see the last failure time, attempt count, reason and delivery ID. The message receipt API includes these details in `emailFailure`. Earlier failures have no recorded reason.
- Select **Retry email** in the same place to send the failed email again. Dinghy makes up to 6 more attempts. **Email failed** stays under the reply until an email goes out. `POST .../messages/{messageId}/email-retry` does the same.

## [0.113.0] - 2026-12-31

### Added

- Pin a contact's details, such as the plan, so the whole team sees them first for every contact, on the web and on phones. Any member can pin up to 20 per workspace. On a phone, the pins are in the contact's full list of details.

### Changed

- In the web app, a contact's **Details** are sorted from A to Z and show the first 8, with **Show all** for the rest. The browser remembers the choice. Long text takes 2 lines before it is cut. In a window at least 700 pixels tall, the top of the conversation's side panel stays in view while you scroll.
- On iPhone and Android, a contact's details are sorted from A to Z. The sheet with a visitor's details shows the first 8 attributes, with **Show all** for the rest.
- On Dinghy Cloud, PostHog gets a link to the Admin page for each operator, where the person who runs Dinghy Cloud sees the name, email and workspaces behind a session replay. PostHog still gets no name or email.

## [0.112.0] - 2026-12-31

### Changed

- In Campaigns, **Go live** and **Apply live changes** list the sender, the audience, the timing, the rules and the delivery in labeled rows, with each audience rule on its own line. An age rule reads "First visit was more than 2 days ago".

## [0.111.0] - 2026-12-31

### Added

- The widget's tag takes `data-sound="false"`, and `Dinghy.configure({ sound: false })` does the same. A page that plays its own sound for a reply can turn off the widget's.
- On iPhone and Android, sort all open chats by longest wait, find waiting visitors and imported contacts, tap a quote to reach its message, and search public help articles while replying. Owners and admins can save a reply as an article draft and invite teammates.
- Mobile Analytics shows ratings, site traffic and the chats behind each outcome. Settings opens more workspace tools on the web. Owners can manage Cloud email tips or self-hosted usage reports where available.
- Phones warn about a request to remove two-step sign-in and let you cancel it. The apps show paused bots, trial deadlines and delays to visitor emails. The account API includes the trial end date when available.

### Changed

- On the web and on phones, you can edit your own text replies after the visitor reads them in chat. The menu still says **Already read**. The limits for email delivery and replies at least 30 days old still apply.
- In the web inbox, the copy icon beside **Contact** has a transparent background.
- On Dinghy Cloud, the chat behind **Chat with us** loads with the app for the workspace's first owner, so Dinghy's team can ask how it is going without a first click. The question shows in the chat, and when the owner answers, both messages show in the inbox. This chat makes no sound of its own, as the inbox has one. A teammate's own chat still loads after their first click.

### Fixed

- If an email reply comes from a different address, the phone shows who sent it. If a new message arrives while you edit a suggestion, the app asks before sending. Read-only and suspended workspaces explain why replies are off and keep unsent text.
- On mobile and the web, the notice on older suggestions no longer says the visitor sent a message that came from a teammate.
- On Android, a visitor’s alert offers **Reply** even while the app is in the background or closed. A note or account alert opens without a reply field.

## [0.110.0] - 2026-12-31

### Added

- **Emails to visitors from your own domain.** Replies, transcripts and campaigns can come from an address such as `support@chat.example.com`. Set it up in **Settings > Workspace > Sender address**, with 3 DNS records. Answers still arrive in the inbox. On your own server, it needs `SHIPMAIL_SENDER_API_KEY` and `SHIPMAIL_SENDER_WEBHOOK_SECRET`. See [Sender address](docs/operator-guide.md#sender-address) and [the settings](docs/self-hosting.md#sender-addresses).
- `chat allow-emails` lifts the limits on a workspace whose emails from its own address bounced too often or were reported as spam.
- The blog has a [checklist for testing a live chat widget before launch](https://dinghy.chat/blog/test-live-chat-widget) with two browsers and a phone.

### Fixed

- Dinghy Cloud's Telegram notice for a new signup says that the free trial has not started yet. It said that the signup waits for payment, which is now true only for an account with no free trial left.

## [0.109.0] - 2026-12-30

### Upgrading

- If you set `SMTP_URL` on your own server, check `MAIL_FROM`. It must be an address, such as `hello@example.com`, or a name and an address, such as `Acme <hello@example.com>`. Put quotes around a name that holds an `@`. With anything else, such as `hello@example.com Acme`, the app now refuses to start and says why, because no email could be sent.

### Changed

- The request log and the `route` of the `dinghy_http_requests_total` and `dinghy_http_request_duration_seconds` metrics name the exact route of a request that a check refused, such as `/v1/operator/me` for a 401. They named the check, such as `/v1/operator/*`.
- Dinghy uses Hono 5 and Nodemailer 11.

### Fixed

- `SMTP_URL` works with port 465 when it starts with `smtp://`. Dinghy waited for an answer that never came, because that port needs encryption from the start.

## [0.108.0] - 2026-12-30

### Added

- **A picture for each link to the help center.** A link to an article, a category or a home page shows a picture in chats and on social networks, with the title, your logo and name, and shapes in your color. A title in letters such as Japanese or Russian ones shows your logo, as before. See [Pictures for shared links](docs/help-center.md#pictures-for-shared-links).
- An AI agent that asks for `text/markdown` at the address of an article or a home page of the help center gets Markdown. Browsers get the page.
- Each help article tells search engines its title, language, team, and the dates it was published and last changed.

### Changed

- **Settings > Help center** shows the address of a public help center as a link with a **Copy** button, in the **Articles** and **Settings** tabs.
- The home page of a help center without categories has a description for search engines, made of its article titles. It had none.

### Fixed

- In **Analytics**, the card over a day's bar moves to the top of the bar once the bar has grown. It stayed over the bar when the pointer was there early.

## [0.107.0] - 2026-12-30

### Added

- Each new Dinghy Cloud account gets one free trial of 14 days, on any plan. No credit card is required. An owner who already pays for a workspace gets none. If you add a payment method in **Settings > Billing**, the first payment is on the day the trial ends. 3 days before the trial ends, the owners get an email if there is no payment method yet, and a banner above the inbox reminds them until they add one. If you add none, Stripe charges nothing and the workspace becomes read-only for 90 days. Until the first payment, the workspace has 1 GB for files, 100 emails to visitors a day and 10 invite emails a day, and campaigns and outbound messages send no email. API: a send or a campaign with email answers 403 `first_payment_required` during the trial. Self-hosted servers have no trial and none of these limits.
- The private Dinghy Cloud dashboard counts free trials apart from customers.

### Fixed

- Suspending a workspace stops the emails, alerts and webhooks that were already waiting. They went out after the suspension.
- On Dinghy Cloud, paying for a workspace whose payment Stripe already has opens the workspace, also when Stripe's message about the payment never arrived. It stayed closed.

## [0.106.0] - 2026-12-30

### Added

- **A public help center.** Turn it on in **Settings > Help center**, which replaces **Help articles**. Published articles get a website with search, categories, sections, languages and images, on your own domain or in a folder of your site. It is on every plan and on self-hosted servers. It stays off until you turn it on. See [Help center](docs/help-center.md).
- **Move a help center from Crisp, Intercom or Zendesk.** An import brings the articles, categories, languages, images and the address of each page. Dinghy then opens every old address, compares it with the new page and lists what differs. **Move from your old tool** shows the steps for your own domain, and warns you when the address belongs to the old tool. A help center that needs a password comes in as drafts.
- **3 templates for the help center.** The new **Design** tab has Spotlight, Guide and Cover, with your color, a light or dark theme, a header photo, fonts, corners, category icons, popular articles, and header and footer links. A preview shows your own pages before you save. See [Design](docs/help-center.md#design).
- The help center has a sitemap, `llms.txt`, a Markdown copy of each article and a public MCP server that needs no login. The MCP tool `draft_help_article` saves a draft for a person to publish.
- **Failed searches** lists what readers searched for and did not find. Readers can say whether an article helped.
- **Save as help article** in the menu of a reply starts a draft. The saved replies button in the message box also finds published articles and inserts a link.
- `HELP_DOMAIN`, an optional setting, gives each help center a subdomain of a domain of yours.

### Changed

- A workspace holds up to 2,000 help articles, up from 200. A title has up to 300 characters and a text up to 200,000.
- The widget shows help articles in the visitor's language first, and in the help center's main language if there are none.
- The articles API lists articles in the team's order, not by title.
- The bundled Caddy gets a certificate for any domain that a team proved in Dinghy, on the first visit. It asks Dinghy first. If you use your own proxy, see [Your own server](docs/help-center.md#your-own-server) before a team connects a domain.

### Fixed

- The browser tab now shows a red dot when a chat needs your reply in another workspace, just like the workspace switcher.
- The mobile apps show the number keyboard for an authenticator code at sign-in. **Use a recovery code** opens a field with the full keyboard.
- The mobile apps clear the count on the app icon and the alerts whenever they show the sign-in screen. Both stayed after the server ended the session, for example when you turned on two-step sign-in on another device.

## [0.105.0] - 2026-12-30

### Added

- **Revenue** in the private Dinghy Cloud dashboard shows the money received in the last 7, 30 or 90 days, after refunds and before tax and Stripe fees.

### Fixed

- The monthly revenue chart in the private Dinghy Cloud dashboard is 1 line through every day, with the days at $0. It drew a separate box for each stretch with revenue. A month that was refunded in full no longer counts.
- The keyboard focus ring of a tab shows whole, inside the tab. A tab row that scrolls cut it off.

## [0.104.0] - 2026-12-30

### Changed

- The private Dinghy Cloud dashboard opens from **Admin** in your account menu, for the one operator who has access. The main menu has no item for it, and the app opens on the Inbox.

### Fixed

- Monthly revenue in the Dinghy Cloud dashboard comes from the invoices paid in Stripe, after discounts and before tax. It counted each customer at the list price, so a customer with a full discount added $9 a month. Plan changes and deleted workspaces now count too.

## [0.103.0] - 2026-12-29

### Changed

- The private Dinghy Cloud dashboard is a page of the app, first in the main menu, and the app opens on it for the one operator who has access. **Revenue** charts the monthly revenue of each plan and the customers who started or stopped paying, over 7, 30 or 90 days. Point at a day to see its amounts and customers. The cash flow calculator is gone.
- **Turn on notifications for me** is optional in **Get started**, so the list ends once the widget is installed and your test message arrives.

## [0.102.0] - 2026-12-29

### Added

- Dinghy Cloud can give one designated operator a read-only dashboard after two-step sign-in. The overview links overdue chats, setup problems and failed payments to the affected workspaces. Charts show 7, 30 or 90 days of activity. Separate views cover growth, revenue, support and service health. Signup links carry a source category. The dashboard keeps daily totals without customer names.
- New Dinghy Cloud owners choose how they found Dinghy when they create their first workspace. Follow-up questions are optional. Owners can opt into extra email tips in **Settings > Notifications**. The shorter form uses the app’s dropdowns and fits two columns on wider screens.

### Changed

- New self-hosted installs share [daily usage reports](docs/self-hosting.md#usage-reports) by default. Upgrades from earlier versions keep reports off. Use `--no-telemetry` with the installer or set `DINGHY_TELEMETRY=false`. Owners of the first workspace can preview reports and change the choice in **Settings > Workspace**.
- In the mobile apps, a wave rises over the inbox when you switch workspaces. It shows the new workspace's logo and name for a moment, then falls to show its inbox. With Reduce Motion on, it only fades.
- The workspace switcher no longer shows **Pause all bots**. Owners and admins can still pause bots in **Settings > Bots, API & webhooks**.
- On Dinghy Cloud, owners who leave checkout unfinished get one automatic reminder the next day. Tips now follow what the team has tried, including Campaigns and Analytics. Replies go to Dinghy support and pause tips while the team helps. Owners also hear about plan changes and approaching limits. When a payment fails during cancellation, one email explains both dates.
- The README's animation shows a chat at a coffee shop, from the customer's photo of a damaged parcel to the reply that Claude suggested, and then the live visitors, analytics and campaigns. It links to the [live demo](https://dinghy.chat/demo).
- The pictures in the docs show the same coffee shop and the current app, and the [operator guide](docs/operator-guide.md#the-other-settings) describes the **Install** page as it is now.
- On a phone, the site's header opens its other links from a menu icon. It showed the word "Menu". The **Host it yourself** button beside the Cloud plans is navy, like theirs.

### Fixed

- When a new message arrives while you edit a suggested reply, the web inbox asks before sending. **Keep editing** preserves your text and attachments.

## [0.101.0] - 2026-12-29

### Changed

- On Dinghy Cloud, **Chat with us** in the sidebar opens Dinghy's own chat widget over the page you are on, in place of your inbox. The workspace's first owner goes on with the chat that Dinghy's founder started in the inbox, and each message shows in both places. A teammate gets a chat of their own, and a red dot on the button shows a new reply.
- The founder's first message in a new Dinghy Cloud workspace says that visitors' messages arrive in the inbox, as the same message now also shows in the widget.
- A workspace can add its Dinghy server's own address as an allowed site, and the widget then works on a page of that server. The browser sends no `Origin` header with some of those requests, so the widget API refused them.
- Each type of Dinghy Cloud admin notification in Telegram now starts with a different emoji.

### Removed

- API: `GET /v1/operator/workspaces/{workspaceId}/welcome-chat`, which 0.100.0 added for the app's own use.

### Fixed

- Inbox links now open the same workspace even when no conversation is selected. After you switch workspaces, Back returns to the previous workspace and its open conversation.

## [0.100.0] - 2026-12-29

### Added

- On Dinghy Cloud, **Chat with us** in the sidebar opens your chat with Dinghy's founder, and reopens it if it was closed. It pulses until your first click. If the chat was deleted, it starts an email instead. A self-hosted server does not show it. API: `GET /v1/operator/workspaces/{workspaceId}/welcome-chat` answers that chat's `id` and `status`.

### Changed

- The [homepage](https://dinghy.chat/#questions) and [pricing page](https://dinghy.chat/pricing) now explain that every plan covers multiple websites.

### Fixed

- When you insert a link after a word in a reply, Dinghy adds a space before the address if you left it out.

## [0.99.1] - 2026-12-29

### Fixed

- A message or another request no longer fails with a 502 when it comes just as the app closes an idle connection to the proxy in front of it. The app closed one after 6 seconds, while Caddy, Traefik and nginx keep it for 1 to 2 minutes. The app now keeps it for 150 seconds.

## [0.99.0] - 2026-12-29

### Changed

- The count beside the inbox title says "3 for you" in place of "3 waiting". It still counts the waiting chats assigned to you or to nobody, while a teammate's chats show their own timer in the list.
- The [homepage](https://dinghy.chat) links to the [demo](https://dinghy.chat/demo), which needs no account, and gives the $9 price beside Crisp's $45. The prompt that sets up Dinghy with your AI agent moved below the buttons.

## [0.98.0] - 2026-12-29

### Added

- Readers can [subscribe to the Dinghy blog by RSS](https://dinghy.chat/blog/feed.xml) to get new posts in a feed reader.
- An AI agent that reads a chat through the MCP server also sees the campaign and other outbound messages that reached the visitor in the last 30 days and that they did not answer, so its reply does not repeat one. `get_conversation` lists the newest 5 in `unansweredOutboundMessages`, with when each was sent, delivered, read or dismissed, and its Markdown shows them before the transcript. Page campaigns are not listed, as Dinghy stores nothing about the visitor until they answer one.

### Changed

- The mobile inbox replaces the red dot beside the workspace name with the number of chats waiting for a reply in other workspaces. If they all belong to one workspace, it shows the name. Tap the count to see the latest totals for each workspace.
- The mobile apps open with a short animation: water rises under the boat, and it sails off when the app is ready. With Reduce Motion on, the scene only fades.

### Fixed

- The mobile apps open again. Version 1.2.0 could stay on its splash screen, because it asked for country names as it started and the phone's JavaScript engine has none. Version 1.2.1 has the fix.
- On iPhone, the clock and battery at the top of the screen stay readable when the app's appearance is Light and the phone is in dark mode, or the other way round. Their colour followed the phone, not the app.

## [0.97.0] - 2026-12-27

### Changed

- The operator app shows what changed with short motion, 0.3 seconds at most. A chat with a new message glides to the top of the inbox, a new message rises into the conversation, and menus and dialogs fade out when they close. Rows in Visitors, Labels, Help articles, Saved replies, Campaigns, Developers and Team move to their new places, the Analytics charts grow in, and the sidebar slides when you collapse it. A device set to reduce motion gets none of it.

### Fixed

- In the demo, the note "This is turned off in the demo." lines up with the fields in a dialog. Before, it touched the dialog's left edge.

## [0.96.0] - 2026-12-27

### Upgrading

- If you use the generated TypeScript `paths` or generate a client from OpenAPI, use `{ref}` instead of `{key}` for PUT on `/campaigns/by-key/{ref}`. The URL and the SDK method stay the same. If you also send a key in the body, it must match the path.
- If you set `SMTP_URL` on your own server, set `MAIL_FROM` too, and start `SMTP_URL` with `smtp://` or `smtps://`. The app now refuses to start otherwise and names the setting. Until now, it started and sent no email.
- Send JSON with `Content-Type: application/json`. A request with the wrong media type now gets a structured 415 error. Empty Help article edits return 400.

### Added

- In the OpenAPI document at `/v1/openapi.json`, each operation has an `operationId`, such as `getWorkspaceConversations`, for code generators and AI function calling.
- The OpenAPI document lists OAuth as a way to sign in, with the scope each route needs: `conversations` or `setup`.
- `sudo ./upgrade.sh` moves your own server to the latest release. It shows what the releases in between need from you, asks before it goes on, and prints the commands to go back. For this upgrade, use the `git` commands in [Self-hosting](docs/self-hosting.md#upgrading), because your folder does not have the script yet.
- `chat test-email <email>` sends a test email from your own server, and prints the mail server's reason when it fails.
- The [Coolify and Dokploy](docs/deploy-coolify-dokploy.md) guide has steps tested on both platforms.

### Changed

- On narrow screens, the web inbox waits until you open visitor details to load the contact note and past conversations. This saves two requests per chat when the panel stays closed. The first time you open it, details may take a moment to appear. On all screens, the panel now shows when details are loading or fail to load.
- Campaign edits can include `expectedVersion` and `expectedStatus`. A stale edit returns 409 with `campaign_changed`. Send null to clear the audience or variants.
- OpenAPI and the SDK now describe optional page context, disabled wait alerts, uploads, login headers, body limits and error responses. The SDK resumes a stream after the initial ready event even if no message has arrived.
- The installer checks the address the running app uses, including a proxy or custom port. It refuses to combine `--local` and `--domain`.
- The installer and `chat setup` take a website such as `example.com` and use `https://`. They print the address the chat works on. The installer checks the email before it downloads anything, and `chat setup` names each wrong answer.
- The installer ends with only what you need next: the backup key, 1 sign-in link, the tag for your site and links to the docs.
- When a setting in `.env` is wrong, the app's log says which one and why, in plain text instead of JSON.
- The setup of replies by email is on its own page, [Replies by email](docs/replies-by-email.md).

### Fixed

- S3 uploads, downloads and deletes now time out reliably if the store stops responding. A retry releases the previous response before sending the request again.
- A slow save or refresh no longer replaces newer drafts, notes, contact edits or campaign changes. Search counts include imported chats. Keyboard selection keeps the chosen saved reply in view.
- Campaigns respect edited end dates, short months and clock changes. Filters keep commas, booleans and fractional values. Retrying a send preserves later changes to the contact.
- Expired messages stay expired when a visitor replies from an old tab. Reading a message stops its reminder. Read-only workspaces stop creating new long-wait alerts.
- The widget keeps quick messages in order and shows the right conversation when requests finish out of order. Notification clicks open the intended chat. The mobile app reports failed refreshes and uses the same reply rate as the web app on current servers.
- Changing an email address invalidates chat links and reply addresses sent to the old one. Incoming email preserves line breaks and rejects oversized messages before creating a contact.
- Imports keep confirmed contact IDs and messages from deleted teammates without restoring their sign-in. They handle more than one page of mailboxes, messages with identical timestamps and files deleted in Zendesk.
- Backups handle short reads and writes and reject individual files of 8 GiB or more instead of writing a damaged archive. Failed restores put the original secrets and images back. If cleanup fails after a successful restore, Dinghy names the old database.
- `chat setup` and `chat sign-in-link` print the whole command for a new sign-in link. The short one they printed does not exist on the server.
- After a one-line install with `sudo`, the upgrade's `git` commands work without it.
- The CLI rejects blank setup names, waits for chats to close during suspension and restores backups with long database names. Development seeds preserve workspaces created by other checkouts.
- Dinghy Cloud keeps a new payment if it arrives during a cancellation check. Billing shows the correct end date and lets the owner restart an ended subscription.
- The site's calculators keep precise values in shared links and handle exact uptime limits and very short outages.
- On narrow screens, you can see each teammate's role and buttons in Settings > Team without scrolling sideways.

## [0.95.0] - 2026-12-27

### Changed

- In the web inbox, the number of people waiting is beside the title, and the view you picked is under the search. The search no longer moves when either changes.
- Links and text buttons in the web app are navy, as on the site. They were blue.
- In the web inbox, a row shows how long a visitor waits, or until when a chat is snoozed, as an icon and a short time, such as 19m. The time, 2 labels and the teammate's picture now fit on 1 line. The full words show when you point at it.
- The live demo at dinghy.chat/demo has more in it: screenshots and files in the chats, 6 campaigns with results, 4 teammates with pictures, longer histories, contact details, AI drafts, and every page of Settings filled. On a computer, it starts with a chat open.
- With `METRICS_TOKEN` set, the server skips request logs for successful widget heartbeats. Each visible tab sends one per minute. The server still counts and times them in `/metrics` and logs failures. Without the token, logging stays the same.

### Fixed

- In the web inbox's filters, the arrow of each menu is at its right end. It was next to the text.
- On the Team page, the buttons of a teammate stay on 1 line.
- In the web inbox, a conversation opens at its newest message also when a photo or a suggested reply loads late. It could stop in the middle.
- In the live demo, an action that the demo leaves out, such as signing out, pausing the bots or deleting the account, says "This is turned off in the demo." Some showed a connection error.
- In the live demo, the visitor's answer shows letter by letter while they type it. It showed its first 12 letters at once and then stopped.
- In the live demo, the widget's preview on the Appearance page shows the language you pick. It stayed in English.
- On the Workspace page, a visitor who could not be unblocked now shows why. The button did nothing.

## [0.94.0] - 2026-12-26

### Changed

- An import from Intercom is about 6 times faster, because Dinghy reads 10 conversations at once. In our test, 100 conversations took about 7 seconds instead of 44. It uses about a tenth of the requests that Intercom allows, so your other tools keep working.
- An import from Zendesk is about a third faster, and now reads about 100 tickets a minute. That is the most Zendesk allows without its High Volume add-on.
- After the upgrade to this release, an upgrade downloads 1 to 4 MB instead of 74, unless a dependency or Debian changed. The image's files now carry a fixed date, so `docker images` shows it as created on 1 January 2026.

## [0.93.0] - 2026-12-26

### Added

- On iPhone and Android, you can copy the app version and build number from the bottom of Settings or the sign-in form.
- An image message in the API can have `attachment.previewUrl`, a copy at most 900 pixels wide. `attachment.url` is still the full image.

### Changed

- Pictures in a chat load faster, in the widget, the web inbox and the mobile apps. The chat loads a small copy, about 100 KB for a phone photo in place of 730 KB, and the full picture when you open it. The server keeps the copy beside each new picture, which usually takes 5 to 20% more storage and never more than half. Pictures sent before the upgrade load as they did.
- In the web inbox, a JPEG photo of 1 MB or more is resized before it goes, as in the widget. A phone photo of 3 MB sends less than 1 MB. A PNG goes as it is.
- The mobile apps do less work in an open conversation. While the visitor types, they draw only the typing line again. They used to draw the whole conversation and every tab you had opened, and to do so every 10 seconds when nothing changed.
- A visitor's message arrives sooner. The browser used to ask the server for permission before each request of the chat, which doubled the wait on a slow or distant connection. In Chrome, Edge and Firefox it now asks once and remembers the answer, as Safari already did.
- The first request after a quiet moment is faster, because the server keeps 2 connections to Postgres open. They take about 9 MB of memory.
- The Analytics page no longer draws itself again on each chat message, so an open one stays smooth on a slow computer while chats arrive.
- The inbox shows its list sooner on a slow network when you reload with a conversation open, or open one from a notification's link.
- The Visitors page takes about half the time to draw its list again, which it does on each refresh and chat message. You notice it with hundreds of people on your site.
- With the bundled Caddy (the `tls` profile), visitors keep the chat button and their messages arrive while the app restarts or upgrades. Caddy holds each request for up to 25 seconds, where it used to answer 502 at once. This needs the new `compose.yaml`, which the `git switch` in [Upgrading](docs/self-hosting.md#upgrading) brings. If you change only the image, replace that file too. The upgrade to this release restarts Caddy as well, so it still interrupts chats once, for about 22 seconds in our test. If the app stays down, a request now ends after 25 seconds instead of at once.
- An app that stops closes its idle connections at once, instead of after 2 seconds, and a busy site loses far fewer of the messages sent at that moment.
- `chat init`, `chat migrate`, `chat backup` and `chat restore` start up to 1 second faster, which shortens each upgrade. Together with the 2 changes above, open chats came back after 5 seconds instead of 11 in our test upgrade.
- Backups take about a fifth of the CPU time and are about 15% smaller, images aside. Older backups still restore, and earlier releases can restore the new ones.

### Fixed

- The widget and the web inbox take a JPEG photo of up to 20 MB, and resize it before it goes. They used to refuse one over 5 MB when it was picked, although it goes as less than 1 MB. The server's limits stay as they were.
- The mobile app refreshes the icon count when you return to any tab or conversation. A delayed alert could put an old count back on the iPhone icon while the app was open.
- The mobile apps notice a connection that dies without closing, as when the phone changes networks. They connect again after at most about 1 minute without a sign from the server, and show the messages they missed. A new message could take up to 2 minutes to show in the inbox before.
- Push and Telegram alerts go out at once while your mail server hangs or is slow. They used to wait behind the emails: with 60 visitor messages a minute, half of the alerts took over 11 seconds.
- Scheduled messages, campaigns and alerts about long waits go out on time while your file store or your mail server hangs. They used to wait for it, up to 30 seconds for each batch of deleted files.
- An import from another chat tool goes on while another workspace's import downloads its files. It used to wait for them after every page: 13 conversations a minute instead of 274 in our test.

## [0.92.0] - 2026-12-26

### Changed

- The export of a large workspace no longer slows everyone's chats while the server prepares it, and takes far less memory. For 1.2 million messages, the server's memory peaked at 510 MB instead of 2.7 GB. The export now needs free disk space in the server's temporary folder, about 1.3 GB for that workspace, until its download ends.
- An open page that nobody touches uses less CPU, on your site and in the inbox. The boat chat button bobs 3 times and rests, and so do the sails of the logo in the operator app. The pixel scenes, such as the gull beside the inbox and in an empty chat, rest after 35 seconds and move again when something changes.
- On a busy site, the visit statistics for 90 days load in 0.2 seconds instead of 1.1.

### Fixed

- `chat import` takes an export of any size, also one you already have. It used to refuse a workspace whose conversations and other text took more than 500 MB, about 500,000 messages, and needed over 2 GB of memory for half of that.
- The web inbox notices a connection that dies without closing, as when Wi-Fi drops or a proxy goes silent. It connects again after at most 1 minute without a sign from the server, and shows the messages it missed. It used to show nothing new and no warning.
- After someone deletes a workspace with a long history, scheduled messages, campaigns and file deletions in the other workspaces go on while its data is removed. They used to wait until all of it was gone, 6 minutes for 1.2 million messages.
- When a proxy restarts and 1,000 visitors with the chat open lose their connection at once, their chats come back sooner, and other visitors' messages wait about 1 second instead of 5. The time each visitor was last seen is no longer lost.

## [0.91.0] - 2026-12-26

### Changed

- The API description at `/v1/openapi.json` goes out compressed, about 52 KB in place of 520 KB, and has an ETag. The server builds it once, not for each request.
- After an update or a restart, the operator app and the widget load as soon as the server answers. The server used to compress their files at each start, which took about 5 seconds of CPU on a small server. The image now holds them compressed.
- The inbox opens faster on a slow network, on the web and on phones. The server sends the list of conversations compressed, about 9 KB in place of 60 KB. A request that another site caused gets it uncompressed.
- A scheduled campaign to many contacts sends about 15 times faster, and visitors' messages no longer wait long while it runs. 100,000 contacts take minutes instead of most of an hour. This is for messages that wait for the visitor's reply to start a conversation (`startConversation: "on_reply"`).
- In the web inbox, typing in a long conversation keeps up on a slow computer. With 500 messages loaded, a key shows in about 0.1 seconds instead of almost 0.2.

### Fixed

- The server no longer keeps a little more memory each time it lists conversations. Each full page of the inbox left about 46 KB behind until the next restart.
- When a visitor's network comes back, the chat on your site connects again in about a second and shows the replies sent meanwhile. It could wait up to 30 seconds after an outage.
- A campaign's run to many contacts no longer stops for good when two of its contacts merge while it goes on.

## [0.90.0] - 2026-12-26

### Changed

- The widget opens a long chat faster. It loads the newest 50 messages, and older ones as the visitor scrolls up. The API has the same: `newest=true` on the visitor's stream, and `GET /v1/widget/{key}/messages/older`. A client that uses neither still gets the whole history.
- The inbox, on the web and on phones, catches up faster when you come back to it after a busy time away. The operator stream sends `resync` instead of every change when it opens more than 100 changes behind. The event stream for API keys still sends every event.
- The inbox and the contact panel open faster in a workspace with many conversations or visitors. The upgrade builds new indexes. A server that still runs waits for that, about half a second with 100,000 conversations.
- The web and phone inboxes download only the conversations that changed when a message arrives, instead of the whole first page. The API does the same with `changedOnly=true` on `GET /conversations`.
- The mobile apps open a long conversation with one request and load older messages as you scroll up. They used to download the whole history on each open. **Find** still searches the whole conversation. With a server before 0.79.0, the apps load the whole history as before.
- On wide screens, the inbox contact panel shows more of each contact detail and page title.
- The app's health check in `compose.yaml` no longer starts a Node process every 5 seconds, so an idle server uses less CPU and memory. It needs the image of 0.81.2 or later, which `compose.yaml` already names.
- Every page of the website shows a new picture when you share its link. Each page has its own cartoon scene and a headline you can read in a feed. Most pages that compare Dinghy with a rival also show both prices.
- The inbox answers faster in a workspace with thousands of open conversations. It no longer reads every open conversation again to count the ones that wait for a reply. The upgrade fills a new column, and the inbox and sends wait while it runs: 1 to 10 seconds with 100,000 conversations and 1.2 million messages.
- On a workspace with 100,000 contacts, the **Everyone** list in Contacts loads two to three times faster.
- In a workspace with a long history, an inbox search for a common word answers in a fraction of a second. It took several seconds with a million messages. A search of the history you imported from another tool gets the same change.

### Fixed

- The server keeps running when Postgres closes a connection in the middle of a request, as in a restart of Postgres. That request fails, and the next one gets a new connection. Before, the whole server stopped, and every open chat had to connect again.
- In **Contacts**, the **Imported, not visited yet** list opens in under a second with tens of thousands of imported contacts. It could take minutes, and opening it a few times made the inbox unavailable.
- In a workspace with a long history, a search, an export or an analytics report no longer delays visitors' messages. When you change the words of a search, the server stops the previous one, so the new one starts sooner.
- A webhook whose server hangs no longer holds back other webhooks. Before, two such webhooks could stop every other delivery on the server.
- When your network comes back, the operator app in the browser connects again within about a second. It could wait up to 30 seconds after an outage. A list that a busy server refuses also loads again by itself.
- In the mobile apps, a long conversation that keeps getting new messages is marked as read. Each new message started its load again, so its alert and its unread mark could stay.

## [0.89.0] - 2026-12-23

### Changed

- The web inbox keeps recent conversations in memory and loads older messages as you scroll up. New replies arrive even while older messages load.

### Fixed

- In the operator app, a click on a quote right after you send a reply goes to the original message and stays there. It sometimes went back to the newest message.

## [0.88.0] - 2026-12-23

### Upgrading

- If you use the Cloudflare Worker for support email, replace its code with the version in [Self-hosting](docs/replies-by-email.md#receive-replies-through-cloudflare). It passes the forwarding address to Dinghy. The old Worker still handles replies by email.
- Ratings and all automations are off by default.
- If your script calls `PUT /v1/operator/workspaces/{workspaceId}/widget`, include the new `rating` field. This route requires every field.

### Added

- Owners and admins can publish answers in **Settings > Help articles**. Visitors can search and read them in the chat. Bots can find published articles with `GET /articles` or `search_help_articles` and read them with `get_help_article` over MCP. Workspace exports include articles.
- If your server sends and receives email, forward `support@` to the address in **Settings > Workspace**. Each person's emails go into one conversation, and your replies go back by email.
- Visitors can rate a conversation Good or Bad when it closes after a reply. Turn it on in **Settings > Appearance** with **Ask how the conversation went**. You'll see the rating in the conversation and in **Analytics**. The API returns `rating` on the `closed` message and `ratings` in analytics.
- In **Settings > Automations**, you can assign new conversations to online teammates in turn, label them by starting page and alert the team about long waits.
- In **Settings > History**, owners can see who changed team access, allowed sites, API keys and webhooks, and who exported the workspace. `GET /audit` returns the same history.
- On self-hosted servers, owners can select **Check for updates** in **Settings > Workspace**. Dinghy checks GitHub only on request.
- The widget speaks German and Portuguese.
- In the **All open** filter, set **Order** to **Newest activity** or **Longest wait**. `GET /conversations` accepts `sort=wait`.
- When you insert a saved reply, Dinghy fills in variables such as `{{ firstName | default: "there" }}` with the visitor's details.

### Removed

- Removed PostHog session replay and screen analytics from the iOS and Android apps.

### Changed

- The README now lists Dinghy Cloud prices.
- The website footer shows the boat at sunset. Its line sways with the waves and stays tied to the anchor.
- The website uses a thin scrollbar with a transparent track.
- The website has a new homepage. It shows the customer rating above the headline, draws the inbox and each feature, charts what a team of 3 pays for each live chat, and shows 9 customer quotes with smaller portraits on a light background. The pricing page shows all four plans side by side, and each comparison page starts with the prices and who each tool suits.
- The logo text on the website moves gently with the boat when you point at it.

### Fixed

- The icon of the mobile apps no longer keeps a count after the last waiting conversation gets a reply somewhere else.
- An email whose subject only starts like an out-of-office answer, such as "Automatic reply does not work", now reaches the inbox. Dinghy dropped it before.
- A reply by email keeps the visitor's own line right above the quote, and more of the lines that German and Portuguese mail apps add there are removed.
- An emailed transcript says when an image or a file is no longer available. It told the visitor to open the chat for it before.
- When **Visitor emails** is set to **Never**, the widget no longer says that you reply by email. It still asks for an email address, so you can reach the visitor.
- The widget's header shows the away text on two lines when it doesn't fit on one.

## [0.87.0] - 2026-12-22

### Upgrading

- If you build the mobile apps yourself, build them again: they use new native modules, the camera and Face ID. They still work with an older server, without the alert choices.

### Added

- Each operator chooses the conversations that alert them in a workspace: all, their own and unassigned, or only mentions. They can also pause alerts while they are away. Both are in **Settings > Notifications**, on the web and in the mobile apps, and `PATCH /v1/operator/workspaces/{workspaceId}/alerts` takes `scope` and `pauseAway`. Alerts stay as they were until an operator changes them.
- The mobile apps show new messages, typing and teammates' changes at once, over the same stream as the web app.
- The mobile apps show suggested replies, to edit, send, discard or send back with a request.
- In the mobile apps, operators can snooze and label a conversation, hand it to the team, email its transcript and delete it. They see which teammates have it open.
- The mobile inbox lists closed conversations and marks snoozed ones and labels. A long press selects conversations to close, assign, label, delete or mark read together.
- The mobile apps send files, camera photos and up to 10 photos at once, mention teammates in notes, zoom into images and write to a contact outside a chat.
- An iPhone alert has a Reply field. The icon of the mobile apps shows how many conversations wait for a reply.
- The mobile apps can lock with Face ID, a fingerprint or the phone's passcode.
- On a wide Android tablet, the app shows the list and the conversation side by side.

### Changed

- The mobile apps open to the last inbox and the chats on the phone, also without a connection, and a long conversation shows its newest messages first. Tabs keep their place.
- The server keeps one connection to Apple for its push alerts, where it opened one for each alert.

### Fixed

- An operator who answers in a mobile app counts as online in the widget.
- A conversation opened from an alert no longer says that nobody owns it before it loads.
- Push alerts group by conversation on an iPhone. The conversation on screen shows no alert, and reading one removes its alerts.
- Signing out of a mobile app removes its drafts, unsent replies, saved chats and alerts from the phone. A member who leaves a workspace loses its chats there too.
- The mobile apps shrink a photo that is too large to send. They refused it before.
- On an iPhone, the operator web app no longer zooms in when you tap the field that asks a bot to change its draft.

## [0.86.0] - 2026-12-22

### Added

- `replyTo` on a message has `image`, with the `url`, `width` and `height` of a quoted image, or null. It is in the operator API, the widget API, webhooks and MCP.

### Fixed

- A reply to an image shows that image in its quote, in the widget, the operator app and the mobile apps. It showed only the word "Image" before.

## [0.85.0] - 2026-12-22

### Upgrading

- The server no longer starts when `DATABASE_URL` or `WORKER_DATABASE_URL` names a superuser, a role with BYPASSRLS or the role that owns the tables. The install files use the right roles already. With a database of your own, use the `dinghy_app` and `dinghy_worker` roles that `chat migrate` creates.

### Changed

- A visitor can send up to 10 images or files a minute and 100 MB a day. One address can send 500 MB a day, and one workspace's visitors 5 GB a day. An email's attachments count too.
- A contact holds up to 200 attributes and 16 KB of them. The API and MCP refuse a write that would pass either with `attributes_full`, and a host token that would pass them signs the visitor in without its attributes.
- An import leaves out the files past 50 for one message or 200 for one page of the old tool, and lists them in its summary. Importing again brings them.
- An invite to an account with two-step sign-in adds the account to the workspace after the code, not before it. `POST /v1/invites/open` then answers `workspaceId: null`.
- `chat restore` refuses a file that is not encrypted when you pass `BACKUP_PRIVATE_KEY`.
- Dinghy sends one address at most 10 emails a day from a workspace, and skips the ones past that. One workspace's visitors get at most 5,000 a day, and the ones past that wait.
- The links and reply addresses in a visitor's emails stop working when the visitor's email address changes.
- The page that connects an app names the site the app returns to when that differs from the app's own site or is not this computer. A request that is not valid shows a button instead of returning to the app's site at once.
- The limit of 60 sends a minute for an API key now counts sends through MCP too. On Dinghy Cloud, a key holds up to 10 event streams or `wait_for_events` calls at once, and they no longer count toward the operators' streams.
- MCP marks the tools that change the widget, add a webhook, start a campaign or write to visitors, so an AI client can ask you first.
- `chat import` names the members who already have an account on the server and stops, until you pass `--link-members`. Members come in with email alerts off.
- The install check, `verify_install` in MCP, says that a page tried to load the widget from a site that is not allowed, and to add it only if the site is yours.
- `chat setup` never replaces a backup key that is already saved.

### Removed

- The browser sign-in at `/operator/native-sign-in`, with `POST /v1/auth/native/authorize` and `/v1/auth/native/exchange`. No released version of the mobile app used it.

### Fixed

- Canceling an import stops the file downloads that are still waiting.
- A large tawk.to export no longer slows live chat while it is imported, and an import reads it once, not once for each page.

### Security

- A long line of dashes in an email from a visitor can no longer keep the server busy.
- Entering wrong codes from sign-in emails locks the code entry for longer each time, up to 4 hours.
- One address gets 3,000 widget requests a minute, refused ones included, and shows up to 200 tabs in a workspace's live view.
- A workspace whose webhook receivers or linked pages are slow no longer takes every slot from the others.
- `chat import` reads a large file faster, and refuses one past its size limits.
- An address that keeps sending unknown API keys gets a 429 for a minute, before the database is asked.
- Webhooks and link previews refuse four more ranges of IPv6 addresses that can lead to a private network.
- On Dinghy Cloud, a subscription whose payments are paused in Stripe counts as unpaid.
- On Dinghy Cloud, the app loads PostHog from Dinghy's own server and takes no script from another host. Session replays no longer show the workspace's and the operator's name or picture in the sidebar and the tab's title.
- A campaign's page address with many `*` can no longer slow a visitor's browser.
- `chat restore` and the other `chat` commands read a workspace's tables as the role that owns them, never as the Postgres administrator.
- `scripts/upgrade-postgres.sh` starts the Postgres version it leaves from the image that `compose.yaml` pinned, by digest.

## [0.84.0] - 2026-12-21

### Added

- The website and operator guide now link to [Dinghy Chat on the App Store](https://apps.apple.com/app/id6836451908) alongside Google Play.

## [0.83.0] - 2026-12-20

### Added

- In **Settings > Notifications > Visitor emails**, owners and admins can email visitors about unread replies after 1, 5, 15 or 30 minutes, or choose **Never**. The default stays at 5 minutes. Conversation transcripts keep their own setting.

### Changed

- On iOS and Android, Dinghy Cloud asks before sharing screen views and session replays with PostHog. The app hides text and images. During replay, Android skips the fade between the inbox and a chat to keep messages hidden. Self-hosted sessions send no analytics.

## [0.82.2] - 2026-12-20

### Fixed

- In Settings, the weekly hours stay visible when you type a new opening or closing time.

## [0.82.1] - 2026-12-19

### Fixed

- In the web inbox, saving a draft no longer erases letters or spaces typed just after a pause.

## [0.82.0] - 2026-12-19

### Changed

- Deleted messages disappear from the visitor’s chat widget instead of showing a “Message deleted” placeholder. They still appear as “Message deleted” for the team in the inbox.
- The homepage lets you open Dinghy’s own support chat and links to the load test for self-hosting. The homepage and pricing page use more of the screen on desktop.
- The homepage’s first screen says that Dinghy is open source, and links to self-hosting and GitHub. The agent prompt is a button. Campaigns share one section, the questions are a plain list, the Cloud plans have a row each, and the page is shorter on a phone.
- On a phone, the homepage’s chat button moves into the header, where it no longer covers text.

### Fixed

- On mobile, returning to the app with a conversation open (or receiving a push notification for it) refreshes the thread immediately instead of waiting for the next poll.
- In the web composer, making a bulleted or numbered list (or code block) from selected lines separated by Shift+Enter now formats only those lines instead of wrapping the whole paragraph.
- On the homepage, the gulls no longer fly across the text, and the chat button no longer covers the email address in the footer.
- The homepage’s agent prompt button no longer says the prompt was copied when the browser blocks the copy. It shows the prompt, selected, to copy by hand.

## [0.81.2] - 2026-12-18

### Security

- The Dinghy image now uses Debian Slim on AMD64 and ARM64. The database stays on PostgreSQL 18. This release includes the changes from 0.81.0 and 0.81.1, whose images did not pass the release checks.

## [0.81.1] - 2026-12-18

### Security

- The Docker image now uses Node.js 24.24.0. The image checks blocked 0.81.0 before publication, so this release also includes all the changes listed under 0.81.0.

## [0.81.0] - 2026-12-18

### Changed

- On mobile, edit messages and private notes in the conversation without losing a draft. Tap a visitor detail to copy it, or share the full page as text.
- On mobile, search and reply controls move with the keyboard. Copy link moved out of the message menu. It remains in the conversation menu.

### Fixed

- In the web inbox and chat widget, long lines in code blocks wrap to fit the message bubble.
- On mobile, inline code wraps without a shaded gap. Message info has dividers only between rows, and the visitor header uses one continuous sky.
- On iPhone, a message that wraps no longer leaves an empty space at the bottom of its bubble.
- On iPhone, the tab bar sits close to the bottom of the screen, with less empty space under it.
- In the iPhone and Android apps, the loading indicator of a conversation is in the middle of the log, not above the reply box.
- On desktop, the cross that clears a search, and other controls that the browser draws itself, show a pointer.
- Opening a conversation scrolls all the way to the bottom of the newest message and its receipt, and stays there as the reply box or message content grows.

## [0.80.0] - 2026-12-12

### Added

- Dinghy Cloud now offers three monthly plans per workspace. Cloud includes 5 teammates and 5 GB for $9, Cloud Plus includes 15 teammates and 25 GB for $19, and Cloud Business includes 50 teammates and 100 GB for $39. Existing $9 workspaces get 5 GB at the same price. For more than 50 teammates or 100 GB, [contact us](mailto:hello@dinghy.chat).

### Changed

- The pricing page shows Cloud and self-hosting side by side. Open a question for details about billing, storage or team limits.
- The Inbox shows all conversation filters without scrolling when the window has enough space.
- The server makes fewer database calls during bursts of visitor messages. The capacity check now reports push delays and counts alerts still waiting for recipients.

## [0.79.0] - 2026-12-12

### Added

- Migration 0142 adds a trigram index for company searches. Contact lists include exact totals on the first page. CSV exports accept the same filters as the lists.
- Open the conversations behind the Inbox count, save filtered views in this browser, and hand off selected waiting conversations with a private note before going away. The bulk API supports handoff.
- Inspect conversations without a first reply in Analytics, read the charts as tables, and open replies from campaign results.
- Business hours uses the same clock and calendar as Campaigns. Mark holidays as closed, copy opening hours between days, and preview the widget when the team is away or closed.

### Changed

- Search keyboard shortcuts by action or key. The shortcut list distinguishes keys you press together from keys you press in sequence.
- Notifications names the missing service for each channel. Hovering highlights only the button. Select anywhere on the row to open the setup instructions. You can also preview the chime without changing your sound setting.
- Settings > Import shows sources in a grid. Each source has setup instructions, a connection form or file drop area, and a review step. Return to the grid from any step without stopping a running import.
- Create and edit labels in a dialog with a color palette and a live preview. Dashboard delete actions use a trash icon.
- Saved replies open in dialogs with the same rich text editor as the Inbox. Search by shortcut or text and use the trash icon to delete a reply.
- In Settings > Bots, API & webhooks, create API keys and add or edit webhooks in dialogs. Select webhook events by category or individually. The action buttons stay visible as you scroll.
- Install shows separate checks for a site loading the widget and the first visitor message, with the two installation methods in one switch.
- Appearance keeps the chat button in view below the sample conversation. Pick a color from the palette or enter a hex code.
- The operator app shows wait times, optional compact navigation, and the workspace and page in the browser tab. Visitors counts active tabs, groups known contacts and lets operators filter by page and source. Map dots show a single hover card. Visitor actions fit on one row.
- Setup separates test messages from site connections. Campaigns show their trigger, sender and live edits before launch. Campaign rules let you search for time zones, countries and languages, and choose a unit for each duration. Schedules check the end date. Business hours also supports time zone search. The calendar and time picker follow the dashboard theme in schedules, rules and end dates, including the scrollbars for hours and minutes. Analytics separates outreach from service. The daily chart fills its card and shows each count above its bar on hover. Conversation reports show names, dates and status together.
- Settings now show alert scope, team availability, label counts, searchable saved replies, bot modes, recent webhook deliveries and upcoming Cloud billing events.
- One workspace can use up to 19 of a worker's 20 alert slots. Another workspace can still send an alert when those 19 sends stall. The optional Prometheus endpoint now reports alert delays, retries and failures.
- The phone inbox opens after the first 100 conversations. Use Load more for older ones. Web and phone inboxes can reuse earlier results when the first page covers all changes. The conversation list accepts an optional `changesAfter` cursor.
- The web inbox now saves unconfirmed replies, notes and files in this browser for recovery within 24 hours. Open the conversation to check delivery, retry or discard. Signing out clears saved sends.
- The newest page of a conversation (`before=end`) includes a `sync.cursor`. Pass it as `changesAfter` to get new messages, edits, deletions and updated quotes.
- Public guides, comparisons and tools link to the next task. Articles share heading styles and section spacing. The site loads the calculator and price selector scripts only where needed.
- Public page titles line up with their content. Lists, comparisons, templates and tools use the same width as the pricing plans. Articles keep a narrower text column.
- The first section of each documentation page lines up with both sidebars.
- The pricing page explains the Cloud limits. The widget page shows a sample conversation. The blog groups posts by topic. The public site centers Pricing, Docs and Blog in the desktop header. Older mobile browsers show the links in a second row. The waves and boat appear while the animation loads.
- The tools clear old results after invalid input and keep email and WhatsApp drafts out of the page address. The WhatsApp generator accepts typographic dashes. Calculator links save numbers such as `1e3` as `1000`.
- Each entry in What's new that lives on one page has a button that opens it, such as "Open Settings > Business hours". The button shows only when the operator can open that page. Older entries now say what the operator can do, such as "Get new messages in Telegram" in place of "Alerts in Telegram".

### Fixed

- The dashboard explains when its address differs from the server’s public URL, including during two-step sign-in setup.
- Contacts exports follow the selected search and filters across pages. Exporting everyone who chatted is a separate choice. Open a contact from anywhere on the row. Returning from a contact restores the list.
- Hovering over an action in Business hours or Team settings shows a single tooltip.
- Business hours warns before leaving with unsaved edits. The widget preview respects the server's email settings.
- After a restore, refreshing an expired attachment link in the web inbox removes replies missing from the backup.
- The web inbox can finish loading a long conversation from servers before 0.77.0. If a server switches to a version before 0.59.1 during a load, the phone keeps earlier messages.
- If the web inbox cannot load conversations, it keeps the last list and offers Retry inbox.
- In Contacts, retrying the same text in the open Message window keeps the original message ID. Editing the text sends a separate message instead of confirming the earlier one.
- When a send fails in the web inbox, you can switch conversations and return to retry or discard the message or file. The inbox marks the conversation as Not sent.
- The web inbox catches edits and deletions after a gap in live updates. After a restore, the widget and inbox update read receipts again. The widget no longer announces old replies as new. An open stream sends `ready` after each `resync` replay.
- A slow file deletion or billing request no longer holds up the next batch of alerts and webhooks.

## [0.78.0] - 2026-12-10

### Changed

- Search in the operator app is faster for a visitor's name, email or user ID, and for history imported from another tool. With 50,000 visitors, a search by email takes 12 ms instead of 74 ms. With 50,000 imported conversations, a search for a rare word in them takes 9 ms instead of 356 ms.
- The server keeps a widget key's workspace for 5 seconds and a widget's appearance for 60 seconds, so each message reads the database 3 fewer times. A change in Settings, in billing or through the setup tools still reaches the widget at once. `chat suspend` and `chat free` reach it within 5 seconds, and a suspended workspace's sends are refused at once.

### Fixed

- In the operator app's menus and dropdowns, a mouse that rests on an item no longer takes back the choice made with the arrow keys when the menu changes under it.

## [0.77.0] - 2026-12-09

### Added

- The operator app's user menu has a theme row: device setting, light or dark in one click. The choice in Settings stays, and the two stay in step.
- `GET /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/messages` takes `before`: `end` answers the newest page, and a `seq` the page before it, still in commit order.

### Changed

- **Settings > Business hours** shows the week as one card, a line per day. A switch opens or closes each day. **Add a break**, the plus button, replaces **Add hours**: it splits the day's longest range around an hour off, where **Add hours** added a range from the last closing time to midnight. While the hours are on, the page says whether they make you open now, and until when.
- In the operator app, a long conversation opens at its newest 100 messages and loads the older ones above them, without moving what you read. A conversation of 450 messages opens in 80 ms instead of 295 ms over a 50 ms connection.
- The visitor's details in a conversation load beside its messages, one round trip sooner.
- An idle worker sends a new alert at once instead of after its next look, which came every 2 seconds: the web role wakes it through Valkey. Alerts also go out while the worker is still making the rows for a burst of messages.
- A chat image larger than 2560 pixels on its longest side is stored at that size. A 12-megapixel photo is stored as about 380 KB instead of 2.3 MB.
- The inbox list and search are faster in a large workspace: a page of 50 conversations reads only those 50, and search uses its index. With 50,000 conversations, a list page takes 18 ms instead of 240 ms, and a search 120 ms instead of 580 ms.
- The operator app shows the inbox's first rows after one round trip instead of two: it asks for the last workspace's conversations beside the account. Over a 50 ms connection, the first row shows after 240 ms instead of 340 ms.
- Opening another conversation in the operator app takes about a third less script: the message box is built once, and only the rows that changed draw again. On a slow phone, a switch takes 60 ms instead of 80 ms.
- The operator app's stylesheet is minified, a third smaller to download.
- The chat widget resizes a photo of 1 MB or more to 2560 pixels on its longest side before it uploads it. A 2 MB photo uploads as a few hundred KB.
- The chat widget's script carries its hash in the loader's link, so a returning visitor's browser keeps it until a release instead of checking it again every 5 minutes.
- A live stream's reads no longer wait behind a burst of sends in the same workspace: they have their own 3 connections per workspace, in read-only transactions.

### Fixed

- In the widget, a scroll up just as a reply arrives keeps its place and shows the New reply button. Before, the chat jumped back to the bottom and marked the reply as read.
- An open Campaigns page shows settings that another operator saved, so a save there no longer undoes their pause. Its totals refresh every minute, as a page card's shows and reached goals send no change.

## [0.76.0] - 2026-12-08

### Added

- The website links to the Dinghy Chat app on Google Play. The App Store badge says the iPhone app is coming soon.

### Fixed

- An email alert to an address that refuses mail fails at once instead of retrying. A refused address, such as one at a reserved test domain, is now a warning in the log and no longer an error report.

## [0.75.1] - 2026-12-07

### Fixed

- In the operator app, a long conversation no longer flickers while it opens. It shows once every message has loaded, already at the newest one.

## [0.75.0] - 2026-12-05

### Changed

- The sound for a new message is a short rising chord of three notes, in place of the two-note chime. The widget and the operator app both play it.
- In the operator app, an image or a file you attach, paste or drop waits above the reply box until you press Send, so you can add words or remove it first. It goes before the words, and a note never carries it. A bot's edited suggestion sent with a file goes as your own reply.

### Fixed

- The widget's chat opens at its newest message again, and keeps up with new replies. Since 0.73.0, a card that grew under the visitor's first message could stop the chat from following, so it opened at the oldest message.

## [0.74.0] - 2026-12-04

### Changed

- Check in **Settings > Import** says what it found in a sentence, such as "Found 100 contacts and 1 teammate. Dinghy counts conversations as it imports them."

## [0.73.1] - 2026-12-04

### Fixed

- An import from Crisp now leaves out the messages that Crisp's Free plan hides after 30 days. Crisp's API sends them with every letter changed to "x", and Dinghy imported that text. Import again clears the copies an earlier import saved, and the summary lists them once. A message a tool removed or hid no longer shows as an empty line, and an imported conversation with no message left is not listed.

## [0.73.0] - 2026-12-03

### Added

- **Settings > Import** brings contacts, past conversations with their notes and files, saved replies, labels and business hours from another chat tool. Crisp takes a website token. Intercom, Help Scout, Front, Drift, Zendesk, Freshdesk, Freshchat (contacts only), Gorgias, LiveChat, Chatwoot, Papercups and Tidio take their API keys or tokens. tawk.to takes its Inbox export files, and Olark (contacts only) its transcript report. CSV files work for any tool. The import runs in the worker, in a loop of its own, and Import again adds only what is new. The history stays apart from the live inbox and is for your team only. It shows read-only beside the chat, on the contact page, in Contacts and in search. Visitors never see it. Long threads load 200 messages at a time. New routes under `/v1/operator/workspaces/{workspaceId}/imports`, `/imported-contacts` and `/imported-conversations`, and `/v1/imported-files/`. On Dinghy Cloud, imported files count toward storage and go after 12 months. Exports carry the imported history.

## [0.72.0] - 2026-12-03

### Changed

- The visitor widget previews attachments before sending, keeps the reading position on incoming replies, restores drafts in the same tab, and retries interrupted sends on reconnect. The header shows availability and the phone composer has larger touch targets. The desktop panel has more room, messages are grouped by speaker, and the empty chat shows the interactive inbox gull. Opening, closing and email prompts respect reduced motion.

## [0.71.0] - 2026-12-03

### Changed

- A Telegram alert shows the visitor's words as a quote, so the email, country and page under it no longer read as part of the message.

## [0.70.0] - 2026-12-03

### Added

- On Dinghy Cloud, a Telegram alert's button opens the conversation in the Dinghy Chat app when the app is installed. The button links to `/open`, which the app claims through `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`. Without the app, `/open` redirects to the web app. This needs the next version of the app.

### Fixed

- A conversation link that asks the operator to sign in opens that conversation after sign-in, not the Inbox.

## [0.69.0] - 2026-12-03

### Changed

- A Telegram alert shows the message right after the visitor's name, so a phone's notification preview shows the words. The visitor's email, country and page move to the end.

## [0.68.0] - 2026-12-03

### Added

- In the mobile app, an operator with several workspaces selects the workspace name at the top of the Inbox to switch workspaces. A red dot on the workspace logo shows that chats wait in another workspace, and the list shows how many chats wait in each one.

## [0.67.0] - 2026-12-03

### Changed

- A Telegram alert now says who wrote and where they are. It names the visitor, shows their email, country and page, and carries up to 1000 characters of the message. A handoff and a mention name the visitor too.

## [0.66.0] - 2026-12-03

### Changed

- **Connect Telegram** opens Telegram in one click. Before, it showed a second button, **Open Telegram**, that the operator had to select. That button stays for a browser that blocks the new tab.

## [0.65.0] - 2026-12-03

### Changed

- On Dinghy Cloud, both **Get started** and **Sign in** send one email with one link, whichever page you use. An email with an account gets the usual sign-in link, which opens the inbox. Before, **Get started** sent it a note about a signup attempt, and its link opened the workspace setup. An email with no account gets the signup link from either page. Before, **Sign in** sent it a note that pointed to the signup page.
- On Dinghy Cloud, the signup page and the sign-in page share one limit of 10 signup links per client address an hour.

## [0.64.0] - 2026-12-03

### Added

- Operators can get their alerts in their own Telegram chat. In **Settings > Notifications**, **Connect Telegram** opens the bot, and the chat then gets visitors' messages, handoffs and mentions, with a button that opens the conversation. A self-hosted server turns it on with a bot from @BotFather in the new `TELEGRAM_ALERT_BOT_TOKEN` setting.

## [0.63.0] - 2026-12-02

### Changed

- On Dinghy Cloud, the admins' Telegram notice for a first payment is titled **New customer**. It names the owner, the amount the first invoice charged, and the promotion code or coupon with what it takes off, such as `100% off for 12 months`. The notice for a new signup says it waits for payment.

## [0.62.1] - 2026-12-02

### Fixed

- The widget's unread badge and `on("unread")` count a reply within a minute when an operator reopens a closed conversation and replies, even if the operator closes it again. Before, a page with no open conversation showed the reply only after a reload or a tab switch.

## [0.62.0] - 2026-12-02

### Added

- The mobile app's full-screen image viewer has a share button next to the close button. It opens the phone's share sheet, which has **Save Image** to put the image in Photos.

## [0.61.0] - 2026-11-30

### Added

- Search results in the inbox mark the words they matched, start the preview near them and count the matching messages. A conversation opened from a search opens a find bar at the newest match. **F**, or **Find in this conversation** in the **…** menu, opens the find bar in any conversation, to step through the messages that hold some words.
- When you scroll up in a conversation, a new message no longer moves you down. An arrow takes you back to the newest message, with a dot when one came in below.
- The mobile app's inbox search also finds closed conversations and words in messages, marks them and counts the matches. A conversation opened from a search, or **Find in this conversation** in its **…** menu, shows a find bar that steps through the matches. An arrow takes you back to the newest message when you scroll up.
- API: each conversation that `GET /v1/operator/workspaces/{workspaceId}/conversations/search` returns has `matchCount`, the number of its messages and notes that hold the text.

### Fixed

- The mobile app explains when it loses its connection. Text replies stay on the phone and send when the app reconnects.
- When you send a reply in the mobile app, the conversation jumps to the newest message.

## [0.60.2] - 2026-11-27

### Fixed

- An operator app tab that went to the background while it opened now counts as hidden. Before, it kept a live connection and marked the operator online for 30 seconds at a time, so the widget could say "Away, we reply" while the inbox was open in that tab.

## [0.60.1] - 2026-11-26

### Fixed

- The mobile inbox shows one preview per chat, with the latest message.
- A pasted address with no scheme, such as `example.com`, no longer sends its Markdown in a reply from the mobile app.
- A reply that can no longer change shows why in the mobile app's edit sheet, not behind it.

## [0.60.0] - 2026-11-26

### Added

- `Dinghy.nudge({ text, message })` shows `text` in a card above the chat button. The card comes from your page, and nothing goes to the server until the visitor changes or sends the message. A click on the card or the button opens the chat with `message` in the message box, such as an error ID after a failed save.

### Fixed

- A `Dinghy.nudge()` made before the widget's saved look arrived no longer loses the chat button's pulse.
- A card above the chat button is one flat surface, with no bubble inside, and its buttons read in dark mode.
- A message that `Dinghy.open({ message })` put in the message box no longer reaches operators as a typing preview before the visitor changes it.
- After an `open()` made before the widget's saved look arrived, the chat button leaves the tab order while the chat is open.

## [0.59.1] - 2026-11-25

### Fixed

- Database restore switches databases atomically. A stopped restore cannot leave the configured database name missing.
- Operator edits and deletes take locks in the same order as visitor replies to prevent deadlocks.
- A visitor who signs in keeps their read receipts when their chat histories merge.
- The mobile inbox includes older open conversations in its list and search. Open threads fetch new and changed messages from servers that support incremental refresh.

## [0.59.0] - 2026-11-25

### Added

- An operator's reply shows a card for its first bare link: the page's title, a small thumbnail and the link's hostname. The composer shows the card before the reply goes, and a ✕ removes it for as long as the draft lasts. The server fetches the page and its image from public addresses only, with a 5-second limit. A workspace may ask for 30 cards a minute, and the route answers 429 past that, or 503 while the server already fetches 4 pages. `POST /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/link-preview` returns a card, and the reply route takes it back as `linkPreview`. Messages in the operator app and the widget carry `link`. Webhooks, API keys and MCP get no `link`.

### Fixed

- On Dinghy Cloud, an edit or a delete of a reply in a welcome chat now reaches its copy on the other side.

## [0.58.0] - 2026-11-25

### Added

- Dinghy Cloud's Stripe Checkout shows an "Add promotion code" field, so a code made in the Stripe dashboard can give a customer a discount, such as a free first month.

## [0.57.0] - 2026-11-24

### Added

- A visitor who chatted signed out and then signs in on the same browser keeps that history: the widget sends its old browser token once, with `POST /v1/widget/{key}/me/merge`, and the server moves the anonymous visitor's conversations, messages, pages and events into the signed-in visitor, then deletes it. The signed-in visitor keeps its name, email and attributes.
- A contact's `sameEmail` lists the conversations of other visitors with the same email, ignoring case, with `visitorId` and `signedIn`. Nothing is merged. The contact page, the thread's side panel and the mobile app show them, and a visitor who was not signed in is marked "Not signed in". The MCP tool `get_contact` returns them too.
- In the mobile app, a thread shows "2 other conversations" above its first message when the visitor has others, and the visitor sheet lists them.
- `chat demo <workspace-id> --yes` replaces a workspace's conversations, contacts, labels and saved replies with the Harbor Coffee demo, for a demo or app review account. It leaves campaigns as they are, and refuses a workspace that cannot take new messages. Without `--yes`, it prints what it would do.

### Changed

- In the iOS app, the inbox's chat list scrolls behind the search bar and the tab bar, as on the other tabs, and the clouds behind the bar are gone.

### Fixed

- In the mobile app, a conversation opens at its newest message at once, instead of starting at the top and scrolling down. Pull to reload is gone from the thread, as the live stream keeps it current.
- In the mobile app, a conversation's unread dot goes away in the list after the operator opens it.
- In the mobile app, the harbor picture in the visitor sheet reaches the top edge, with no white band above it.
- In the iOS app, the reply field shrinks back to one line after a send, and the composer reads the keyboard state again when the app comes back from the background, so no gap stays below the field.

## [0.56.0] - 2026-11-24

### Added

- The MCP server has prompts: `install`, for a Full access connection, with the optional arguments `framework` and `site`, and `answer_chats`, for every connection. Claude Code shows them as `/mcp__dinghy__install` and `/mcp__dinghy__answer_chats`.

### Changed

- The MCP server's instructions name the connection, its access and whether its replies are drafts, and say how to answer chats and, with Full access, how to install.
- An MCP tool call with bad arguments answers every problem at once, such as `clientId: Required. reason: Required.`, instead of only the first field.
- A Full access tool called with a Chats connection answers that it needs Full access, instead of that the tool does not exist.
- A Full access connection lists the install and webhook tools first, so a client that keeps only the first 40 tools, such as Cursor, keeps them.
- The MCP tool list is about a sixth shorter: a schema with the format `uuid`, `email` or `date` no longer repeats it as a long `pattern`.
- A request to `/v1/mcp` or `/v1/events` with no `Authorization` header answers 401 with a message that asks for one, instead of saying the key is not valid.

## [0.55.0] - 2026-11-24

### Changed

- The line under the chat says "Live chat by Dinghy", or "Chat en direct par Dinghy" and "Chat en vivo por Dinghy", and every chat shows it. It is no longer faded, so its text has at least 4.5:1 contrast in the light and dark themes.

### Removed

- The switch in Settings > Appearance that hid the line under the chat, the `branding` field of the widget settings API, the tag's `data-branding` attribute and the `branding` option of `init`.

### Upgrading

- The migration drops the `branding` column of `widget_settings`. The widget ignores a tag's `data-branding`, and the API ignores a `branding` field. In TypeScript, remove `branding` from the options of `init`.

## [0.54.1] - 2026-11-24

### Fixed

- The sign-in email and the other plain emails use near-black text at 14px with the mail app's own paragraph spacing. Before, their navy text showed as pale blue in dark mode.

## [0.54.0] - 2026-11-23

### Changed

- `GET /v1/operator/me` answers `deleteConfirmation`: `email` when a link sent to the account confirms its delete, or `typed` when the delete happens at once after the operator types their email. The app and the web app read it, so the app review account's delete no longer offers an email link.
- For 10 minutes after the app review account's delete, its sign-in code is refused, as for a deleted account. The account then signs in again for the next review.

## [0.53.0] - 2026-11-23

### Changed

- **What's new** opens as a sheet on the right, with each day's date in full and the full changelog link at the bottom. Its sidebar icon is a gift.
- While nobody is on the site, Visitors shows a pixel sonar that sweeps and pings. Analytics with no conversations shows a lighthouse whose light sweeps the sea, in place of the gull and its pilings.

### Fixed

- On a screen from 761 to 1000 pixels wide, the top bar keeps two rows: the workspace and the icons, then the sections. Before, Get started and the operator's avatar fell to a third row.
- On Dinghy Cloud, the founder's contact in a new workspace has a company, a country and a last seen time. The new owner's contact in Dinghy's workspace has their workspace as its company.

## [0.52.0] - 2026-11-23

### Added

- **What's new** in the sidebar lists the changes a team notices, in plain words, with a red dot until the operator opens it. The browser remembers what each operator saw. The same list is at [dinghy.chat/changelog](https://dinghy.chat/changelog/).
- On Dinghy Cloud, owners have a **Billing** page in Settings, with the plan, its price and state, the usage, the card that pays and the recent invoices. `GET /v1/operator/workspaces/{workspaceId}/billing/details` answers the price, the card and the invoices. Stripe's portal returns to the page.
- Contacts answer `pictureUrl`. On Dinghy Cloud, the founder's contact in a new workspace shows the founder's picture, as its welcome chat does.
- With no conversations yet, Analytics shows the gull watching pilings rise and fall like a bar chart.

### Changed

- Every email from Dinghy has an HTML version that puts each link behind its words, such as "sign in to Dinghy". The plain text keeps the address after the words.
- **Get started** shows the next step, and inviting a teammate is optional, so it leaves the count. The test chat step reads "Send yourself a message from your site".
- The welcome chat shows the contact panel beside it.
- A chart with nothing counted yet, such as Visits, shows a grey placeholder.
- A signed-in operator who opens `/signup` with a workspace goes to the app. **Add a workspace** in the workspace menu still adds one.
- After sign-in, an emailed link to a page, such as Settings > Billing, opens that page.

### Fixed

- The buttons in the billing banners have their style again.

## [0.51.0] - 2026-11-23

### Added

- The Dinghy mobile app for iOS has the Inbox, conversations, Contacts, Visitors, Analytics and Settings. A reply written without a connection waits on the phone and sends when the connection returns, and an operator can delete their account from Settings.
- Conversations in the operator inbox list and search results have `subject`, the first line of their first message, and `hasReadyDraft`, true when a bot's draft waits for review.
- The website has install guides, use cases, comparisons and articles, including how to send proactive chat messages and read site analytics.

### Changed

- **Close** opens the next conversation in the list, as Shift+E does, or no conversation when no other is left. It stays on the conversation while a reply is still sending or failed, so the reply can be retried.
- The red dot on the operator app's favicon, which shows that conversations wait for a reply, sits on the icon's corner with a clear gap around it, so it is easier to see in the tab.

## [0.50.0] - 2026-11-21

### Added

- **Ask to change** under a bot's draft: an operator types what to change, such as "shorter" or "in Spanish", and the bot that wrote the draft answers with a new draft that takes its place. Dinghy runs no AI: an owner or admin turns on **This bot can rewrite drafts** for a key in **Settings > API & webhooks**, and the bot gets `draft.change_requested` by webhook, `GET /v1/events` or `wait_for_events`, and answers with `reply` and `changeRequestId`. See [Agents](docs/agents.md#ask-to-change).

### Changed

- The MCP tool `wait_for_messages` is now `wait_for_events`. It answers `{ events, cursor }`, where each event has a `type`: `message.created`, with what each item of `messages` held, or `draft.change_requested` for the key's own drafts. Rename the tool in your bot.

## [0.49.0] - 2026-11-21

### Changed

- The app review account set by `APP_REVIEW_EMAIL` deletes at once, with no email link. The delete signs it out on every device, turns off its two-step sign-in, and keeps the account and its workspace for the next review.

## [0.48.0] - 2026-11-21

### Added

- `APP_REVIEW_EMAIL` and `APP_REVIEW_CODE` give one account a fixed sign-in code for the Dinghy app, so an app store's reviewer can sign in without its mailbox. Both are optional, and no code goes to that account's mailbox.

## [0.47.0] - 2026-11-21

### Changed

- A click on a conversation in the Inbox puts the caret in the reply box. J and K still leave it in the list.
- In a conversation, one line under an outbound message says who sent it, such as "Sent as Julien by Welcome bot · 20:12", and the receipt follows it.

### Removed

- The chat's menu and its **Turn off automatic messages** item. Visitors misread it, and an annoyed visitor can still be blocked. Campaigns and API keys no longer check an opt-out, and the `optedOut` condition, the `opted_out` status reason and error, and `POST /v1/widget/{key}/opt-out` are gone. An upgrade rewrites a saved rule on `optedOut` to one with the same answer, and messages the opt-out cancelled now read `cancelled_by_request`. An export file from 0.46.0 or before does not import. The emails' own stop link stays.

## [0.46.0] - 2026-11-19

### Added

- Operators can receive conversation alerts on their phones when their server has Apple or Firebase push credentials.
- The native mobile app can sign in with a short email code, followed by an authenticator or recovery code when two-step sign-in is on.

## [0.45.0] - 2026-11-19

### Added

- Operators can sign in to the native mobile app through an explicit browser confirmation and a one-time proof-key exchange.

## [0.44.0] - 2026-11-18

### Changed

- The site's numbers (visits, page views, chat rate, busiest moment, top pages and sources) moved from **Visitors** to **Analytics**, under the same 7, 30 or 90 days as the support numbers. **Visitors** shows only who is on the site now. `GET .../visitors/stats` no longer takes `days=1`, and its default is now 30 days.

### Fixed

- A long page title no longer runs out of its tile on **Visitors**.

## [0.43.0] - 2026-11-18

### Changed

- **Visitors** shows a change against the period before only once Dinghy has counted the site for that long, so a new site's first weeks no longer show large false rises. `GET .../visitors/stats` returns those numbers as one `previous` object, or null, in place of `visitsBefore`, `pageViewsBefore` and `chatsBefore`.

## [0.42.0] - 2026-11-18

### Added

- **Visitors** has an **Over time** section: visits, page views, the chat rate and the busiest minute for the last 24 hours, 7, 30 or 90 days, each against the period before, with the top pages and sources. Dinghy counts each hour with no cookie and no stored ID, and keeps the hours 182 days in a new `site_hour` table, which the worker fills from Valkey about once a minute.
- **Visitors** has a **Waiting** filter, and a visitor whose message has no reply shows how long they have waited. A small chart of the last hour sits next to the count of people on the site, and the tiles under the map add **Countries** and **Devices**.
- `GET /v1/operator/workspaces/{workspaceId}/visitors/stats` returns those numbers, and `/visitors/live` returns `lastHour` and each chatting visitor's `waitingSince`.

## [0.41.1] - 2026-11-17

### Fixed

- The Inbox's filter card no longer loses its left edge when the conversation list is narrow. The card now opens over the page, lined up with its button.

## [0.41.0] - 2026-11-17

### Changed

- The Inbox's empty states have a pixel gull on a mooring post in place of the boat. It sleeps when every conversation is closed, looks through its telescope when a search or a filter finds nothing, and watches for the first message once the widget is installed. Each state says the same in words, and the gull keeps still when the system asks for less motion.
- A new workspace whose widget is not installed shows a board in the Inbox: an owner or admin writes on it, and a test visitor's conversation arrives in the list, with its **Test** label. The gull carries the first message of an empty inbox to the list.

## [0.40.0] - 2026-11-17

### Changed

- Dinghy Cloud costs $9 a month per workspace instead of $7. The landing page, the terms, the operator guide and the dashboard's payment prompts say the new price.

## [0.39.0] - 2026-11-17

### Added

- **Duplicate** saves a copy of a campaign as a new draft and opens it. It is the main button on an ended campaign, and in the ⋯ menu of the others. The copy drops an end date already past and a sender who left the workspace.

### Changed

- A campaign that can't change, because it ended or because a member opens it, shows each part as a sentence instead of fields that look editable. An ended campaign opens on **Results**, which comes first, and its header says when it ended.
- A campaign's delivery summary also says when it emails an unread message, when the message expires and when answers stay unassigned. Its rules show the end time as well as the date.

## [0.38.0] - 2026-11-16

### Added

- Delete a campaign that never sent a message, such as a draft or a trial run, from its ⋯ menu or its row in the list. Test messages do not count. One that sent keeps its results, so it can only end. API: `DELETE /campaigns/{id}`, `dinghy.campaigns.delete()` and the MCP tool `delete_campaign`.
- Each campaign in the list has a menu to rename it, and to delete it while it never sent a message or end it once it did.
- A saved draft campaign saves itself as you type.
- **Contacts > Attributes and events** lists the attributes and events your app sends about the 1,000 contacts seen last, with how many have each, when it was last seen and the campaigns that read it. The campaign editor suggests the same names. API: `GET /contact-fields`.

### Changed

- **Go live** asks first, with what the campaign will do.
- The campaign editor's buttons are **Save** and **Go live**, with **Send me a test**, **Copy as code**, and **Delete campaign** or **End campaign** in the ⋯ menu. On the Campaigns page, **Pause all campaigns** moved to the ⋯ menu and shows only while a campaign is live.
- A campaign's sender reads "Whoever saves it (now you)" in place of "The person who saves it", and its A/B variants show their shares in percent.
- The phone preview of a campaign shows the top of a phone, the name shows a pencil to rename it, and the message says which visitors get each translation.
- Simpler words across the Campaigns page and the templates.
- The landing page, the README, llms.txt and the operator guide cover campaigns, outbound messages, server events and the SDK.

### Fixed

- A campaign's delivery summary said it waits for an open conversation, when it waits for the open conversation to close.

## [0.37.0] - 2026-11-16

### Added

- Campaigns: a saved rule that sends outbound messages, as one JSON object with an audience, a trigger, a message with variables, buttons and translations, a presentation, a delivery and rules. The trigger is `match` (when a contact starts to match the audience), `schedule` (once, daily, weekly or monthly), `event`, `page` (seconds on a page that matches a URL, in the browser) or `api`. The rules are a frequency, business hours, a send window on the visitor's clock, an end date, `exitWhen` and a goal, and `variants` adds A/B variants and a control group. `delivery.emailIfUnread` emails an unread message after a time. A new campaign is a draft, and only pause, resume and end change its status, so an upsert from a deploy never resumes a paused campaign. Results count per day and variant: contacts reached, sent, delivered, read, replied, dismissed, clicks by button value, goals reached and conversations started. [Campaigns](docs/campaigns.md) has the details and recipes. API: `/campaigns`, by ID or `by-key/{key}`, with `/pause`, `/resume`, `/end`, `/results`, `/send`, `/test` and `/estimate`, `/campaign-settings`, and the `campaign.updated` webhook and event.
- Rules for every campaign: **Pause all campaigns**, apart from pausing the bots, which shows who paused them, and at most one campaign message per visitor in a gap of hours, 24 by default.
- Server events: your server tracks a fact about a contact, such as `export.finished`, with `POST /track`, `dinghy.track()` or the MCP tool `track_event`. Dinghy keeps a count and the first and last time per contact and name, never the properties, and an `id` counts a retry once. Conditions read `events.<name>.count` and `events.<name>.lastAt`, and an `event` campaign runs on the name.
- Visitors can turn off automatic messages in the chat's menu. Off, campaigns and API keys send them no outbound message, those that wait are cancelled with `opted_out`, and a send answers 409 `opted_out`. A member can still write by hand. Conditions read `optedOut`. API: `POST /v1/widget/{key}/opt-out`, and `optedOut` on the widget's visitor.
- Outbound messages have the new `statusReason` values `opted_out`, `audience_unmatched`, `frequency_capped`, `goal_reached`, `outside_business_hours`, `outside_send_window`, `campaign_paused`, `campaign_ended` and `control_group`.
- `@dinghy-chat/sdk` has `dinghy.campaigns` (`list`, `get`, `create`, `upsert`, `update`, `pause`, `resume`, `end`, `results` and `send`, by key or `{ id }`) and `dinghy.track()`.
- MCP tools for campaigns: `list_campaigns`, `get_campaign`, `get_campaign_results`, `send_campaign` and `track_event` for every key, and `upsert_campaign`, `pause_campaign`, `resume_campaign` and `end_campaign` for Full access keys.
- A **Campaigns** page in the operator app: the list with status and results, an editor with a live audience count, "would have sent to N people in the last 7 days" and a live preview in light and dark, per language and at phone width, **Send a test to me**, which names the rule that would hold a real message, and **Copy as code**.
- The widget runs page campaigns, and `message:received` carries `outbound.campaignId`.

### Changed

- When a conversation closes again, its transcript email holds only the messages since the last transcript the visitor got, in place of the whole conversation. **Email transcript** still sends the whole conversation.
- A transcript email holds the newest messages that fit, at most 100, so Gmail does not cut it and hide the link to stop the emails. It says how many earlier messages are in the chat.

## [0.36.0] - 2026-11-16

### Changed

- Each API key and connected app has one **Permissions** button in Settings > API & webhooks. It opens a dialog with the key's access level, its replies and its permissions, saved together, in place of a menu for each. The row lists what the key may do.

## [0.35.0] - 2026-11-16

### Upgrading

- A visitor's `externalId` is now `userId`, in every route, field, webhook and MCP tool, and in the export.

### Added

- Outbound messages: your server, an AI agent or a member can send a message to one visitor before any conversation, with `POST /outbound-messages`, the MCP tool `send_outbound_message` or the **Message** button on a contact and in Visitors. It waits on the contact and goes in a conversation only when the visitor answers, or at once with `startConversation: "now"`. It takes buttons, a sender (a member, the team or the key), `assignOnReply`, `ifConversationOpen`, a `dedupeKey` that also cancels it, `metadata` of your own, `delay` or `sendAt`, `unless`, `expiresAt` or `expiresIn`, and `sendEmail`. Its status and the reason it waits are on the contact page, in the API, which lists them by visitor, user ID, dedupe key, status or key, and in the new `outbound_message.*` webhooks, `outbound_message.clicked` included.
- `PUT /contacts/by-user/{userId}` creates or updates a contact by your own user ID, and the MCP tool `upsert_contact` does the same. Attributes merge key by key, and the later write wins, from this route or a host token.
- Contacts lists the people your server created or sent a message to when **Has chatted** is off, and takes a filter on their fields.
- An API key can get the permissions **May send as a member** and **May email visitors**, in Settings > API & webhooks. A key needs the second to send an outbound message with `sendEmail: true`.
- The widget shows outbound messages as a badge, a card above the launcher or the open chat, and has `Dinghy.nudge()`, `Dinghy.state.visitorId`, `Dinghy.state.nudging` and the events `visitor`, `nudge`, `outbound:read` and `outbound:dismissed`.
- `@dinghy-chat/sdk`, a typed client for your server: the whole operator API, outbound messages, contacts, the event stream, host tokens and webhook checks.

### Changed

- A host token's attributes merge into the contact's key by key, in place of replacing them all.
- Analytics count the conversations the team started, and their reply time starts at the visitor's first message.
- The public promise changes: Dinghy stores a visitor who never chatted only when your server creates them or sends them a message.

## [0.34.0] - 2026-11-15

### Changed

- In the operator app, Shift+E closes a conversation. E alone did it before, so one stray key could close a chat.
- A click on **Reply** or **Note** above the message box, or on **Reply** in a message's menu, puts the cursor in the box.
- With Shipmail set, the worker reads the mailbox when it starts and once an hour, not each minute, and at once when a workspace whose replies it kept opens again. Shipmail gets about 24 calls a day, not 1,440. A reply whose webhook delivery failed for good comes in within about 70 minutes.

## [0.33.1] - 2026-11-14

### Fixed

- The operator app's address follows the screen, so a reload or a copied link stays on it. Contacts, one contact, Visitors and Analytics have their own addresses, and the Inbox's address names the open conversation. Before, every screen but Settings was at `/`, and a reload went back to the Inbox. Back leaves a view, and moving through conversations or contacts does not fill the history.

## [0.33.0] - 2026-11-14

### Changed

- The operator app shows a skeleton in the shape of each screen while it loads, in place of the boat and "Loading...": the sidebar and the Inbox on start, the conversation, Contacts, Analytics, Visitors and the settings pages. It fades in only after 0.3 s, so a quick load shows nothing. While the Inbox's first list loads, it no longer says "Nothing is waiting for you."

## [0.32.0] - 2026-11-14

### Changed

- A visitor's reply by email from an address other than their email now names that address: **Replied by email from ada@example.org**. API: messages with `via: "email"` have `fromAddress`, the address or null, in place of `fromOtherAddress`. Replies stored before this change read as from the visitor's email.

## [0.31.1] - 2026-11-14

### Fixed

- 0.31.0 has no image, because a test of the two-step removal request raced on the release's runner. This release holds the same changes as 0.31.0.

## [0.31.0] - 2026-11-13

### Added

- Replies by email through Shipmail: with `SHIPMAIL_API_KEY`, `SHIPMAIL_WEBHOOK_SECRET` and `SHIPMAIL_MAILBOX_ID` set beside `INBOUND_EMAIL_DOMAIN`, Shipmail's `message.received` webhook brings visitors' answers in, with no forwarder. Dinghy downloads each email from the mailbox, takes it as a forwarded one, and deletes it once it went in or was refused for good. An email for an unpaid or suspended workspace stays in the mailbox, comes in by itself within a minute or two of the workspace opening again, and is deleted after 90 days if it never does. The worker sweeps the mailbox once a minute, so a reply whose webhook delivery failed still comes in. `INBOUND_EMAIL_SECRET` is now needed only for the forwarder, and both can be on. [Self-hosting](docs/self-hosting.md#receive-replies-through-shipmail) has the setup. API: `POST /v1/inbound-email/shipmail`.

### Changed

- The Reply-To of reply emails and transcripts carries the workspace's name, such as `"Acme" <reply+…@reply.example.com>`, so the visitor's mail app shows who the answer goes to.

### Fixed

- A reply email to a workspace that its owner deleted is refused as an unknown address, with 404 `not_found`, not with 402 `read_only`, so a forwarder stops sending it.

## [0.30.1] - 2026-11-13

### Fixed

- 0.30.0 has no image, because the release's upgrade check still sent images to the route that 0.29.0 renamed. This release holds the same changes as 0.30.0.

## [0.30.0] - 2026-11-13

### Changed

- On a phone, the reply box spans the full width: attach, emoji and the formats sit in a row above it.
- In the Inbox, a row's box for bulk actions is a round check the size of the avatar, and the box that picks every row matches it.
- Every icon button shows its name in a tooltip, on hover and on keyboard focus.
- In the visitor panel, a click on the name copies it, as a click on the email does.

### Fixed

- The bulk bar's assign and label menus no longer stretch across the whole window.
- A screen that fails to load shows a card with **Reload** instead of a blank page.

## [0.29.0] - 2026-11-13

### Upgrading

- Behind your own reverse proxy, accept request bodies of at least 11 MB, such as `client_max_body_size 11m;` in nginx, because a file in the chat can be 10 MB. The bundled Caddy needs no change.
- To turn on replies by email behind your own reverse proxy, accept 26 MB on `/v1/inbound-email`, such as `client_max_body_size 26m;` in an nginx `location = /v1/inbound-email` block, because an email can be 25 MB. A smaller limit makes the forwarder reject large emails for good. [Self-hosting](docs/self-hosting.md#behind-your-own-reverse-proxy) has the block.
- Existing workspaces keep visitors' files off, so no visitor starts sending files after the upgrade. Turn them on in **Settings > Appearance** with **Visitors can send files**.
- `IMAGES_ORIGIN` is now `UPLOADS_ORIGIN`; the old name still works until the next release.
- If you set `UPLOADS_ORIGIN` and your site has a Content Security Policy, allow that origin in `connect-src` as well as `img-src`, because the chat fetches a file to save it.
- API: the upload routes `POST /v1/widget/{key}/images` and `POST .../conversations/{conversationId}/images` are now `.../uploads`, with no alias, because they take files as well as images.
- API: in a workspace's settings, `usage.imageBytes` is now `usage.uploadBytes`, and `deletion.images` is now `deletion.uploads`, as both count files too.
- API: a message's `image` and `imageRemoved` are now one `attachment`, in every answer, stream event and webhook: `{ type: "image", url, width, height }`, `{ type: "file", url, name, size }`, `{ type, removed: true }` once Dinghy Cloud deleted it after 12 months, or null. `kind` stays as it was.

### Added

- Saved replies: the team writes common answers once in **Settings > Saved replies**, and anyone inserts one by typing **/** in the reply or note box, then changes it before sending. Every member can add, change and delete them, up to 200 per workspace. MCP has `list_saved_replies`, so a bot can answer in the team's words. API: `GET .../saved-replies`, and `POST`, `PATCH` and `DELETE` with a session.
- Files in the chat: visitors and operators send a PDF, TXT, CSV, LOG, JSON, ZIP, Word, Excel, PowerPoint, OpenDocument text or spreadsheet, MP4 or MOV file of up to 10 MB beside images. The chat shows its name and size. A file only downloads and never opens in the page. **Visitors can send files** in **Settings > Appearance** is on for new workspaces and off for existing ones, and operators can always send files. Exports carry files. On Dinghy Cloud, files count toward the 1 GB of storage and go after 12 months, as images do. Dinghy does not scan files for viruses. API: the upload routes take the file's name as `filename` in the query and answer `kind: "file"` with `attachment: { type: "file", url, name, size }`, a conversation's `lastMessage` has its `kind`, a contact's conversations have `lastKind`, and the widget setting is `visitorFiles`.
- Mentions in notes: type **@** in a note to pick a teammate. Each member a note mentions gets an alert with its text, by push and by email as their alert settings say, and the conversation is unread for them. An edit alerts only the members it newly mentions. A pick mentions the member picked, even when two members share a name. API: `mentions` on a note, and on MCP's `add_note`.
- Business hours: **Settings > Business hours** sets a time zone and up to 3 ranges a day. Outside them the widget shows the away message and "We're back Monday at 9:00 AM" on the visitor's own clock, with the date when that is more than 6 days away, even when a member is online, and asks for an email: before the first message, or after it for a visitor who has chatted. Visitors can still write. The widget gets the hours with its appearance. API: `GET` and `PUT .../business-hours`.
- The widget speaks English, French and Spanish. **Language** in **Settings > Appearance** picks one, or **Visitor's language**, the first of the browser's languages that the widget speaks. New workspaces start with the visitor's language, and existing ones keep English. `data-locale` and `Dinghy.configure({ locale })` win over the setting. The chat loads French or Spanish as a small file of its own, so the loader carries no translation. The team's own texts stay as written. The visitor's reply emails, transcripts and chat page follow the widget's language, with dates in that language, and the visitor panel shows it. API: the widget setting `language`, and `locale` in the widget's context report and on a conversation's `visitor`.
- Visitors reply by email: with `INBOUND_EMAIL_DOMAIN` and `INBOUND_EMAIL_SECRET` set, each reply email and transcript has its own reply address, and the visitor's answer goes into that conversation, reopening it if closed, as their message. Dinghy keeps the text above the quote of its email, and up to 5 attachments with the chat's checks and limits. The team sees **Replied by email** under it, or **Replied by email from another address**. Automatic answers are dropped, and an address takes 20 emails an hour and lasts 90 days after its last use. [Self-hosting](docs/self-hosting.md#replies-by-email) has a Cloudflare Email Worker for it. Off by default. API: mail reaches the new `POST /v1/inbound-email` as raw MIME, signed with the secret, and such messages have `via: "email"` and `fromOtherAddress`.
- Two-step sign-in for operators. **Profile** turns it on with a QR code for an authenticator app and shows 10 single-use recovery codes once. It also shows how many are left, and makes a new set with a code from the app. Each new sign-in then asks for a 6-digit code after the email link, and **Settings > Team** shows who has it on. A server's admin turns it off for an operator who lost their authenticator app with `chat two-factor-reset <email>`. With a mail server, the account gets an email when it is turned on or off, by the operator or the admin, when a recovery code is used, and when too many wrong codes lock it. API: `/v1/operator/two-factor/setup`, `enable`, `check`, `recovery-codes` and `disable`, and `twoFactor` and `recoveryCodesLeft` in `/v1/operator/me`.
- Removal of two-step sign-in for an operator who lost their authenticator app and their recovery codes. **Lost your authenticator app and your recovery codes?** on the code screen, within 15 minutes of an email link, asks to remove it after 72 hours, only when someone else can stop the request: another owner or admin of one of the account's workspaces, or another unexpired session that passed the check. The worker emails the account a cancel link, pushes to its devices and emails the owners and admins, and tries a failed send again. The 72 hours count from that warning, and the request never completes before it. It emails the account again 24 hours before the end. Every session that passed the check shows a banner with **Cancel the request** at once, and **Settings > Team** marks **Removal requested**. A correct code also cancels it. A cancel signs out the sessions that never passed the check, blocks new requests for 7 days and tells the account to secure its email. With nobody to stop it, the screen points to a manual review: Dinghy Cloud's address, or the server's admin. Owners and admins can also reset a lower-ranked teammate who is in no other workspace from **Settings > Team**. After a removal or a reset, the next sign-in asks to turn it on again. API: `POST /v1/operator/two-factor/removal`, `.../removal/cancel`, `/v1/account/two-factor-removal/cancel` with the link's token, `.../two-factor/skip-prompt` and `POST .../members/{operatorId}/two-factor-reset`, `removalCompletesAt` and `asksTwoFactorAgain` in `me`, and `twoFactor: "removal_requested"` and `canResetTwoFactor` on members. A `team.changed` event now also makes the operator app read `me` again.
- Recovery codes have 16 letters in 4 groups, 80 random bits in place of 50. Codes made before keep working.
- Labels: put colored labels on conversations, such as billing or bugs, with **L** or the tag button in a conversation. Anyone on the team adds one by typing its name, up to 100 per workspace, and owners and admins rename, recolor and delete them in **Settings > Labels**. The Inbox filter lists the conversations with one label, rows and the conversation header show them as pills, and Analytics counts the period's conversations by label. MCP has `list_labels`, `label_conversation` and `unlabel_conversation`, and its `list_conversations` takes a `label`. API: `GET .../labels`, `PUT` and `DELETE .../conversations/{conversationId}/labels/{labelId}`, which change one label at a time, and the `conversation.labeled` webhook for each change, with `label: { id, name, color }` and `action`, `added` or `removed`.
- Bulk actions in the Inbox: choose conversations with the box on each row, **X**, Shift for a range, or a long press on a phone, and the box beside the count chooses every row. Then close, assign, label, mark read or, for owners and admins, delete them at once. Each changes as it would alone, with its own event and webhook, and a read-only or suspended workspace can still mark them read. API: `POST .../conversations/bulk` for up to 100 conversations, with a result for each.

### Security

- With two-step sign-in on, a session that has not passed the check gets 401 `two_factor_required` everywhere but `me`, the check and sign-out, including the event stream at each wake, an upload's end and OAuth consent. 5 wrong codes in 15 minutes end the session, and the check answers 503 `check_unavailable` rather than skip that limit when Valkey does not answer. The TOTP secret is encrypted with a key derived from `AUTH_SECRET`, and the recovery codes are stored as keyed hashes, so after a change of `AUTH_SECRET` the check and the turn-off answer 500 `two_factor_unreadable` until the admin runs `chat two-factor-reset`. API keys are not affected. API: `too_many_attempts`, `check_unavailable` and `two_factor_unreadable` on `/v1/operator/two-factor/check`, `recovery-codes` and `disable`.

## [0.28.0] - 2026-11-13

### Changed

- The keyboard shortcuts list is easier to scan: a close button, keys that read **G** then **I**, and the switch for single keys in its own panel. **Documentation** in **Help** shows that it opens a new tab.
- In the sidebar, the Inbox and Visitors counts sit at the right edge. With the pointer on a view, its keys take the count's place.

### Fixed

- A visitor signed in with `Dinghy.identify(async () => token)` now gets a country and a time zone, and shows as known in **Visitors**. Before, the widget sent their beat without the token, so the contact had no country.

## [0.27.0] - 2026-11-13

### Added

- Keyboard shortcuts in the operator app: **?** lists them, **/** searches, **G** then **I**, **C**, **V**, **A** or **S** opens a view, **J** and **K** move through the Inbox, **R** and **N** write a reply or a note, **E** closes the conversation and opens the next one, **A** and **I** assign, **.** opens the **…** menu, and **P** shows the visitor's panel. **Esc** leaves the reply box. The app shows each key where it applies, and a switch in the list turns the single keys off for this browser.
- **Help** in the sidebar, with the documentation and the keyboard shortcuts.

## [0.26.0] - 2026-11-12

### Changed

- With a mouse, **Snooze** in the **…** menu opens its choices beside the menu on hover. On a phone it still opens them in place.

### Fixed

- The reply box keeps its height when you switch between **Reply** and **Note**, as **Add note** is now as tall as the send button.

## [0.25.0] - 2026-11-12

### Changed

- The **…** menu has one **Snooze** item, which opens its choices in place, with a row to go back. The right arrow opens it and the left arrow goes back.
- A signed detail that links to a page ending in an ID, such as `organization: https://example.com/admin/organizations/org_8f2k1`, shows the ID and still opens the page. Its copy button copies the ID.
- The conversation's side panel no longer shows the last page, which **Pages visited** already lists. A click on the visitor's email copies it.
- **Reply** and **Note** above the reply box are a small switch with an icon each, and **Note** turns yellow when chosen.

### Fixed

- In dark mode, menus, popovers and modals stand out from the page, on a lighter card with a pale edge over a darker backdrop.

## [0.24.0] - 2026-11-12

### Added

- An MCP client such as Claude Code connects with OAuth in the browser: `claude mcp add --transport http dinghy https://chat.example.com/v1/mcp`, then an owner or admin approves it on one page and picks the workspace, the access (**Chats** or **Full access**) and the reply mode. The agent never sees a secret. A connected app shows in **Settings > API & webhooks** beside the keys, and can be disconnected there. OAuth is on when `PUBLIC_URL` is `https` or `localhost`. API: OAuth discovery at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/v1/oauth/token`, `/v1/oauth/register` and `/v1/oauth/revoke`, with Client ID Metadata Documents and Dynamic Client Registration.
- MCP speaks protocol 2026-07-28, which is stateless, beside the older versions.
- **Full access** tools and routes, so a coding agent can install the chat: the install snippet for seven frameworks, allowed sites, an install check, identity code with no secret, the widget's look, webhook signature code, delivery replay, and test visitors. API: `/install/snippet`, `/install/check`, `/install/identity`, `/sites`, `/test-visitors` and `.../deliveries/{deliveryId}/replay`.
- A key's reply mode: **Send directly**, or **Drafts only**, where each reply waits under the conversation as a pale suggested reply, for an operator to send, edit or discard. A draft becomes stale when the visitor writes or an operator replies after it, and the thread folds stale drafts into one card. API: `replyMode` on keys, a 202 `{ draft }` answer to a key's reply, and `/drafts` routes.
- Internal notes: choose **Note** above the reply box to write a message that only your team sees, never the visitor. API: `"note": true` on `POST .../conversations/{conversationId}/messages`, a message `kind` of `note`, and the MCP tool `add_note`. A note goes while bots are paused and while a person handles the conversation, and an operator's note neither takes the conversation from the bots nor makes drafts stale.
- A bot hands a conversation to people with a reason, a summary and a last message to the visitor, and the team gets an alert. While a person handles it, a key that sends directly gets 409 `human_handling`, until an operator gives it back. The thread shows the handoff with the bot's note, the inbox row ends with a mark for who handles each conversation, and one dropdown picks the bot, the team or a member. API: `POST .../handoff`, `POST .../give-back`, which also clears the assignee, `handler` and `bot` on conversations, `handoff` on messages, and the `conversation.handoff` and `conversation.given_back` webhooks.
- Owners and admins pause every bot with one switch: replies, drafts and typing from keys answer 409 `bots_paused`, and the banner says who paused them and when, with **Resume bots**. API: `PUT .../bots-paused`, and `botsPaused`, `botsPausedBy` and `botsPausedAt` on workspaces.
- A bot shows "<name> is typing" in the chat. API: `POST .../typing`, and a widget `notice`.
- `GET /v1/events` streams the webhook events to an API key, for a bot with no public address, and the MCP tool `wait_for_messages` waits for new visitor messages.
- MCP tools for keys: `hand_off`, `list_members`, `get_contact`, `list_contacts`, `search_contacts`, `get_live_visitors`, `get_analytics`, and `format: "markdown"` and `replySeconds` on `get_conversation`.
- A failed webhook delivery shows the start of the receiver's answer. API: `responseExcerpt` and `replayOf` on deliveries.
- **Install** has a "Set up with an agent" prompt to copy, for Claude Code, Cursor or another MCP client.
- Docs: [Use Dinghy with AI agents](docs/agents.md), with a block to paste into a repository's `AGENTS.md`, and every doc in one file at `https://dinghy.chat/llms-full.txt`.
- Snooze: the **…** menu of a conversation snoozes it until the visitor replies, until tomorrow at 9:00 or until next Monday at 9:00. It stays open, shows **Snoozed** in the Inbox and does not count as waiting until then, and the visitor sees nothing. API: `{ "snooze": { "until" } }` on `PATCH .../conversations/{conversationId}`, `snooze` on each conversation, a `conversation.snoozed` change, and the MCP tools `snooze_conversation` and `unsnooze_conversation`.

### Changed

- A new API key or connected app starts in **Drafts only**. Existing keys keep sending directly, so no bot changes how it behaves.
- API keys can read the analytics, and **Full access** keys can read and change the widget's look.
- Settings names the two access levels **Chats** and **Full access**. The API keeps `conversations` and `setup`.
- Assigning a conversation in the operator app takes it from the bots, as a reply does. An API key's assign changes only the assignee.
- **Settings > API & webhooks** shows how many bots are connected, with a big switch to pause them, and lists connected apps, API keys and webhooks apart.
- `close_conversation` is marked destructive, so an MCP client asks the person first.
- A visitor who writes after their conversation was closed reopens it, with its assignee, instead of starting a new one. Only a visitor's first message starts a conversation, and the `conversation:started` event and `conversation.created` webhook come only then.

### Fixed

- Text you select in the widget stays readable. A site that styled its own selection made the selected text in the chat invisible, because Chrome passes the page's selection style into the widget.
- A visitor who left only their email shows it on one line at the top of the conversation's side panel, a little smaller when it is long, instead of split across two lines. Only a very long email wraps, after its @.

## [0.23.0] - 2026-11-12

### Added

- The Inbox shows which conversations you have not read: the name and the last message are bold, with a blue dot beside the time. Each member reads on their own, and opening a conversation marks it read. Conversations from before the upgrade start read. API: `unread` on each conversation, and `POST .../conversations/{conversationId}/read`.
- A message whose lines start with `>` shows them as a quote.

### Changed

- A reply's quote shows the whole quoted message, with its line breaks, in the Inbox, the widget and emails. API: a message's `replyTo.excerpt`, the first 140 characters, is now `replyTo.text`, the whole text.

## [0.22.0] - 2026-11-12

### Added

- **Settings > Appearance** has a **Header** section: the faces beside the chat's title are the members online now (the default, with the latest repliers when nobody is), the latest repliers, members you choose and order, or none, 1 to 5 of them, with a green dot on each member online. The status line can say "Usually replies in 2 min", from the 30-day median first reply time. API: the widget settings have `headerFaces`, `headerFaceCount`, `headerDot`, `headerStatus` and `headerMembers`, the appearance answers `faces`, and the widget's presence answers `members` and `replySeconds`.
- The user menu sets you **Available** or **Away**, in every workspace, with a dot on your picture. While you are away, the widget does not count you online. API: `PUT /v1/operator/me/status`, and `away` on `/v1/operator/me`.

### Changed

- A background tab of the operator app keeps you online for the widget, as most of the time the inbox waits in one. A hidden tab marks you online for 2 minutes per beat, as browsers slow its timers, and shows no conversation as open. API: the operator's presence beat takes `hidden`.
- The Inbox's red number, and the workspace switcher's, count only the conversations waiting for a reply that are assigned to you or to nobody. The tab's icon gets a red dot while one waits, and an installed app shows the number on its icon. API: `waiting` in the conversation list and in the waiting counts follows the same rule for an operator, and still counts all for an API key.
- The Inbox's Open, Closed, All, Mine and Unassigned choices are in a card behind a filter button beside the search, with a dot when a filter is set. The message menu is smaller and never cut off by the thread or the reply field, and hovering a message no longer moves the thread.
- **Visitors** has an interactive map: hover a country for who is there, click it to zoom and list only its people, drag and scroll to move and zoom. People who used the chat show their name, **Open chat** and **View contact**. Everyone, Chatting and Known filter the list, and two tiles count the pages open now and where people came from. A referrer from the site itself no longer counts.
- **Analytics** shows four key numbers with their change against the previous period of the same length, conversations per day with a scale, what happened to the conversations, the busiest hours with the peak marked, and who replies first. API: the analytics answer adds `previous`, returns `firstReply.fast` as a count instead of `within5Minutes`, and replaces `operators` with `repliers`, each an operator, an API key or a former member.
- The conversation's visitor panel has a new look. Its head shows the visitor on a soft blue, with their place, local time, device and current page (the last page once they leave) as tiles. The assignee and the status sit in one row under it. Long values stay on one line, the pages visited form a timeline, folds show their item count, and the note looks like a sticky note. **View contact** is an icon in the head, and the user ID moved to **Details**. The panel slides in and out when you show or hide it, unless the device asks for reduced motion.
- The emails to visitors have a new look in mail apps that show HTML. The reply email opens with your logo, or your name's first letter, and your workspace's name, shows each reply in a chat bubble under who wrote it ("Anna replied", once for replies in a row by the same person) with its quote inside, and has a **Reply in the chat** button. A reply sent with an API key carries the workspace's name, in the reply email and the transcript. Its small print ends with a **Stop these emails** link instead of the raw address, and it has no greeting or sign-off. The transcript gets the same header, a **Continue the chat** button and the same small print. The plain-text version is unchanged. On a phone, the widget's email field uses a 16px font, so iOS no longer zooms in when it is tapped.
- A contact's page has a new look: the person on a soft blue with **Signed in**, their company, email and whether they are on your site now, **Open conversation**, and a **…** menu to edit a signed-out visitor's name and email, block or unblock them, or delete the contact. Tiles show local time, location, device, first seen and conversations. **Conversations** and **Pages visited** are tabs: each conversation shows its message count, assignee or who closed it, and first reply time, and the pages group by visit with the current page marked **Here now**. The note and **Details from your site** sit beside them, where page context shows in italics and links and IDs have copy buttons. API: a contact adds `online`, and each of its conversations adds `messageCount`, `assigneeName`, `closedBy` and `firstReplySeconds`.

## [0.21.0] - 2026-11-12

### Upgrading

- The Docker image downloads DB-IP's free IP to Country Lite database when it is built, for the countries in the new live view. Nothing to set. A server built from source can point `GEOIP_COUNTRY_FILE` at a copy, and without one the live view shows no countries.

### Added

- Messages show a small Markdown: bold, italic, code, code blocks, links, bare web addresses and lists, in the widget, in the operator app and in the HTML part of reply emails. HTML, images and headings stay text, and links work only for `http`, `https` and `mailto`.
- Under the last reply, the thread shows **Sent**, **Sent by email**, **Email failed** or **Read in chat**, and it changes live when the visitor reads. Point at an earlier reply to see its own.
- API: `GET /v1/operator/workspaces/{id}/conversations/{conversationId}/messages` answers `receipts`, with the exact range of messages each email carried, and the operator stream sends `notice` events, which carry no cursor and may be lost.
- Operators see what a visitor types before they send it, live, in the thread and in the Inbox list. Nothing stores it. **Settings > Workspace** turns it off, and the widget then sends nothing. API: `POST /v1/widget/{key}/typing` and `PUT /v1/operator/workspaces/{id}/widget/typing-preview`, and the appearance answers `typingPreview`.
- **Contacts** in the sidebar lists everyone who started a conversation, with search, sorting, paging and **Export CSV**. A contact's page shows what the team knows, every conversation, the pages they visited and a private note. A signed-out contact's name and email can be corrected, and owners and admins can delete a contact with all their conversations. API: `/v1/operator/workspaces/{id}/contacts`.
- A conversation has a panel on its right with the visitor, the assignee and status, the details, the pages visited, their other conversations and the team's note. The header's button shows or hides it, and each fold remembers whether it is open.
- **Visitors** in the sidebar shows who is on your site now, on a world map and in a list with their country, local time, page, time on site, device and where they came from, and links to the conversation of a visitor who is chatting. The sidebar counts them. Each tab of a page with the widget sends a beat a minute while it shows, with a random ID that lives only in the page's memory. The server finds the country from the address and drops the address, and keeps the live view in Valkey only. For a visitor who has chatted, it saves their country and time zone. API: `POST /v1/widget/{key}/beat`, `POST /v1/widget/{key}/leave`, and `GET /v1/operator/workspaces/{id}/visitors/live` and `/visitors/live/count`.
- **Get started** at the foot of the sidebar, for owners and admins, shows how many of six first steps are done, with a ring, and opens them: install the widget, add a logo, customize the widget, invite a teammate, turn on notifications, and send a test chat. The server checks each step, and **Hide for good** hides them for the member on every device. API: `GET /v1/operator/workspaces/{id}/get-started` and `POST .../get-started/dismiss`.
- Closing or reopening a conversation writes a small centered line in both the thread and the widget, such as "Julien closed this conversation" and, for the visitor, "This conversation is closed. Write to us again any time." It stays after a reload, and it never alerts anyone or shows as the Inbox preview. API: a message's `kind` can be `closed` or `reopened`, with a null `body`.
- The widget plays the operator app's soft two-note chime when a reply arrives while the chat is closed or its tab is hidden, at most once every 2 seconds. **Settings > Appearance** turns it off with **Play a sound for new replies**. API: the widget settings have `sound`.
- Dinghy Cloud's welcome chat shows the founder's picture in the Inbox row, the thread's header and next to the founder's messages. API: `visitor.pictureUrl` on a conversation, null except there, and `pictureUrl` on a `founder` welcome.
- In the Inbox, **All**, **Mine** and **Unassigned** sit under **Open** and **Closed** as one filter block, each with its count of open conversations. The workspace menu shows how many chats wait in each workspace, and a dot on the menu's button says when chats wait in another one. API: `openBy` on the conversation list, and `GET /v1/operator/waiting`.
- An API key has an access level, chosen when it is made: **Conversations**, as before, or **Setup**, which also manages webhooks, so an agent can connect Dinghy by itself. Settings shows each key's level, and who added each webhook. MCP gives a Setup key `list_webhooks`, `create_webhook`, `delete_webhook` and `test_webhook`. API: `level` on keys, the `setupKey` security scheme on the webhook routes, and `createdBy` on webhooks. Existing keys are Conversations keys.
- When a conversation closes, a visitor who gave an email gets the whole conversation by email 5 minutes later, with times in UTC, the workspace's logo and a link to continue the chat, if someone on the team replied. A quick reopen cancels it. A reply email due before it waits for it and leaves out the replies it carried, so the visitor does not get a reply twice, and it carries them when the transcript fails or is cancelled. Transcripts count toward the visitor's 5 emails a day. **Send transcript** in a conversation's **…** menu sends it now, and **Settings > Appearance** turns the email at close off. API: `POST .../conversations/{conversationId}/transcript`, the `transcript` widget setting and the `transcript.requested` event.
- The reply box has a row of tools: attach, emoji, then bold, italic, code, link, bulleted and numbered lists, with Cmd or Ctrl with B, I, E and K.
- Reply to one message with a quote, as in WhatsApp or Slack. In the operator app, the **…** beside a message has **Reply**; in the widget, visitors reply to the team's messages from the small reply button. The reply shows a quote of the message above its text, and a click on the quote scrolls to it. Reply emails and transcripts show the quote too. API: `replyToMessageId` on sends and on the MCP `reply` tool, and `replyTo` on every message.
- Each message in the operator thread has a **…** menu: **Reply**, **Copy text**, **Edit** for your own reply until the visitor has seen it, **Info** with the time, the author and the receipt, **Copy link** to the message, and **Delete**. Operators delete their own messages, and owners and admins anyone's. A deleted message stays as "Message deleted" on both sides, and its image is removed. API: `PATCH` and `DELETE` on `.../messages/{messageId}`, `GET .../messages/{messageId}/receipt`, `editedAt`, `deleted`, `readAt` and `via` on messages, and the `message.updated` and `message.deleted` events and webhooks.

### Removed

- The first steps under an empty inbox, which **Get started** replaces.

### Changed

- The panel on the right of a conversation replaces the **Visitor details** fold above the messages.
- An invite for an email that already has an account says, before the click, that a sign-in link comes by email first, and its button says **Email me a sign-in link**. That email is titled "Join <workspace> on Dinghy" and names who invited. A signed-in invitee still joins in one click.
- The widget's header is one compact row with a one-line status, and its message box holds the attach, emoji and send buttons. The thread's header is one slim row; the visitor's email, user ID, device and page are in the panel, where the user ID has a copy button. The Inbox search says only **Search**. A sent invite shows a centered confirmation.
- An operator's first reply in an unassigned conversation assigns it to them, with the usual `conversation.assigned` event. A reply from an API key never assigns, and a conversation that has an assignee keeps it.
- The inbox's **Open** and **Closed** choice fills the list's width, and **Open** shows how many conversations are open. The sidebar and the conversation list are narrower, so the conversation gets more room.
- The empty Analytics page centers its boat in the card.
- API: `GET /v1/operator/workspaces/{id}/conversations` answers `open`, the open conversations for its assignee filter.

### Fixed

- A chat left open in a tab no longer opens again after a reload when the operator closed its conversation. After a reload, the chat opens again only for an open conversation or a new, empty chat, and only once the server answers, so it never flashes open and shut.

## [0.20.0] - 2026-11-11

### Added

- `Dinghy.on("conversation", (open) => ...)` and `Dinghy.state.conversation` say whether the visitor has an open conversation. With `data-launcher="hidden"`, a page can show the chat's button only during a conversation, on every device of a signed-in user.

## [0.19.0] - 2026-11-11

### Changed

- **Delete my account** works at once for a workspace's only owner. A workspace with other people in it passes to the admin who joined first, or else to the member who joined first. A workspace with nobody else in it is deleted with the account, and on Dinghy Cloud its subscription ends. The dialog lists what happens to each one. A self-hosted server still keeps its last workspace.
- Docs links in Settings sit under each section's description, with a book icon.
- "Saved." and other confirmations show as a short message at the bottom of the screen. A failure still shows next to its field.
- **Allowed sites** lists each site as a card. **Add a site** opens the field, and each add or remove saves at once.
- The picture and the logo have smaller buttons, with the file rule beside them.
- The preview in **Settings > Appearance** shows a dark chat on a light page, so it stands out.
- API: `GET /v1/operator/me` answers each workspace's `heir`. `POST /v1/operator/account/delete` no longer answers `sole_owner`. It answers `last_workspace` on a self-hosted server whose last workspace has only this operator, `billing_unavailable` when a subscription could not be canceled, and `team_changed` when someone left a workspace during the delete.

### Fixed

- `Dinghy.open({ message })` keeps words the visitor already typed in the message box.
- The tip on a blocked leave button shows all its words.

## [0.18.0] - 2026-11-11

### Added

- Settings is one page: a list grouped into **You**, **Workspace**, **Chat widget** and **Developers**, with the open page beside it. Each page has its own address, such as `/settings/team?workspace=<id>`, so a link or a bookmark opens the same page of the same workspace. On a phone the list is its own screen, and each page has a way back.
- A **Workspace** page in Settings, where owners and admins rename the workspace and change its logo. It also holds the plan and usage, billing, blocked visitors, the export and the delete.
- The Inbox lists open or closed conversations, and in a team, all of them, yours or the unassigned ones. The address keeps the choice, and Back and Forward bring it back.
- An emoji picker in the chat's message box, for visitors and operators, and in the widget's words in **Settings > Appearance**.
- Two more chat buttons: **Label**, a pill with the chat's title, and **Square**, which takes the saved corners. `data-launcher` takes `label` and `square`.
- On Dinghy Cloud, `chat free <workspace-id>` turns on a workspace that never pays, such as your own.
- API: `PATCH /v1/operator/workspaces/{workspaceId}` renames a workspace. `GET /v1/operator/workspaces/{workspaceId}/conversations` takes `assignee=me` or `assignee=none`. `GET /v1/operator/me` answers each workspace's `logoUrl`. The billing state can be `free`.

### Changed

- The sidebar keeps **Inbox**, **Analytics** and **Settings**. **Closed** moved into the Inbox, **Alerts** is **Settings > Notifications**, and **Profile** is a page of Settings too.
- In Settings, the **Widget** tab is now **Appearance**, **API** is **API & webhooks**, and **Allowed sites** and the identity secret are on **Install**. **Data** moved to the **Workspace** page.
- The chat button is a bubble by default. A saved widget keeps its button.
- **Settings > Appearance** has a compact **Colors and layout** section and an **Email and branding** section. Its preview shows the open chat and the chat button together, on a light page behind a light widget. Pasting a hex code sets a color.
- The save note in **Settings > Appearance** says that new pages of your site show the change within 5 minutes. A page that is already open keeps the look it loaded with.
- The forms for a new API key and a new webhook open when you ask for them.
- A webhook delivery's error says what to check next, and a failed test says so once.
- Renaming the workspace or changing its logo shows in every operator's open app.
- **Cancel** leaves the setup of an extra workspace.
- A tip says why the leave button is off for a workspace's only owner.
- Focus shows in the app's navy, with a warm halo on fields.

### Fixed

- Back and Forward ask before they drop unsaved changes in **Settings > Appearance**, and **Stay** keeps the page and its address.
- **Settings > Appearance** fits a phone without scrolling sideways.
- The open chat has no white edge at its top corners.
- A disabled red-outline button looks disabled.

## [0.17.0] - 2026-11-11

### Added

- A **Widget** tab in Settings changes the chat with no code: the logo, the words, the main and accent colors, the side, a light, dark or auto theme, the chat button (boat, bubble or hidden), the corners, the boat in the open chat, when to ask for an email, and the "Powered by Dinghy" line. A live preview shows each change before you save, open or closed, light or dark. Your site shows a saved change within 5 minutes. Every member sees the tab, and owners and admins change it.
- Each operator can set a picture in **Profile**. Visitors see it, with the operator's first name, on each reply and at the top of the chat. Your team sees it in place of initials. A reply from an API key shows the key's name and a bot icon.
- The chat can ask for an email before the first message, in place of the message box, and has a dark theme.
- A "Powered by Dinghy" line under the chat, on by default. The Widget tab or `data-branding="off"` hides it.
- API: `GET` and `PUT /v1/operator/workspaces/{workspaceId}/widget`, `GET /v1/widget/{key}/appearance`, `PUT` and `DELETE /v1/operator/me/picture`, and `GET /v1/pictures/{operatorId}`. Widget messages have `fromBot`, `authorName` and `authorPictureUrl`. `GET /v1/operator/me` and the members list answer `pictureUrl`.

### Changed

- The loader asks for the saved look on each page view, and draws the chat button once it arrives. The browser keeps the answer for 5 minutes.
- `data-launcher` takes `boat`, `bubble` or `hidden`. `data-mascot="false"` now hides only the boat in the open chat, and no longer changes the chat button: use `data-launcher="bubble"` for that.
- The chat's corners and the boat button's are 16 pixels by default, and the Widget tab sets them.
- Visitors see the replying operator's first name.
- The logo, the title, the greeting and the away text moved from **Install** to **Widget**. Install keeps the tag.
- An export holds all the widget's settings, so an export from an earlier release no longer imports.

### Removed

- API: `GET /v1/widget/{key}/presence` no longer answers `texts` and `logoUrl`, and the settings no longer take or answer `widgetTexts` and `logoUrl`. The logo routes moved to `/v1/operator/workspaces/{workspaceId}/widget/logo`.

## [0.16.0] - 2026-11-10

### Changed

- On Dinghy Cloud, the sign-in page emails an address with no account a link to signup, instead of sending nothing. A self-hosted server still writes only to its operators.
- A new account's workspace setup no longer shows **Delete my account**. An account that was in a workspace still finds it there.
- API: each conversation has `welcome`, true for a welcome chat on Dinghy Cloud.

## [0.15.0] - 2026-11-10

### Added

- Operators can delete their account from **Profile**, and from any screen they see without a workspace. If they are the only owner of a workspace, they first delete it or make someone else an owner. An email link confirms the deletion, or the operator types their email when the server has no mail. Their name and email are erased, and their old messages show "Former team member".
- The workspace delete dialog lists what goes (conversations, images and team members) and offers the export first. After the delete, the app opens your next workspace.

### Changed

- A self-hosted server keeps its last workspace: the delete dialog says why its button is off.
- The docs pages on the website are built from `docs/*.md` when the site deploys, and are no longer in the repository.
- Settings shows the install code on one line, colored as in the docs. A new webhook's events are checkboxes, each with its code name.

### Fixed

- Switches are easier to see in both themes. A saved webhook's row shows its address again.

## [0.14.0] - 2026-11-10

### Changed

- Sending an invite waits for the mail server. The dialog then says who it went to, with **Invite someone else** and **Done**. If the address doesn't exist or the email can't be sent, the dialog says so, and the invite is revoked.
- The invite page names the workspace and who invited you: "Join Acme", "Ana invited you@example.com to join as an admin."
- API: `POST /v1/operator/workspaces/{workspaceId}/invites` answers 422 `email_rejected` when the mail server refuses the address, and 502 `mail_failed` when the email could not be sent. `POST /v1/invites/preview` answers `inviterName`.

## [0.13.0] - 2026-11-10

### Upgrading

- An invite now goes to one email address. The upgrade revokes the invites that are still pending, so invite those people again.
- The `agent` role is now `member`, in the app and in the API. The upgrade renames it for everyone. A script that sends or reads `"agent"` must use `"member"`.

### Added

- **Invite someone** asks for an email. With a mail server, Dinghy emails the invite. Without one, it shows a link to send yourself. Inviting the same email again replaces the old invite.
- Someone new joins from the invite with a name only, in one step. Someone who already has an account gets a link by email to join, or accepts while signed in with that email.
- API: `POST /v1/operator/workspaces/{workspaceId}/invites` takes `email`, answers 409 `already_member` for someone already in the workspace, and its `token` is null when the invite went by email. Pending invites list their `email`.
- API: `POST /v1/invites/preview` answers `email` and `hasAccount`.
- API: `POST /v1/operator/invites/accept` answers 403 `invite_other_email` when the invite is for another email.

### Changed

- The invite dialog picks the role with two buttons and says what each role can do.
- A pending invite shows its email, and revoking it asks first.
- API: `POST /v1/invites/join` takes `{ token, name }` and answers `{ workspaceId }`: the new account's workspace, or null when a link went to an existing account's email.

## [0.12.0] - 2026-11-10

### Changed

- The dashboard has calmer colours: a warm grey frame instead of the yellow, navy for your own messages instead of the bright blue, lighter shadows, outline icons without the tinted fill, the theme choice on the Profile page instead of the account menu, and off-white buttons at night instead of yellow. The sign-in screens keep the yellow sky.
- An empty Inbox shows a small drawing of the boat by day, and an empty Closed list shows it under the moon. Closed also says that closed conversations appear there.

## [0.11.0] - 2026-11-10

### Upgrading

- `chat import` reads only exports made by this version, because an export now holds API keys and what the page sent with `setContext()`.

### Added

- API keys. Owners and admins create them in **Settings > API**, and the token shows once. A key works only in its own workspace, with an agent's permissions: it reads, searches, replies, closes, reopens and assigns conversations, with `Authorization: Bearer dk_...` and no `Origin`. Its replies show its name. Each key may send 300 requests a minute.
- Webhooks. Owners and admins add up to 5 in **Settings > API**, for `conversation.created`, `message.created`, `conversation.closed`, `conversation.reopened` and `conversation.assigned`. Each request is signed with `Dinghy-Signature` and carries a `Dinghy-Event-Id` that stays the same on retries. A failed send is tried again for about a day. **Send test** sends one at once, and **Deliveries** shows the last 20.
- Webhooks go only to `https` addresses on the public internet, checked each time they send. `WEBHOOK_ALLOW_PRIVATE=true` lets a self-hosted install send over `http` and to its own network.
- An MCP server at `/v1/mcp`, with an API key, so an AI agent such as Claude Code can list, search, read, answer, close, reopen and assign conversations.
- The widget's browser API has `open({ message })`, `toggle()`, `show()`, `hide()`, `setContext()`, `configure()`, `on(event, callback)` and `state`. The events are `ready`, `open`, `close`, `unread`, `message:sent`, `message:received` and `conversation:started`.
- `Dinghy.setContext()` sends details from the page, such as a plan, for a visitor who has chatted. Operators see them under **From the page**, marked as not verified, and the API returns them as `pageContext`.
- The tag takes `data-position`, `data-offset-x` and `data-offset-y`. A page can set the CSS variables `--dinghy-font`, `--dinghy-radius` and `--dinghy-launcher-radius` on the `dinghy-chat` element.
- A chat that was open opens again after a reload in the same tab, for a visitor who has chatted or is signed in.
- The `@dinghy-chat/widget` npm package, with `init()` and the API's types.
- `llms.txt` on dinghy.chat, and a prompt in the docs to ask a coding agent to install Dinghy.

### Changed

- `Dinghy.onUnreadChange(callback)` is gone. Use `Dinghy.on("unread", callback)`, which also calls back at once with the count.
- Analytics' `operators` entries have `apiKeyId`, and `operatorId` is null for a reply sent with an API key.

## [0.10.0] - 2026-11-10

### Added

- `SENTRY_DSN` sends the server's errors to your own Sentry project. Without it, Dinghy sends nothing anywhere.

## [0.9.0] - 2026-11-10

### Changed

- The theme choice (system, light or dark) is in the menu under your name, not on Profile.

## [0.8.0] - 2026-11-09

### Added

- The operator app has a dark theme. It follows the device, and Profile can fix it to light or dark on one device.
- The analytics charts show the count and the day or hour under the pointer.
- The search field shows a ring while a search runs.

### Fixed

- The sidebar starts at the top of the window when a banner shows.
- The Delete item in a conversation's menu is no longer a red block with red text.
- The search field is white, not cream.

## [0.7.1] - 2026-11-09

### Changed

- The bundled Caddy image has the latest security fixes.
- The server uses web-push 4.0 for push notifications, and the widget uses Preact 11.2.

## [0.7.0] - 2026-11-09

### Upgrading

- The identity token must send custom attributes as `attributes`. The server no longer reads `claims`.
- A `name` inside `attributes` is no longer the visitor's name. Send it as the token's own `name`.
- `chat import` reads only exports made by 0.7.0.
- The migration adds Postgres's `btree_gin` extension and rebuilds the search index, which takes a moment on a large install.

### Changed

- Search needs 3 characters or more.
- On a phone, the open chat fills the screen and keeps clear of the notch and the home bar. On a computer, it still floats in the corner.
- A visitor with no name gets the first two characters of their code as initials, such as "7F" for "Visitor 7F3K".
- Headings and short texts in the operator app break their lines more evenly. The **Visitor details** row is 44 px tall on a phone.

### Fixed

- The widget's header no longer shows Dinghy's title before the workspace's own title.
- The blocked list shows a signed-in visitor's name.

### Security

- The server checks the operator's session and membership after the whole request body arrives. Before, a removed member could finish a slow write for up to 5 minutes.

## [0.6.0] - 2026-11-09

### Upgrading

- The operator API's visitor field `claims` is now `attributes`. Update any client that reads it.
- The migration adds Postgres's `pg_trgm` extension and builds a search index, which takes a moment on a large install. The database's owner can add it without superuser rights.

### Added

- The identity token takes an optional `name`, up to 100 characters. The operator app shows it as the visitor's name.
- A custom attribute whose value is an `http://` or `https://` address shows as a link.
- The conversation header shows whether the visitor is online or when they were last seen, their browser and system, and their last page. Online state needs Valkey.
- **Pages visited** lists the pages a visitor went through, newest first, once they have chatted. Dinghy keeps the newest 100 and deletes pages after 90 days.
- Owners and admins can change the chat's title, greeting and away text in **Settings > Install**.
- The operator app can play a soft chime for a new visitor message. **Alerts > Play a sound for new messages** turns it off on this device.
- A search box above the conversation list finds conversations by the visitor's name, email or user ID, or by message text.
- **Analytics** shows conversations per day, time to the first reply, conversations closed and the busiest hours, for the last 7, 30 or 90 days.
- An export holds the widget's texts, the visitors' pages, and each visitor's device, last page and last-seen time.
- API: `POST /v1/widget/{key}/page`.
- API: `GET /v1/operator/workspaces/{workspaceId}/conversations/search`.
- API: `GET /v1/operator/workspaces/{workspaceId}/analytics`.
- API: a conversation's messages have `visitorPages` and `visitorOnline`.
- API: the widget's `me` answer has `chatted`, and its presence answer has `texts`.
- API: the settings have `widgetTexts`, and the settings `PATCH` takes `allowedOrigins`, `widgetTexts` or both.
- API: a new message's `change` event has `fromVisitor`.

### Changed

- The reply email to a visitor links to a page on your Dinghy server, where they can read and reply. Each link works for 30 days.
- A `name` in the token's attributes is the visitor's name when the token has no `name` of its own.
- A conversation's attributes and pages sit in **Visitor details**, folded on a phone so the messages come first.
- Settings fits a phone. The tabs wrap, and **Invite** sits in the title row of **Team**.
- An invite link that expired or was used shows a heading and a way on: **Sign in** or **Open Dinghy**.
- When nobody is online, the widget says "we will reply here" once, in its header.
- On a touch screen, opening the chat no longer brings up the keyboard.
- Fields have darker borders, and buttons, tabs and dropdowns on a phone are at least 44 px tall.

### Deprecated

- The identity token's `claims` field is now `attributes`. Tokens that send `claims` still work in 0.6.0.

### Fixed

- `Dinghy.reset()` no longer leaves a key in the browser's storage for a visitor who never chatted.

## [0.5.0] - 2026-11-08

### Changed

- The operator app has a new look in the brand's yellow, with a sidebar for **Inbox**, **Closed**, **Alerts** and **Settings**.
- Every dropdown is the app's own and works fully with the keyboard.
- The conversation header shows the user ID and the starting page. **Block** and **Delete** moved to its **…** menu.
- Each run of messages shows its time, and its author for an operator. A line splits the days.
- Settings has tabs: **Team**, **Install**, **Allowed sites**, **Signing secret** and **Data**.
- **Profile** and **Sign out** moved to the menu under your name. The workspace name at the top switches workspaces.
- The app says why a workspace's last owner cannot lose the owner role or leave.
- The sign-in, link and setup screens change in place, with no page load.

## [0.4.1] - 2026-11-08

### Added

- On Dinghy Cloud, the logo on the sign-in, signup and link screens links to dinghy.chat. A self-hosted server's screens keep a plain logo.

## [0.4.0] - 2026-11-08

### Upgrading

- Operators now sign in with a link sent to their email, and passwords are gone. Tell your team. The upgrade deletes the stored password hashes.
- Without a mail server, make a link for an operator with `docker compose exec app chat sign-in-link <email>`.
- Accounts, workspaces and open sessions stay.

### Added

- `chat sign-in-link <email>` prints a sign-in link for an existing operator.
- The audit log has `sign_in.limited`, `sign_in.link_sent`, `sign_in.link_used` and `sign_in.link_refused`.
- API: `POST /v1/invites/open` uses a join link.
- API: `POST /v1/auth/magic-link/verify` with `{ token }` uses a sign-in link.
- API: `/v1/meta` has `email`, true when sign-in links go by email.

### Changed

- A sign-in link works once, for 15 minutes. It opens a page with one button, so a mail scanner cannot use it up.
- Joining by invite asks for a name and an email, then emails a link that joins the workspace and signs in.
- `chat setup`, `chat create-operator`, the installer and `bun run dev` print a sign-in link instead of a password.
- Every email has a new, shorter text. The reply to a visitor is signed by the workspace, not by Dinghy.
- API: `POST /v1/invites/join` takes no `password` and answers `{ ok, signInUrl }`.
- API: `POST /v1/signup` takes no `password` and answers `{ ok }`.

### Removed

- `chat reset-password`, the change-password card in Settings, and the forgot and reset password pages.
- The email confirmation step from 0.3.5. Opening a link now confirms the email.
- The audit log's `sign_in.failed`.
- API: the password routes under `/v1/auth`. Every `/v1/auth` route the app does not use answers 404.

### Security

- The sign-in page gives the same answer whether or not the email has an account.
- An email gets at most 5 links an hour from one address and 20 from all, and one address can ask for 30 emails an hour.

## [0.3.7] - 2026-11-08

### Changed

- The image is public at `ghcr.io/dinghy-chat/dinghy`, so an install needs no registry login.

### Fixed

- `chat workspaces` prints the state that the API and the widget act on, such as `read_only` or `waiting_payment`. It used to print `active` for those.

## 0.3.6 and earlier

- Live chat with images, in a small widget for your site, and an operator app for several operators per workspace, with push and email alerts.
- Signed-in visitors through an identity token signed by your server, and anonymous visitors with a browser token.
- A one-command install with `install.sh`: Docker Compose, Postgres, Valkey and Caddy, with a certificate and a nightly backup.
- `chat backup` and `chat restore`, with an optional encrypted copy in S3, and the steps to move Postgres to a new major version.
- Workspace export and import, workspace suspension, a separate origin for images, health checks and metrics.
- AGPL for the server, MIT for the widget, and the cloud's billing code in `ee/`, which stays off unless its settings are set.

[Unreleased]: https://github.com/dinghy-chat/dinghy/compare/v0.117.0...HEAD
[0.117.0]: https://github.com/dinghy-chat/dinghy/compare/v0.116.0...v0.117.0
[0.116.0]: https://github.com/dinghy-chat/dinghy/compare/v0.115.0...v0.116.0
[0.115.0]: https://github.com/dinghy-chat/dinghy/compare/v0.114.0...v0.115.0
[0.114.0]: https://github.com/dinghy-chat/dinghy/compare/v0.113.0...v0.114.0
[0.113.0]: https://github.com/dinghy-chat/dinghy/compare/v0.112.0...v0.113.0
[0.112.0]: https://github.com/dinghy-chat/dinghy/compare/v0.111.0...v0.112.0
[0.111.0]: https://github.com/dinghy-chat/dinghy/compare/v0.110.0...v0.111.0
[0.110.0]: https://github.com/dinghy-chat/dinghy/compare/v0.109.0...v0.110.0
[0.109.0]: https://github.com/dinghy-chat/dinghy/compare/v0.108.0...v0.109.0
[0.108.0]: https://github.com/dinghy-chat/dinghy/compare/v0.107.0...v0.108.0
[0.107.0]: https://github.com/dinghy-chat/dinghy/compare/v0.106.0...v0.107.0
[0.106.0]: https://github.com/dinghy-chat/dinghy/compare/v0.105.0...v0.106.0
[0.105.0]: https://github.com/dinghy-chat/dinghy/compare/v0.104.0...v0.105.0
[0.104.0]: https://github.com/dinghy-chat/dinghy/compare/v0.103.0...v0.104.0
[0.103.0]: https://github.com/dinghy-chat/dinghy/compare/v0.102.0...v0.103.0
[0.102.0]: https://github.com/dinghy-chat/dinghy/compare/v0.101.0...v0.102.0
[0.101.0]: https://github.com/dinghy-chat/dinghy/compare/v0.100.0...v0.101.0
[0.100.0]: https://github.com/dinghy-chat/dinghy/compare/v0.99.1...v0.100.0
[0.99.1]: https://github.com/dinghy-chat/dinghy/compare/v0.99.0...v0.99.1
[0.99.0]: https://github.com/dinghy-chat/dinghy/compare/v0.98.0...v0.99.0
[0.98.0]: https://github.com/dinghy-chat/dinghy/compare/v0.97.0...v0.98.0
[0.97.0]: https://github.com/dinghy-chat/dinghy/compare/v0.96.0...v0.97.0
[0.96.0]: https://github.com/dinghy-chat/dinghy/compare/v0.95.0...v0.96.0
[0.95.0]: https://github.com/dinghy-chat/dinghy/compare/v0.94.0...v0.95.0
[0.94.0]: https://github.com/dinghy-chat/dinghy/compare/v0.93.0...v0.94.0
[0.93.0]: https://github.com/dinghy-chat/dinghy/compare/v0.92.0...v0.93.0
[0.92.0]: https://github.com/dinghy-chat/dinghy/compare/v0.91.0...v0.92.0
[0.91.0]: https://github.com/dinghy-chat/dinghy/compare/v0.90.0...v0.91.0
[0.90.0]: https://github.com/dinghy-chat/dinghy/compare/v0.89.0...v0.90.0
[0.89.0]: https://github.com/dinghy-chat/dinghy/compare/v0.88.0...v0.89.0
[0.88.0]: https://github.com/dinghy-chat/dinghy/compare/v0.87.0...v0.88.0
[0.87.0]: https://github.com/dinghy-chat/dinghy/compare/v0.86.0...v0.87.0
[0.86.0]: https://github.com/dinghy-chat/dinghy/compare/v0.85.0...v0.86.0
[0.85.0]: https://github.com/dinghy-chat/dinghy/compare/v0.84.0...v0.85.0
[0.84.0]: https://github.com/dinghy-chat/dinghy/compare/v0.83.0...v0.84.0
[0.83.0]: https://github.com/dinghy-chat/dinghy/compare/v0.82.2...v0.83.0
[0.82.2]: https://github.com/dinghy-chat/dinghy/compare/v0.82.1...v0.82.2
[0.82.1]: https://github.com/dinghy-chat/dinghy/compare/v0.82.0...v0.82.1
[0.82.0]: https://github.com/dinghy-chat/dinghy/compare/v0.81.2...v0.82.0
[0.81.2]: https://github.com/dinghy-chat/dinghy/compare/v0.81.1...v0.81.2
[0.81.1]: https://github.com/dinghy-chat/dinghy/compare/v0.81.0...v0.81.1
[0.81.0]: https://github.com/dinghy-chat/dinghy/compare/v0.80.0...v0.81.0
[0.80.0]: https://github.com/dinghy-chat/dinghy/compare/v0.79.0...v0.80.0
[0.79.0]: https://github.com/dinghy-chat/dinghy/compare/v0.78.0...v0.79.0
[0.78.0]: https://github.com/dinghy-chat/dinghy/compare/v0.77.0...v0.78.0
[0.77.0]: https://github.com/dinghy-chat/dinghy/compare/v0.76.0...v0.77.0
[0.76.0]: https://github.com/dinghy-chat/dinghy/compare/v0.75.1...v0.76.0
[0.75.1]: https://github.com/dinghy-chat/dinghy/compare/v0.75.0...v0.75.1
[0.75.0]: https://github.com/dinghy-chat/dinghy/compare/v0.74.0...v0.75.0
[0.74.0]: https://github.com/dinghy-chat/dinghy/compare/v0.73.1...v0.74.0
[0.73.1]: https://github.com/dinghy-chat/dinghy/compare/v0.73.0...v0.73.1
[0.73.0]: https://github.com/dinghy-chat/dinghy/compare/v0.72.0...v0.73.0
[0.72.0]: https://github.com/dinghy-chat/dinghy/compare/v0.71.0...v0.72.0
[0.71.0]: https://github.com/dinghy-chat/dinghy/compare/v0.70.0...v0.71.0
[0.70.0]: https://github.com/dinghy-chat/dinghy/compare/v0.69.0...v0.70.0
[0.69.0]: https://github.com/dinghy-chat/dinghy/compare/v0.68.0...v0.69.0
[0.68.0]: https://github.com/dinghy-chat/dinghy/compare/v0.67.0...v0.68.0
[0.67.0]: https://github.com/dinghy-chat/dinghy/compare/v0.66.0...v0.67.0
[0.66.0]: https://github.com/dinghy-chat/dinghy/compare/v0.65.0...v0.66.0
[0.65.0]: https://github.com/dinghy-chat/dinghy/compare/v0.64.0...v0.65.0
[0.64.0]: https://github.com/dinghy-chat/dinghy/compare/v0.63.0...v0.64.0
[0.63.0]: https://github.com/dinghy-chat/dinghy/compare/v0.62.1...v0.63.0
[0.62.1]: https://github.com/dinghy-chat/dinghy/compare/v0.62.0...v0.62.1
[0.62.0]: https://github.com/dinghy-chat/dinghy/compare/v0.61.0...v0.62.0
[0.61.0]: https://github.com/dinghy-chat/dinghy/compare/v0.60.2...v0.61.0
[0.60.2]: https://github.com/dinghy-chat/dinghy/compare/v0.60.1...v0.60.2
[0.60.1]: https://github.com/dinghy-chat/dinghy/compare/v0.60.0...v0.60.1
[0.60.0]: https://github.com/dinghy-chat/dinghy/compare/v0.59.1...v0.60.0
[0.59.1]: https://github.com/dinghy-chat/dinghy/compare/v0.59.0...v0.59.1
[0.59.0]: https://github.com/dinghy-chat/dinghy/compare/v0.58.0...v0.59.0
[0.58.0]: https://github.com/dinghy-chat/dinghy/compare/v0.57.0...v0.58.0
[0.57.0]: https://github.com/dinghy-chat/dinghy/compare/v0.56.0...v0.57.0
[0.56.0]: https://github.com/dinghy-chat/dinghy/compare/v0.55.0...v0.56.0
[0.55.0]: https://github.com/dinghy-chat/dinghy/compare/v0.54.1...v0.55.0
[0.54.1]: https://github.com/dinghy-chat/dinghy/compare/v0.54.0...v0.54.1
[0.54.0]: https://github.com/dinghy-chat/dinghy/compare/v0.53.0...v0.54.0
[0.53.0]: https://github.com/dinghy-chat/dinghy/compare/v0.52.0...v0.53.0
[0.52.0]: https://github.com/dinghy-chat/dinghy/compare/v0.51.0...v0.52.0
[0.51.0]: https://github.com/dinghy-chat/dinghy/compare/v0.50.0...v0.51.0
[0.50.0]: https://github.com/dinghy-chat/dinghy/compare/v0.49.0...v0.50.0
[0.49.0]: https://github.com/dinghy-chat/dinghy/compare/v0.48.0...v0.49.0
[0.48.0]: https://github.com/dinghy-chat/dinghy/compare/v0.47.0...v0.48.0
[0.47.0]: https://github.com/dinghy-chat/dinghy/compare/v0.46.0...v0.47.0
[0.46.0]: https://github.com/dinghy-chat/dinghy/compare/v0.45.0...v0.46.0
[0.45.0]: https://github.com/dinghy-chat/dinghy/compare/v0.44.0...v0.45.0
[0.44.0]: https://github.com/dinghy-chat/dinghy/compare/v0.43.0...v0.44.0
[0.43.0]: https://github.com/dinghy-chat/dinghy/compare/v0.42.0...v0.43.0
[0.42.0]: https://github.com/dinghy-chat/dinghy/compare/v0.41.1...v0.42.0
[0.41.1]: https://github.com/dinghy-chat/dinghy/compare/v0.41.0...v0.41.1
[0.41.0]: https://github.com/dinghy-chat/dinghy/compare/v0.40.0...v0.41.0
[0.40.0]: https://github.com/dinghy-chat/dinghy/compare/v0.39.0...v0.40.0
[0.39.0]: https://github.com/dinghy-chat/dinghy/compare/v0.38.0...v0.39.0
[0.38.0]: https://github.com/dinghy-chat/dinghy/compare/v0.37.0...v0.38.0
[0.37.0]: https://github.com/dinghy-chat/dinghy/compare/v0.36.0...v0.37.0
[0.36.0]: https://github.com/dinghy-chat/dinghy/compare/v0.35.0...v0.36.0
[0.35.0]: https://github.com/dinghy-chat/dinghy/compare/v0.34.0...v0.35.0
[0.34.0]: https://github.com/dinghy-chat/dinghy/compare/v0.33.1...v0.34.0
[0.33.1]: https://github.com/dinghy-chat/dinghy/compare/v0.33.0...v0.33.1
[0.33.0]: https://github.com/dinghy-chat/dinghy/compare/v0.32.0...v0.33.0
[0.32.0]: https://github.com/dinghy-chat/dinghy/compare/v0.31.1...v0.32.0
[0.31.1]: https://github.com/dinghy-chat/dinghy/compare/v0.31.0...v0.31.1
[0.31.0]: https://github.com/dinghy-chat/dinghy/compare/v0.30.1...v0.31.0
[0.30.1]: https://github.com/dinghy-chat/dinghy/compare/v0.30.0...v0.30.1
[0.30.0]: https://github.com/dinghy-chat/dinghy/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/dinghy-chat/dinghy/compare/v0.28.0...v0.29.0
[0.28.0]: https://github.com/dinghy-chat/dinghy/compare/v0.27.0...v0.28.0
[0.27.0]: https://github.com/dinghy-chat/dinghy/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/dinghy-chat/dinghy/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/dinghy-chat/dinghy/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/dinghy-chat/dinghy/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/dinghy-chat/dinghy/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/dinghy-chat/dinghy/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/dinghy-chat/dinghy/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/dinghy-chat/dinghy/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/dinghy-chat/dinghy/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/dinghy-chat/dinghy/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/dinghy-chat/dinghy/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/dinghy-chat/dinghy/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/dinghy-chat/dinghy/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/dinghy-chat/dinghy/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/dinghy-chat/dinghy/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/dinghy-chat/dinghy/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/dinghy-chat/dinghy/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/dinghy-chat/dinghy/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/dinghy-chat/dinghy/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/dinghy-chat/dinghy/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/dinghy-chat/dinghy/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/dinghy-chat/dinghy/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/dinghy-chat/dinghy/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/dinghy-chat/dinghy/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/dinghy-chat/dinghy/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/dinghy-chat/dinghy/compare/v0.3.7...v0.4.0
[0.3.7]: https://github.com/dinghy-chat/dinghy/compare/v0.3.6...v0.3.7
