# Use the operator app

[Answer a chat](#answer-a-chat) · [Get alerts](#get-alerts) · [Set up your phone](#phone-notifications) · [Invite teammates](#set-up-your-team) · [Change the widget](#change-the-widget) · [Other settings](#the-other-settings)

To sign in on the web, open your Dinghy address and enter your email. Select **Email me a sign-in link**. Open the email link and select **Sign in**. The link works once, for 15 minutes. Only the button uses it, so a mail scanner can open the link safely.

## Answer a chat

1. Open **Inbox**. New conversations appear without a reload. If it's empty, [send yourself a test message](add-to-your-site.md#test-a-message-both-ways).
2. Select a conversation and check that **Reply** is selected. **Note** sends text only to your team.
3. Write your answer and select the send button. On a computer, Enter also sends. On a phone, Return starts a new line.

![The operator app with a conversation open](media/inbox.webp)

The web inbox and the mobile apps open a long conversation at its newest 100 messages. Scroll up to load older messages. **Find** searches the whole conversation. Select a quote to go to the original message, even if it is on an older page.

### Find a conversation

Select **Load more** at the bottom of the inbox to see older conversations. The web inbox loads 50 at a time. By default, the phone loads the 100 most recent conversations that match your filter, then groups them. For the longest waits across the team, tap **All chats** and choose **Longest wait**. This list includes chats assigned to teammates and has no groups. Each group counts the rows you loaded. The waiting count covers the whole workspace. The phone shows the longest wait only when the list includes everyone waiting for you.

On the phone, a search with one or two characters checks the conversations you loaded. Select **Load more** to check older ones, or type at least three characters to search the server.

The red number counts people waiting for a reply in conversations assigned to you or to nobody. It excludes snoozed conversations and those assigned to teammates. The tab title and the installed web app icon show the count for the open workspace. A red dot on the browser tab means someone needs your reply in any of your workspaces. If the workspace switcher also shows a red dot, open it to see which other workspaces need a reply.

Open the filter beside the search box. Choose **Open** or **Closed**. Teams of more than one can also choose **All**, **Mine** or **Unassigned**. If your team uses labels, **Label** filters by one label. A dot marks an active filter. The address keeps those choices when you reload or share the link.

In the web inbox, choose **All open** to see **Order**. **Newest activity** is the default. **Longest wait** shows who's waited longest for a reply, then sorts the remaining conversations by newest activity.

If your site sends details with `setContext()`, they show in italics under **Details**. Visitors can change these details in their browser, so do not use them to verify identity or account access.

### Format a reply or send a file

Messages can carry a little formatting, written as Markdown: `**bold**`, `*italic*`, `` `code` ``, a block between two lines of three backticks, `[words](https://example.com)` for a link, and lines that start with `-` or `1.` for a list. A web address becomes a link by itself. The buttons under the reply box, and Cmd or Ctrl with B, I, E and K, add the marks around the selected words. Visitors see the formatting in the widget and in reply emails, and can type it too. Links open in a new tab, and only `http`, `https` and `mailto` links work. HTML, images and headings stay plain text.

To send an image or a file, paste it, drag it onto the chat, or select the attach button. An image must be PNG, JPEG or WebP, under 5 MB and under 16 megapixels. A JPEG photo can be up to 20 MB, because the browser resizes it before it goes. A file can be a PDF, TXT, CSV, LOG, JSON, ZIP, DOC, DOCX, XLS, XLSX, PPT, PPTX, ODT, ODS, MP4 or MOV, up to 10 MB. A file shows as its name and size, and selecting it downloads it: Dinghy never opens a file in the page. Dinghy does not scan files for viruses, so open a visitor's file with the care you give an email attachment. A CSV can hold spreadsheet formulas that run when a spreadsheet app opens it, so open a visitor's CSV with the same care, or import it as plain text.

Visitors can send the same files while **Visitors can send files** is on in **Settings > Appearance**. It is on for a new workspace, and off for one from before the release that added files, until an owner or admin turns it on. Your team can always send files.

### Recover an interrupted send

If a message shows **Not sent**, select it to try again. You can switch conversations without losing it.

If a tab closes during a send, reopen the inbox in the same browser within 24 hours. Use the same account and workspace. Look for **Check send** and open that conversation. Dinghy checks the history for a matching message. It never resends a recovered message automatically.

- Select **Retry send** to try again with the original message ID. The visitor gets at most one copy. An internal note stays private.
- Select **Discard** to remove the saved copy. This does not recall a message that already reached the server.

This browser stores unconfirmed replies, notes and files locally. The inbox removes copies older than 24 hours when it opens. It also clears saved copies when you sign out or Dinghy confirms that your session ended. On a shared computer, make sure sign-out succeeds before you leave. If the browser cannot store a send, the warning tells you to keep the tab open.

### Notes and saved replies

To write something only your team sees, choose **Note** above the reply box, write it and select **Add note**. The box turns yellow, and the note shows in a yellow bubble labeled **Internal note** with its author. The visitor never sees a note, in the chat or in an email, and a note does not assign the conversation. You can edit your own notes at any time and delete them as replies. A note can quote any message, but a reply cannot quote a note. Notes take text only, and the box goes back to **Reply** when you open another conversation.

To ask a teammate about a chat, type **@** in a note and pick them from the list, or type `@` and their name as it shows in **Team**. The note keeps `@Name` in its text. Each teammate it mentions, up to 10, gets an alert with the note's text, by push and by email as their [alert settings](#get-alerts) say, even when the chat is not theirs, and the conversation shows as unread for them. A note with no mention alerts nobody. When you edit a note, only the teammates it did not mention before get an alert, and the conversation stays as they last read it.

To answer a common question in your team's words, type **/** at the start of a word in the reply box or the note box. A list shows the [saved replies](#saved-replies) whose shortcut holds what you type after it. Use the arrow keys to choose one, and press Enter or Tab to put its text in the box, where you can change it before you send. Esc closes the list.

### Organize conversations

To sort conversations, such as billing questions or bug reports, give them labels. Press **L** in a conversation, or select the tag button beside **Who answers** or in the panel on the right. Type to find a label, and check or uncheck it. To make a new one, type its name and press Enter, or select **Add "name"**. Anyone on the team can do this, and a workspace keeps up to 100 labels. Labels show as small colored pills under the visitor's name in the conversation, and on its row in the Inbox. Owners and admins rename, recolor and delete them in [Settings > Labels](#labels).

To act on several conversations at once, choose them in the list. Point at a row and check the box over its picture, press **X** on the open conversation, or hold Shift and check a box to choose every row between it and the last one you chose. On a phone, press and hold a row, then tap the others. While rows are chosen, a bar takes the search's place and shows how many are chosen. The box beside the count chooses every row the list shows. The bar's buttons **Close** them, **Assign** them and **Label** them, and the **More actions** menu has **Mark read** and, for owners and admins, **Delete**, which asks first with the count, such as "Delete 12 conversations?". In a read-only or suspended workspace, the bar has **Mark read** alone. Each conversation changes as it would alone, so webhooks and alerts behave the same. A message then says how many changed, how many needed no change, such as a conversation that was closed already, and how many were skipped. If the connection fails partway, it says what was done before it. The cross or Esc clears the choice. There is no reply to many at once.

### Check delivery and email replies

When you close a conversation, a visitor who gave an email gets the conversation by email 5 minutes later, if someone on the team replied, with a link to continue the chat. After the first one, each email holds only the messages since the last transcript the visitor got. Reopening it within the 5 minutes cancels it. **Email transcript** in the conversation's **…** menu sends the whole conversation now. An email holds the newest messages that fit, at most 100, so Gmail does not cut it, and says how many earlier ones are in the chat. **Settings > Appearance** turns the email at close off.

Under your team's last reply, a small line says how far it got: **Sent** when Dinghy stored it, **Sent by email** when a reply email carried it to the visitor, **Email failed** when that email could not go, and **Read in chat** once the visitor has seen it in the widget. Point at an earlier reply to see its line. The line changes by itself when the visitor reads.

Select **Email failed** to open **Message info**. It shows when the email failed, how many attempts Dinghy made and the reason, if known. Dinghy makes up to six attempts. It stops early if the mail server refuses the address. The reply stays in the chat. If you need help, give support the delivery ID. For an older failure, Dinghy may have only the time, count and ID.

Select **Retry email** there to send the email again. Dinghy makes up to six more attempts. **Email failed** stays under the reply until an email goes out, then it changes to **Sent by email**. The email holds the replies the visitor has not read yet. If the failed email was a transcript, Dinghy sends the whole conversation. Dinghy waits at least 15 minutes between two reply emails to the same visitor. You cannot retry once the visitor has read the reply in the chat, has turned off these emails, or got 5 emails in the last 24 hours. If the reason was a timeout, the first email may have arrived, so the visitor can get it twice.

To correct your own text reply, open its **…** menu and choose **Edit**. If the visitor has read it, **Already read** appears under **Edit**. You can still save the correction. The visitor sees the new text in the same message. You cannot edit a reply while Dinghy sends it by email or in a transcript, after delivery, or once it is 30 days old.

When your server has [replies by email](replies-by-email.md) on, a visitor can answer a reply email or a transcript. Their answer goes into the conversation that email was about, reopens it if it was closed, and alerts you like any message. A small line under it says **Replied by email**. Dinghy keeps what they wrote above the quote of your email, and up to 5 attachments with the chat's limits. When an attachment could not go in, the message says so. If the answer came from an address other than the visitor's email, such as an address it was forwarded from, the line names it: **Replied by email from ada@example.org**. The reply address proves which conversation the answer belongs to, not who wrote it, so check before you share account details.

### See who is active

If two of you open the same conversation, each sees "… has this conversation open", so you do not answer twice. It means only that the conversation is open on their screen.

While a visitor with an open conversation types in the widget, the thread shows their words in a faded bubble with moving dots, and the Inbox shows **typing...** in place of the last message. It goes when they send, empty the box, or stop for 6 seconds. Dinghy does not store these words. An owner or admin turns this off with **Show what visitors type before they send** in **Settings > Workspace**, and then the widget stops sending unsent text.

**Visitors** shows who is on your site now: a world map with a yellow dot for each country, larger with more people, and below it each open page with its country, the visitor's local time, the page, how long they have been on the site, their device and where they came from. A visitor who has chatted shows their name and **Chatting**, which opens their conversation, or **Waiting** with the minutes since their last message when it still has no reply. The filters at the top show **Everyone**, **Chatting**, **Waiting** and **Known**, and next to the count of people on the site a small chart shows the last hour. Under the list, a line gives the median and longest time on site of the people listed, and how many are in daytime where they are. Below the map, **Pages now**, **Came from now**, **Countries** and **Devices** count the people here now. The site's numbers over a period are on [Analytics](#see-how-support-is-going). The number next to **Visitors** in the sidebar counts them. A tab leaves the list a minute and a half after it closes or goes to the background. [What the widget sends](add-to-your-site.md#what-operators-see-about-a-visitor) explains what this collects.

### Search messages

To find a conversation, type at least three characters in the search box above the list. It searches open and closed conversations by the visitor's name, email or user ID, and by what anyone wrote, including notes. Each result shows the matching message under it with your words marked, and how many messages match, such as **3 matches**. Press Escape or empty the box to go back to the list.

A conversation that you open from the search opens with its find bar at the top, at the newest message that holds your words, with every match marked. To find words in any conversation, choose **Find in this conversation** in its **…** menu, or press **F**. The bar counts the messages that hold the words, such as **2 of 5**. Press Enter or the up arrow for an older match, Shift+Enter or the down arrow for a newer one, and Esc or the cross to close the bar.

When you scroll up in a conversation, a new message does not move you down. A round arrow at the bottom takes you back to the newest message, and shows a blue dot when a message came in below. Your own reply always takes you down.

### Assign, close or snooze a conversation

Under the visitor's name, the header shows their email and user ID, when the name does not already show them, and the page where they started. The next line shows **Chat is open** while the visitor has the chat open, or when they were last seen, then their browser and system, such as "Chrome on macOS". Below that is the last page they were on, which opens in a new tab; when it is the page where they started, the header names it only once. If Dinghy cannot tell whether they are online, it says nothing about it. On the right are the controls:

| Control | What it does |
|---|---|
| Who answers | A list that gives the conversation to one person on your team or to the whole team, which takes it from a bot, or back to the bot that took part last |
| **Close** | Moves it under **Closed** in the Inbox and opens the next conversation in the list, or none when no other is left. If a reply is still sending or failed, the conversation stays on screen so you can retry it. **Reopen** brings it back. If the visitor writes after a close, their message reopens it, with its assignee |
| **…** then **Snooze** | Keeps it open, but out of the people waiting for you: **until they reply**, **until tomorrow** (9:00 your time) or **until next week** (Monday 9:00). The list shows **Snoozed** in place of **Waiting for a reply**. A message from the visitor ends it, and your own replies do not. **Unsnooze** in the same place ends it now, and so does a close |
| **…** then **Block** | Stops this visitor from sending messages. **Unblock** in the same place undoes it, and so does **Blocked visitors** in **Settings > Workspace** |
| **…** then **Delete** | Deletes the conversation and its images and files for good, after you confirm. Owners and admins only |

### Read visitor details

For a signed-in user, the conversation shows the name, email, user ID and custom attributes that [your site sent](add-to-your-site.md#show-who-is-chatting). An attribute that is a web address is a link.

On the right of a conversation, a panel shows who the visitor is: their name, email and whether the chat is open, who answers and the status, their country with its flag, local time, device, the language of their chat and current page, then folds for **Details** (the user ID, the signed attributes from A to Z, and what the page sent in italics), **Pages visited**, **Other conversations** of the same person, and a **Note** that only your team sees, saved when you click away. Each fold opens or closes, and the browser remembers it. **Details** shows the first 8, and **Show all** adds the rest until you select **Show fewer**. To see a detail first, such as the plan, point at it and select the pin on its right. On a phone, open the person under **Contacts**, then the full list under **Details from your site**, where each detail has its pin. Pinned details follow the user ID, in the order you pinned them, for every contact and the whole team. Any member can pin or unpin, up to 20 per workspace. The button at the right of the header shows or hides the panel. On a screen under 1200 pixels wide, it opens over the conversation instead.

**View contact** opens the person's page under **Contacts** in the sidebar. **Contacts** lists everyone who has started a conversation, with their company (a signed `company` attribute), country, when they were last seen and first seen, and how many conversations they had. Search by name, email or user ID, sort by last or first seen, and **Export CSV** downloads them all. **Attributes and events**, beside **People**, lists the attributes and events your app sends about the 1,000 contacts seen last, with how many contacts have each, when it was last seen and the campaigns that use it, so a misspelled or unused name stands out. A contact's page shows the person on a blue band: their name, **Signed in** when your site signs them in, their company, email with a copy button, and whether they are on your site now with the page they are on, or when they were last seen. **Open conversation** opens their newest open conversation, or their newest one when none is open. Tiles show their local time, location, device, when they were first seen and how many conversations they had. Under them, **Conversations** lists each conversation with its status, last message, message count, assignee or who closed it, and how long the first reply took, and **Pages visited** shows the pages as a timeline, with a pause of over 30 minutes before another day starting an earlier visit under its date and the current page marked **Here now**. Beside them are the **Note** and **Details from your site**. The **…** menu has **Edit name and email** for a visitor your site did not sign in, **Block** or **Unblock**, and for owners and admins **Delete contact**, which deletes the person with all their conversations, messages and images.

**Pages visited** lists the pages the visitor went through after they first chatted, newest first, with how long ago. Each one shows the page's title, or its address when it has none, and opens in a new tab. It shows 5, and **Show all** shows up to 20. The list reads the pages again every 30 seconds. Dinghy keeps a visitor's newest 100 pages for 90 days, and deleting the visitor's last conversation deletes them.

### Finish workspace setup

Owners and admins see **Get started** above their name in the sidebar. The ring shows progress through 2 steps. Select a step to open its page.

1. Install the widget. Open a page on an allowed site to register the install.
2. Send yourself a message from your site. The step completes when the conversation reaches the inbox.

The list also has 4 optional steps, which do not count: add a logo, customize the widget, turn on your own notifications and invite a teammate. Dinghy checks each step for you. The list goes away once the 2 steps are done. **Hide for good** hides the checklist for you on every device.

## Keyboard shortcuts

Press **?** anywhere in the app, or open **Help** at the bottom of the sidebar, for the list of keys. **Help** also links to these docs. The app shows a key where it applies too: next to a sidebar item when you point at it, in the empty search and reply boxes, and in a button's tooltip.

On Dinghy Cloud, **Chat with us** above **Help** opens a chat with Dinghy's team over the page you are on. If you are the workspace's first owner, it is the chat that Julien, Dinghy's founder, started in your inbox: a message in one place also shows in the other, and your team can read it in the inbox. Dinghy's team may open it once to ask how it is going, and that question reaches your inbox when you answer it. Anyone else gets a chat of their own, which teammates do not see, and a red dot on the button means a new reply.

Search the list by action or key. An arrow means press the next key in sequence. A plus sign means press the keys together. Press **Esc** to clear a search, then **Esc** again to close the list.

| Key | What it does |
|---|---|
| **?** | Shows every shortcut |
| **/** | Puts the cursor in the search box |
| **G** then **I**, **C**, **V**, **A**, **M** or **S** | Opens Inbox, Contacts, Visitors, Analytics, Campaigns or Settings |
| **J** and **K** | Open the next or the previous conversation in the list |
| **X** | Chooses the open conversation for a [bulk action](#answer-a-chat), or takes it out |
| **R** and **N** | Put the cursor in the reply box, as a reply or as a note |
| **Shift+E** | Closes the conversation and opens the next one in the list. On a closed conversation, reopens it |
| **A** and **I** | Open **Who answers**, or assign the conversation to you |
| **L** | Opens the conversation's labels |
| **F** | Opens the find bar, to find words in the conversation |
| **.** | Opens the **…** menu |
| **P** | Shows or hides the visitor's panel |
| **Esc** | Leaves the reply box, so the keys work again. On a small screen, it also goes back to the list |

The keys work only while you are not typing in a box. If you use speech input, or keys run by mistake, turn off **Single-key shortcuts** in the list of keys. This applies only to this browser.

## See how support is going

Select **Analytics** in the sidebar. Every member can see it. Pick the last 7, 30 or 90 days in the list at the top right. Days and hours are in your browser's time zone, which the line under the title names.

The **Conversations** tab is about the conversations that started in that period:

| Number | What it means |
|---|---|
| **Conversations started** | How many started |
| **First reply time (median)** | Half of the answered ones got their first reply within this time, counted from the conversation's start. Unanswered ones do not count |
| **First reply time for 90% of answered chats** | 9 in 10 of the answered ones got their first reply within this time. Unanswered ones do not count |
| **First reply within 5 minutes** | The share of all of them, answered or not, with a first reply within 5 minutes |
| **Started in this period and now closed** | How many of them are closed now |

Under a number, a change compares it with the period of the same length just before, so a week that ends now is compared with the 7 days before it.

A first reply can come from a person on your team or from software that uses an [API key](api.md#api-keys). Both count. On Dinghy Cloud, the welcome chat counts nowhere.

**Rated good** shows the percentage of rated conversations marked Good, plus both counts. It appears once a conversation started in this period has a rating. Only the latest rating per conversation counts.

Below are the conversations per day, **Who sent the first reply**, by person or API key, the busiest hours, as a grid of weekdays by hours where a darker square means more conversations started then, and **Conversations by label**, which counts the period's conversations by each label they have now. Hold the pointer over a bar, a square or a point of a small line to see its number. With no conversation in the period, the tab says so. To turn your busiest hours into the number of people you need on shift, use the [staffing calculator](https://dinghy.chat/tools/staffing-calculator).

The **Your site** tab shows the same period for the site: the visits with their chart per day, page views, the chat rate (chats that visitors started per visit) and the busiest moment, the most people on the site at once. Each compares with the period just before once Dinghy has counted the site for that long. **Top pages** and **Top sources** list the pages people saw most and the sites they came from. A visit is a page opened from another site or from nowhere, so a click from one of your pages to the next is not a new one. Dinghy counts each hour with no cookie and no stored ID, and keeps the hours 182 days.

## Send campaigns

Select **Campaigns** in the sidebar. A campaign sends a message by itself, to the people who match its audience, when its trigger comes. The list shows each campaign's status, its trigger and how many messages it sent, and how many were read, answered or reached the goal. The tabs above it keep one status. Each row's **⋯** menu has **Rename**, and **Delete campaign** while the campaign never sent a message, or **End campaign** once it did. Start from a template under the list, or with **New campaign**.

The editor has the name and key, the audience, the trigger and the message. The pencil beside the name says you can rename it in place. **More options** holds an A/B test, how it shows, its delivery, with both email settings, and its rules, and opens by itself on a campaign that changes one of them. An attribute key or an event name suggests the ones your contacts have. The message's text shows a variable that does not read, such as `{{ nickname }}`, under it. The audience counts the people who match now, and a trigger on a match or an event says how many people it would have reached in the last 7 days. The preview beside it shows the message as visitors will see it, with its variables filled for a sample contact named Alex, in light or dark, in each language and on a phone. A visitor gets the translation for their chat's language, and anyone else gets **Default**. An A/B test splits people by shares in percent.

**From** picks who the message comes from: the team, a member, or **Whoever saves it**, which is you once you save. A new campaign has **Save draft**, and a saved draft saves itself as you type. **Go live** asks first, with what the campaign will do, then starts it. A live campaign has **Save** and **Pause**, and a paused one **Save** and **Resume**. A pause keeps the changes you have not saved yet. The **⋯** menu has **Send me a test**, which sends the saved campaign to a test visitor named after you and says which rule would hold a real message now, **Copy as code**, which gives the same campaign as JSON and as an SDK call, and **Delete campaign** or **End campaign**. Deleting a live campaign pauses it first. **Results** shows its numbers per day, per variant and per button. [Campaigns](campaigns.md) explains each part.

The page's **⋯** menu has **Pause all campaigns** while a campaign is live, which holds every campaign's messages until you resume them, and the banner says who paused them. Pausing the bots does not pause campaigns. **Time between messages** is the fewest hours between two messages from any campaign to one visitor.

Every member can read campaigns and send a test to themselves. Only owners and admins can change them.

## Get alerts

Open **Settings > Notifications**. The first four settings control your own alerts. If a service is missing, select anywhere on its row to see what your server administrator needs to configure. Refresh this page after setup.

- **Browser notifications** sends a push notification when a visitor writes, and when a teammate mentions you in a note. It is set per browser, and covers every workspace you are in. Turn it on in each browser you use. Select **Turn on**, then **Send a test** to see if it works. A private window usually cannot turn this on.
- **Telegram** sends the same alerts to your own Telegram chat, for every workspace you are in. It needs a Telegram bot on your server. Select **Connect Telegram**, then **Open Telegram**, and press **Start** in the chat. The link works for 10 minutes. Select **Disconnect** to stop.
- **Email** is set per workspace, so turn it on in each workspace where you want emails. It needs a mail server on your Dinghy install. A burst of messages in one conversation sends one email. A note that mentions you sends its own email each time.
- **Sound** is set per browser. Select **Preview** to hear the chime without changing the setting. It plays a short chime when a visitor writes in a conversation you don't have open, or while the app's window is in the background. It is on unless you turn it off. The browser plays it only after your first click or key press in the app. A tab you are not on holds no live connection, so it stays silent: turn on notifications for that.

Two more settings choose what alerts you by browser, phone, Telegram and email. They are per workspace, and only yours. A teammate's mention always alerts you.

- **Conversations that alert you** is **All conversations** unless you change it. **Mine and unassigned** leaves out the ones assigned to a teammate. **Only my mentions** leaves out every visitor message.
- **Pause alerts while I'm away** stops visitor messages from alerting you while your status is **Away**. It is off unless you turn it on.

Owners and admins can also turn on an alert for a visitor who waits too long: see [Automations](#automations). It follows both of these settings.

### Visitor emails

If your server sends email, owners and admins can choose when to email visitors about unread replies. In **Settings > Notifications > Visitor emails**, select **After 1 minute**, **After 5 minutes** (the default), **After 15 minutes**, **After 30 minutes** or **Never**. The choice applies to the whole workspace.

Dinghy groups unread replies into one email. Each new reply gets the full wait. If the visitor reads all the replies first, Dinghy skips the email. It waits at least 15 minutes between reminders to the same visitor.

A workspace can send up to 10 emails a day to one address, including transcripts and messages you send. After that, Dinghy skips further emails to that address. Replies to people who wrote to your support address wait instead. Once the workspace sends 5,000 emails in a day, all further emails to visitors wait.

A new delay applies to new replies. While **Never** is selected, Dinghy also skips reminders that come due. The widget then says you reply in the chat, and still asks for an email address if **Settings > Appearance** says so. **Settings > Appearance** still controls transcripts when a conversation closes.

If someone writes to your [support email](#support-email), Dinghy sends your replies by email even when you select **Never**. In that case, the delay is 5 minutes.

## Phone notifications

### iPhone

[Download Dinghy Chat on the App Store](https://apps.apple.com/app/id6836451908). To use Safari instead, [add the web app to your Home Screen](#iphone-web-app).

### Android

[Get Dinghy Chat on Google Play](https://play.google.com/store/apps/details?id=chat.dinghy.operator). To use your browser instead, [turn on browser notifications](#get-alerts). Installing the web app is optional on Android.

### Sign in and test alerts

1. Open Dinghy Chat. Leave **Dinghy Cloud** selected for a Cloud account. For your own server, select **Self-hosted** and enter its HTTPS address.
2. Enter your email address and tap **Email me a code**.
3. Enter the code from your email. If you use two-step sign-in, enter your authenticator or recovery code next.
4. Allow notifications when your phone asks.
5. Lock your phone and send a message from the widget. Tap the alert to check that it opens the right conversation.

On your own server, two things differ:

- **Sign-in.** The app signs you in with a code by email, so the server needs [a mail server](self-hosting.md#settings).
- **Alerts.** The apps in the stores get push alerts only from Dinghy Cloud. Use [browser notifications](#get-alerts), [Telegram](self-hosting.md#telegram-alerts) or email. If you build the app yourself, set your own Apple and Firebase keys in the [server settings](self-hosting.md#settings).

For support, open **Settings** and scroll to the bottom. Press and hold the line with the app version and build number to copy it. If you cannot sign in, you can also copy it below the email form.

### Answer from your phone

Dinghy Chat shows new messages, what a visitor is typing and your teammates' changes as they happen. The app keeps your last inbox and the chats you opened, so you can read them without a connection. A reply you send without one waits and goes out when you are back.

- **Alerts.** Alerts from one conversation stay together, and reading the conversation removes them. On an iPhone, press and hold an alert to reply from it. On Android, expand a visitor’s alert and tap **Reply**, even when the app is closed. The app opens to send your reply, which goes to the visitor, so an alert about a teammate's note has no **Reply**. The app’s icon counts conversations that need your reply across all your workspaces. Tap the workspace name in the inbox to see each count.
- **Suggested replies.** A conversation marked **Draft ready** shows the suggestion above the message box, to edit, send or discard. **Ask** sends it back with what to change. If a new message arrives while you edit a suggestion, choose **Keep editing** to check it before you send.
- **Help articles.** Open saved replies to search for a public article and insert its link. Owners and admins can also choose **Save as help article** on a reply. The article stays a draft until someone publishes it on the web.
- **Email.** If the sender used a different address from the visitor’s, the message shows that address. Check who replied before sharing account details.
- **Photos and files.** Tap **+** beside the message box, then **Photo**, **Camera** or **File**. Choose up to 10 at once. Open an image to zoom with two fingers or a double tap.
- **Notes.** Type **@** in a note to mention a teammate.
- **The menu of a conversation** has snooze, labels, handoff to a teammate or the team, the transcript and, for owners and admins, delete.
- **Several conversations at once.** Press and hold a conversation in the inbox, then tap others. The bar at the bottom closes, assigns, labels, deletes or marks them read. **Closed** at the top lists closed conversations.
- **Visitors.** Select **Waiting** to see who is still on your site and waiting for an answer.
- **Contacts.** Open a contact and choose **Send a message** in the menu to write to someone outside a chat. Select **Imported, not visited yet** to search imported profiles. Their earlier chats open on the web.
- **Analytics.** Tap an outcome to see the conversations it counts. Select **Your site** to see visits, page views and chats per visit.
- **Team.** Owners and admins can send or cancel invitations in **Settings > Team**.
- **Preferences.** Cloud owners can change **Extra Dinghy tips** under **Notifications** in Settings. On a self-hosted server, owners of the first workspace can preview or change **Usage reports** in **Settings > Workspace**.
- **Web tools.** Select **Settings > More on the web** to open workspace tools in your browser. On Cloud, **Settings > Chat with us** opens support there too. You may need to sign in again.
- **App lock.** Turn it on in **Settings > Privacy** to ask for Face ID, your fingerprint or the phone's passcode when you open the app, and after a minute away.

Signing out removes the inbox, the chats, the drafts and the unsent replies from the phone.

### iPhone web app

1. Open your Dinghy address in Safari.
2. Select Share, then **Add to Home Screen**.
3. Open Dinghy from the Home Screen. Safari sends alerts only for web apps you add to the Home Screen.
4. In **Settings > Notifications**, turn on **Browser notifications** and select **Send a test**.

A phone can delay or drop a notification. Check the inbox directly for urgent work.

## Your profile

Select your name at the bottom of the sidebar, then **Profile**. This opens **Settings > Profile**, where you change the name your teammates see. Visitors see only your first name, next to your replies. **Sign out** is in the same menu.

The same menu sets you **Available** or **Away**, and a dot on your picture shows which: green or gray. It holds in every workspace until you change it. The chat on your site says the team is online while one member is available with the app open, even in a background tab. While you are away, it does not count you, and it says so at its next check, within 30 seconds. Your team still sees which conversation you have open.

**Picture** in **Profile** sets your picture from a PNG, JPEG or WebP of up to 2 MB. Dinghy cuts it to a square. Visitors see it next to your replies and at the top of the chat, and your team sees it in place of your initials in the inbox, a conversation and **Team**. It is the same in every workspace.

**Theme** picks light, dark or **Use device setting** for the operator app. It applies only to this browser.

### Two-step sign-in

After the email link, two-step sign-in asks for a 6-digit code from an authenticator app, such as 1Password, Google Authenticator or Authy. Someone who can read your email still cannot sign in. API keys and connected apps do not use it: they are workspace keys, not sign-ins.

To turn it on, open **Profile**, select **Turn on** under **Two-step sign-in**, and scan the QR code with the app, or type the key under it. Enter the code the app shows, then select **Turn on**. Dinghy then shows 10 recovery codes, once. Copy or download them, and keep them somewhere other than your authenticator app. Each one signs you in once in place of a code. Your other open sessions ask for a code at their next request.

Each new sign-in then opens **Enter your code** after the link. Nothing else in the app works until you enter a code from the app or a recovery code. A code works once. After 5 wrong codes in 15 minutes, Dinghy signs you out and refuses every code until 15 minutes after the first wrong one.

**Profile** shows how many recovery codes you have left. To replace them, select **New recovery codes** and enter a code from the app. Dinghy shows 10 new codes, once, and the old ones stop working.

To turn it off, select **Turn off** and enter a code from the app or a recovery code. Sessions that never passed the check end.

**Settings > Team** shows who has it on, and **Removal requested** while someone asks to remove it.

When the server can send email, Dinghy emails you when two-step sign-in is turned on or off, when a recovery code is used, and when too many wrong codes sign you out. If you did not do it, someone may be able to read your email.

### If you lose your authenticator app

If you still have a recovery code, enter it on **Enter your code**, then make new codes in **Profile**.

If you lost your authenticator app and your recovery codes:

1. Sign in with a new email link.
2. Within 15 minutes of the link, select **Lost your authenticator app and your recovery codes?** on **Enter your code**.
3. Select **Start the 72-hour wait**.

After 72 hours, Dinghy removes two-step sign-in from your account and signs out every session. Your next sign-in needs only the email link, and asks whether to turn two-step sign-in on again.

The request starts only when someone else can stop it: another owner or admin of one of your workspaces, or another session of yours that passed the check, such as a signed-in laptop. Dinghy then warns:

- you, by email, with a link to cancel, and again 24 hours before the end
- your devices that get alerts, with a push alert
- every session of yours that passed the check, with a banner and **Cancel the request**
- the owners and admins of your workspaces, by email and in **Settings > Team**

To stop the request, do one of these:

- Select **Cancel the request** on the page that the email's link opens. Opening the link alone changes nothing.
- Select **Cancel the request** on the banner.
- Enter a code from your app or a recovery code on **Enter your code**.

A cancel signs out every session that never passed the check, and no new request can start for 7 days. Dinghy also emails you to secure your email account, because someone else may read it.

If nobody else can stop the request, the screen sends you to a manual review instead. On Dinghy Cloud, write to the address it shows, with your last invoice number and the last 4 digits of the card that pays for Dinghy. In a free trial, send the name of your workspace instead. On your own server, ask its admin to run `chat two-factor-reset <email>`, as [Self-hosting](self-hosting.md#common-commands) shows.

### Reset a teammate's two-step sign-in

In **Settings > Team**, owners reset two-step sign-in for admins and members, and admins for members, with the lock button on their row. Nobody resets an owner. It works only for a teammate who is in no other workspace, and the button shows the same note for every teammate it does not apply to. Check with your teammate by voice or in person first, because someone who reads their email could pretend to be them. The reset removes it at once and signs out their sessions, and your teammate and the other owners get an email.

### Delete your account

**Delete my account** is in **Profile** too, on the payment screen, on the screen that asks for an invite, and on the workspace setup once you have been in a workspace. It takes you out of every workspace, ends your sessions, and erases your name and email. The workspaces keep their conversations, and your old replies show as from "Former team member".

A workspace where you are the only owner does not stop the delete. If other people are in it, the admin who joined first becomes its owner, or, with no admin, the member who joined first. If nobody else is in it, it is deleted with your account, with all its conversations, and on Dinghy Cloud its subscription ends. The dialog lists what happens to each of these workspaces before you confirm.

A self-hosted server keeps its last workspace. If you are the only person in it, your account stays. To delete your workspaces one by one instead, use **Delete workspace** on each workspace's **Workspace** page.

With a mail server, Dinghy emails you a confirmation link. Open it within 15 minutes, then select **Delete my account**. Opening the link deletes nothing. Without a mail server, you type your email to confirm, and the account goes at once.

## Set up your team

Everyone can open **Settings**. A list on its left groups the pages:

| Group | Pages |
|---|---|
| **You** | **Profile**, **Notifications** |
| **Workspace** | **Workspace**, **Billing** (Cloud owners only), **Team**, **Saved replies**, **Labels**, **Automations**, **Import**, **History** |
| **Chat widget** | **Appearance**, **Help center**, **Business hours**, **Install** |
| **Developers** | **API & webhooks** |

Each page has its own address, such as `/settings/team?workspace=<id>`, so a reload, a bookmark or a shared link opens the same page of the same workspace. On a phone, the list is its own screen, and **Back** on a page returns to it. A member sees **Profile**, **Notifications**, **Team**, **Saved replies** and **Appearance**, and cannot change the team or the chat's look. Only owners see **History** and, on Dinghy Cloud, **Billing**. Admins can open all other pages.

To invite someone, open **Settings > Team**, select **Invite someone** at the top of the page, enter their email, pick a role, and select **Send invite**. Dinghy emails them a link to join. Without a mail server, select **Create invite link** instead, and send the link to that one person. Pending invites show in the team list with their email and the days they have left. Select the trash icon, then **Cancel invite**, to cancel one. To send an invite again, invite the same email again: the old link stops working. A link works once and lasts 7 days, and only that email can use it.

Someone new opens the link, enters a name and selects **Join**. That creates their account, joins the workspace and signs them in. Someone who already has an account with that email selects **Join**, and Dinghy emails them a link that joins the workspace and signs them in. With [two-step sign-in](#two-step-sign-in) on, they join after they enter their code. Someone already signed in with that email selects **Join** at once. Without a mail server, nothing checks the email, so send the link only to the person it is for. Someone who already has an account there signs in first, then opens the invite.

| Role | Can do |
|---|---|
| **Member** | Answer, assign, close and block |
| **Admin** | The above, and delete conversations, change settings, and invite or remove members |
| **Owner** | The above, and invite admins, change roles, download exports and read the history |

A workspace always keeps an owner. While you are the only one, your role stays **Owner** and you cannot leave: make someone else an owner first.

To switch workspaces, select the workspace name at the top of the sidebar. On Dinghy Cloud, the same menu has **Create a workspace**.

Bookmark each inbox to open it in its own tab. After you switch workspaces, use your browser’s **Back** button to return to the workspace and conversation you left.

## Change the widget

**Settings > Appearance** changes how the chat looks and behaves on your site, with no code. The preview beside the form shows each change before you save: the open chat, with the chat button under it, in light or dark colors. On a phone, the preview sits above the form, and **Hide the preview** folds it away.

- **Chat text**: the chat's title, its greeting before the first message and its message for when nobody is online. An empty field keeps Dinghy's own text. For **Language**, choose English, French, Spanish, German, Portuguese or **Visitor's language**. The last option uses the first supported language in the visitor's browser settings and defaults to English. Your title, greeting and away message stay as you wrote them. The preview shows the language this browser would get.
- **Colors and layout**: the main color and the accent color, the side of the page, the theme (light, dark, or **Use device setting**, which follows the visitor's device), the chat button (a bubble, a label with the chat's title, a square, a boat, or hidden so your own button opens the chat), the corner rounding, and whether an empty chat shows the interactive gull.
- **Header**: whose faces show beside the chat's title: **Online now** (the members online at the moment, or the members who replied last when nobody is), **Latest repliers**, **Members you choose** (in your order; a member who leaves the team is skipped), or **None**. Then how many, 1 to 5, and whether a green dot marks each member who is online. The **Status line** under the title says **Online** or your away message, or with **Usual reply time**, "Usually replies in 2 min" while someone is online, from the median first reply time over the last 30 days. Before the first reply, it says **Online**. The preview marks two members online, so you see the dots.
- **Files, email and sound**: when to ask visitors for their email, so you can reply after they leave: never, after their first message, or before it. Dinghy never asks a signed-in user, nor anyone when your server sends no email. When **Ask how the conversation went** is on, visitors can choose Good or Bad after your team replies and the conversation closes. Once they choose, the buttons disappear. You'll see the rating below the closing message and in [Analytics](#see-how-support-is-going). Ratings are off by default.

**Save** sends the form. Pages of your site that open after the save show the change within 5 minutes, and a page already open keeps the look it loaded with. The browser asks before you leave the page with a change you did not save. The top of the chat shows the workspace's logo, which you change in **Settings > Workspace**. It also shows the faces that **Header** picks, by first name and picture. Attributes in your site's tag win over these settings: see [Add the chat to your website](add-to-your-site.md#change-how-it-looks).

### Business hours

**Settings > Business hours** says when your team answers. Owners and admins see it. Turn on **Use business hours**, pick the **Time zone**, which starts as your browser's, and give each day up to 3 ranges, such as 9:00 to 12:30 and 14:00 to 18:00. The switch beside a day opens or closes it, and a range that ends at 00:00 runs until midnight. **Add a break**, the plus button on a day's line, splits its longest range around an hour off, such as lunch, and you then set the times. While the hours are on, the page says whether they make you open now, and until when.

Outside these hours, the chat's header shows your away message from **Settings > Appearance** and "We're back Monday at 9:00 AM", on the visitor's own clock and with the date when that is more than 6 days away, in place of **Online** or the usual reply time, even when a member is online. It asks for the visitor's email before the first message, or after it for a visitor who has chatted, whatever the email setting says, so your reply can reach them. It asks only when your server sends email, and never a visitor your site signed in or one whose email Dinghy already has. A new visitor gives the email before they can write. Nothing is added to the conversation. Inside the hours, the header works as before. Pages of your site that open after a save follow the change within 5 minutes.

The hours repeat every week. For a holiday, change that week's ranges and the away message, and put them back after. The [holiday messages](https://dinghy.chat/templates/holiday-messages) have away messages you can paste in.

## The other settings

**Settings > Install** has 5 parts. Owners and admins see it.

![The Install page in Settings](media/settings.webp)

- **Site connection** says which site last loaded the widget and when, and whether a visitor has sent a first message. **Check again** looks once more.
- **Allowed sites** lists the sites that can load the chat, one per row. **Add a site** adds a row, and each row says if its address is not a site such as `https://example.com`.
- **Use a coding agent** has a prompt for Claude Code, Cursor or another coding agent, with **Copy prompt**. The agent installs the chat through [MCP](agents.md#set-up-the-chat-on-a-site) once you approve it in the browser.
- **Install by hand** has the tag for your site, with a **Copy** button.
- **Identify signed-in users (optional)** holds the identity signing secret, for [signed-in users](add-to-your-site.md#show-who-is-chatting). Ordinary chat does not need it. It stays hidden until you select the eye. **Replace the secret** asks first, because the old one stops working at once.

**Settings > API & webhooks** has the workspace's [API keys](api.md#api-keys), for your own scripts and AI assistants, and its [webhooks](webhooks.md#webhooks), which tell another app about new conversations and messages. Both are optional. A key's token and a webhook's secret show once, so copy them then. A key's replies show its name, and **Revoke** stops it at once. Apps that you connected in the browser, such as Claude Code, show there too, with **Disconnect**, and [Use Dinghy with AI agents](agents.md) explains them. The card at the top counts them, and its switch pauses every bot. Owners and admins see this page.

### Saved replies

**Settings > Saved replies** holds the replies your team writes once and inserts with **/**. Every member can add, change and delete them. **New saved reply** asks for a **Shortcut**, of lowercase letters, digits and dashes, such as `refund-policy`, and the **Text**, with the same formatting as a message. A workspace keeps up to 200, and no two saved replies share a shortcut. Bots read them too, through the API and MCP, so they can answer in your team's words.

A saved reply can hold details of the person you're writing to. `Hi {{ firstName | default: "there" }},` becomes "Hi Ada," when you insert it, or "Hi there," for a visitor who gave no name. It takes the contact's `firstName`, `name`, `email`, `userId`, `language`, `country`, `timeZone` and `attributes.<key>`, with the same [filters as a campaign](campaigns.md#variables). You see the filled text in the message box before you send it. A missing value leaves a blank unless you set a default. If Dinghy doesn't recognize a tag, the editor warns you and leaves it as written. Bots get the original text with the variables. To start from examples, copy a few [canned responses](https://dinghy.chat/templates/canned-responses) and change the facts to yours.

### Help articles

Owners and admins write help articles in **Settings > Help center**. Visitors can search and read the published ones in the chat, then go back to send a message. The help button can take up to 5 minutes to appear. If the page is already open, reload it. A visitor sees the articles in their own language first, and in the help center's main language if there are none.

Turn on **Public help center** in the page's **Settings** tab to give the articles a website of their own, on your domain. [Help center](help-center.md) explains categories, languages, domains and how to move one over from Crisp, Intercom or Zendesk.

### Automations

Owners and admins can turn on any of these options in **Settings > Automations**. All three are off by default.

- **Assign new conversations in turn** gives the next conversation to the online teammate who's waited longest for a turn. If nobody's online, it stays unassigned. Dinghy keeps existing assignments, including replies to campaigns sent as a team member.
- **Alert when a visitor waits too long** sends an alert after 5, 10, 15 or 30 minutes, or 1, 2 or 4 hours with no reply. Dinghy sends one alert per wait, based on your teammates' [alert settings](#get-alerts). If you use [business hours](#business-hours), only those hours count. With a 10-minute wait, an unanswered overnight message triggers an alert 10 minutes after you open.
- **Label by page** puts a label on a conversation that starts on a page. Enter a path such as `/pricing`, or a full address, and use `*` for any text, as in `/docs/*`. Dinghy applies every matching label. You can set up to 20 page rules. A conversation that starts by email has no page.

### Support email

Forward your support email to Dinghy to answer it alongside chats. Your server must send email and [receive it](replies-by-email.md). If it can't, you'll see a message under **Support email**.

1. In **Settings > Workspace**, under **Support email**, select **Create an address**. Owners and admins see it.
2. Copy the forwarding address.
3. Set your mail provider to forward mail from your support address, such as `support@example.com`, to the address you copied. If Gmail asks you to confirm forwarding, look for the code in your Dinghy inbox.
4. Send an email to your support address from another account, and check that it shows in the inbox.

The first email from a sender starts a conversation. Later emails from that address continue it or reopen it. Attachments appear first, with the same file rules as in chat. Dinghy puts the subject above the text unless the email is a reply. Your replies come from your [sender address](#sender-address) if you set one up, and otherwise from your Dinghy server's address.

Senders can put any address in an email, so Dinghy creates a separate contact for each sender. The side panel shows other contacts with the same email address. You can change the contact's name but not the email address, because your replies go there. Blocking a sender stops their emails. Dinghy skips automatic replies, including out-of-office messages. Each hour, the support address accepts up to 20 emails per sender and 300 in total. Dinghy doesn't filter spam, so use a mailbox that does.

**Turn off** permanently disables the forwarding address. If you turn support email back on, update your forwarding rule with the new address. People can still reply to emails you've sent.

### Sender address

Emails to visitors come from Dinghy's address until you set up your own. With one, replies, transcripts and campaigns come from an address such as `support@chat.example.com`. Answers still arrive in your Dinghy inbox. It's on every plan of Dinghy Cloud. If you host Dinghy yourself, see [Sender addresses](self-hosting.md#sender-addresses).

1. In **Settings > Workspace**, under **Sender address**, enter the email address and the name visitors see. Owners and admins see this section.
2. Select **Get DNS records**.
3. Add the 3 records where you manage your domain's DNS. Copy each name and value as shown. If your DNS provider adds the domain by itself, leave the domain out of the name.
4. Close the page if you like. Dinghy checks every 5 minutes for 7 days, and emails you when the address is ready. After 7 days, select **Check now**.
5. Select **Send me a test** to see an email from the address.

**Subdomain or main domain.** Both work. We suggest a subdomain, such as `chat.example.com`, because mail providers rate each domain that sends email. If visitors report your chat emails as spam, a subdomain keeps most of that away from the email you send from `example.com`. The records don't change how your domain receives email.

The address only sends. An answer to an email goes to Dinghy, but a new email to `support@chat.example.com` arrives only if you have a mailbox there.

If a DNS record goes missing, Dinghy notices within about a day. It emails the owners, and your emails come from Dinghy's address until the record is back.

If too many emails bounce or are reported as spam, your emails come from Dinghy's address, and Dinghy sends only answers to people who wrote to you. The owners get an email. This happens when 10 addresses bounce in 7 days, if they are at least 5% of your emails, or with 2 spam reports, if they are at least 0.1%. Contact support to lift it.

You can have 1 sender address. To change the address or the name, select **Remove address** and set it up again. The new setup has new DNS records.

### History

**Settings > History** lists who changed what in the workspace, newest first. Only owners see it. It covers members who joined, left or got another role, invites, two-step sign-in that a teammate reset, the workspace's name, the allowed sites, the signing secret, the support email address, the sender address, API keys, webhooks and exports. Each line has the date and the person or the API key.

History starts with the version that added it, so earlier changes aren't listed. Workspace exports leave it out.

### Labels

**Settings > Labels** lists the workspace's labels, for owners and admins. **New label** asks for a **Name**, up to 40 characters, and a **Color**, one of eight. **Edit** renames or recolors one, and **Delete** takes it off every conversation that has it. No two labels share a name, whatever the case, so "Billing" and "billing" are one label. Anyone on the team adds new labels from a conversation too, with **L**.

### Import from another chat tool

**Settings > Import** brings your contacts and past conversations from another chat tool, for owners and admins. Choose your tool and follow its instructions. Select **Check connection**, or drop in your files and select **Check files**. Review the sample and choose what to bring. Select **Start import**. You can select **Back to import sources** at any step. A running import continues in the background and live chat stays available. Open **Past imports** to check progress. **Cancel import** stops the import and keeps the data already imported. The summary lists what came in and what was left out, and why.

- **Crisp** brings contacts, conversations with their notes and files, and segments as labels. Its API has no saved replies, so export your shortcuts from Crisp and bring them with **CSV file**.
- **Intercom** brings contacts with their user IDs, conversations with their notes and files, and tags as labels. It asks for the workspace ID from Intercom's address and an access token from a Developer Hub app. Its API has no macros or office hours.
- **Help Scout** brings customers, conversations with their notes and files, tags as labels, and saved replies from every inbox. It asks for the App ID and App Secret of an app under **Your Profile > My Apps**. Help Scout keeps no user IDs from your app.
- **Front** brings contacts, conversations with their files, comments as notes, tags as labels, and message templates as saved replies. It asks for an API token with read access. Its API has no business hours.
- **Drift** brings conversations with their private notes and files, each person with their user ID, and tags as labels. Its API lists only people who chatted. Drift shuts down on January 31, 2027.
- **Zendesk** brings users, tickets with their comments, notes, files and Messaging transcripts, tags as labels, and macros as saved replies. It needs an API token and an admin's email. Messaging chats that never became a ticket, Classic Chat history and business hours stay in Zendesk.
- **Freshdesk** brings contacts, tickets with their replies, notes and files, tags as labels, and canned responses as saved replies. Use an admin's API key, so the import sees every ticket. Freshdesk does not mark replies from bots, so they come in as teammate replies.
- **Freshchat** brings contacts, with your app's user IDs, and matches your teammates. Its API has no list of all conversations, so chat history stays in Freshchat.
- **Gorgias** brings customers, tickets with their messages, internal notes and files, tags as labels, and macros as saved replies. Its API has no business hours.
- **LiveChat** brings archived chats with their internal messages and files, the customers in them, tags as labels and canned responses as saved replies, with a personal access token from the Text Developer Console. A canned response's first tag becomes its shortcut. Customers who never chatted stay in LiveChat.
- **Chatwoot** brings contacts with their identifiers, conversations with their private notes and files, labels and canned responses, from Chatwoot Cloud or your own instance. Use an administrator's access token, so it sees every inbox.
- **Papercups** brings customers with their external IDs, conversations with their notes, bot messages and files, and tags as labels, from your instance with an API key. Archived conversations stay out.
- **Tidio** brings contacts with their distinct IDs, and each contact's messages as one conversation, on the Plus and Premium plans. Its API has no notes, files, tags or saved replies.
- **tawk.to** brings visitors, chats with their whispers as notes and files, and tags as labels, from the ZIP files of its Inbox export. Shortcuts and tickets stay in tawk.to, and replies keep their tawk.to names, because the export has no teammate emails.
- **Olark** brings the contacts with an email from its transcript report. The report holds no message text, so conversations stay in Olark.
- **CSV file** works for any tool: a contacts file with `email`, `name` and `user_id` columns, where every other column becomes an attribute, and a saved replies file with `shortcut` and `text` columns.

A teammate from the old tool shows as the member with the same email. Invite the others first, so their replies keep their names. Dinghy deletes the key when the import ends, so **Import again** asks for it again, and brings only what is new.

Imported history is for your team, and visitors never see it. Earlier conversations show under **Earlier conversations from** the tool's name, in the conversation's side panel and on the contact page, for a contact with the same email or the same confirmed user ID. An email does not match when both have user IDs and they differ. They open read-only. **Contacts** lists the imported people who have not chatted yet, and deleting a contact deletes the imported contacts that match it. Search shows imported conversations under their own heading.

If your tool's user IDs are the ones your app signs in for [signed-in users](add-to-your-site.md#show-who-is-chatting), answer yes during review. Then imported contacts also match your contacts by user ID. **Import again** takes the user IDs the tool has now. Answer no on a later import, and the contacts it brings lose their user IDs.

**Settings > Workspace** is for owners and admins. It has these sections:

- **Workspace name**: owners and admins change it here, and the sidebar shows the new name at once.
- **Logo**: it shows in the workspace menu and at the top of the chat. Use a square PNG, JPEG or WebP of up to 2 MB. It saves as soon as you pick it.
- **Plan and usage**, on Dinghy Cloud. When the cloud takes payments, an owner finds it in **Settings > Billing** instead. See [Plan and usage](#plan-and-usage).
- **Support email**: an address that turns email into conversations. See [Support email](#support-email).
- **Sender address**: your own address for emails to visitors. See [Sender address](#sender-address).
- **Usage reports**, for owners of the first self-hosted workspace. Preview the [daily report](self-hosting.md#usage-reports) or turn sharing on or off.
- **Version**, for owners on a self-hosted server: the version it runs, and **Check for updates**. See [Upgrading](self-hosting.md#upgrading).
- **Blocked visitors**, once someone is blocked, with **Unblock** for each one.
- **Export workspace**, for owners: **Download an export** saves the workspace's conversations, images, files, team and settings as one file, which imports into another Dinghy server. See [Moving a workspace](self-hosting.md#moving-a-workspace).
- **Delete workspace**, for owners. See [Deleting a workspace](self-hosting.md#deleting-a-workspace).

## Plan and usage

This applies to Dinghy Cloud only. A self-hosted server has no plan limits.

Each Dinghy Cloud workspace has one monthly price. Every plan includes all features and unlimited conversations.

| Plan | Price per month (USD) | Team members | File storage |
| --- | ---: | ---: | ---: |
| Cloud | $9 | 5 | 5 GB |
| Cloud Plus | $19 | 15 | 25 GB |
| Cloud Business | $39 | 50 | 100 GB |

If you need more than 50 teammates or 100 GB of storage on Cloud, [contact us](mailto:hello@dinghy.chat).

Owners can check usage in **Settings > Billing**. Admins can check it in **Settings > Workspace**. The **Team** page counts pending invites. If you need more space or team members, an owner can select **Change plan** in Billing. Dinghy never upgrades a workspace automatically or charges for extra usage.

- **Team members**: pending invites count toward the limit, because each one can still become a member. An invite stops counting once it is used, canceled or expired, after 7 days. To free a place, remove someone in **Settings > Team**, or cancel a pending invite.
- **File storage**: the images and files sent in chats and the images of your [help center](help-center.md) count, by their stored size. Dinghy Cloud deletes each one sent in a chat automatically 12 months after it was sent, and the conversation shows "Image removed after 12 months" or "File removed after 12 months" in its place. The text stays. To free space now, an owner or admin deletes conversations that hold images or files. When an image or a file does not fit in the space left, Dinghy refuses it, for your team and for visitors, and text still sends.

## Billing

This applies to Dinghy Cloud only. A self-hosted server has no billing.

### Free trial

A new account gets one free trial of 14 days, on any plan. No credit card is required. If you already pay for a workspace, a new one starts with a payment. The trial starts when you select **Start free trial** and finish the Stripe page. **Settings > Billing** shows the day it ends.

To keep the chat after the trial, select **Add a payment method** in **Billing** before that day. 3 days before the trial ends, the owners get an email if there is no payment method yet, and a banner above the inbox reminds them until they add one. Your first payment is then on the day the trial ends. If you add none, the subscription ends, Stripe charges nothing, and the workspace becomes read-only, as below.

Until the first payment succeeds, the workspace has these limits:

- **Files.** 1 GB, on every plan.
- **Emails to visitors.** 100 a day, for replies and transcripts. A transcript leaves out outbound messages. When they are used up, a banner in the inbox says when the next replies go out. Nothing is lost, and visitors see every reply in the chat at once.
- **Emails you write first.** None. Campaigns and outbound messages show in the chat on your site. **Also send by email** and **Email if unread after** unlock after the first payment.
- **Invites.** 10 emails a day.

### Plans and payment

Choose a plan when you name your workspace. Dinghy opens Stripe Checkout. The workspace opens once Stripe confirms the trial or the payment. Only an owner can do this. A member who opens a workspace that has not started sees that it waits for an owner. The subscription renews each month.

An owner has a **Billing** page in **Settings**. It shows the plan, its price and its state, such as the date it renews, then the usage, the card that pays, and the recent invoices. **View** opens an invoice on Stripe, with its PDF. Select **Compare Cloud plans** to see all three prices and limits. Select **Change plan** to choose a new plan in Stripe. Upgrades take effect after payment. Stripe shows the charge for the rest of the billing period before you confirm. Downgrades take effect at the next renewal. Select **Manage billing** to change the card or cancel. If you switch to a smaller plan, existing members and files stay. You can invite people or upload files only when they fit the new limits. When you leave Stripe, you come back to the Billing page. A canceled subscription keeps the workspace working until the end of the trial or the month you paid for, and the owners get an email 3 days before that end.

If a payment fails, the workspace keeps working for 7 days, and the owners get emails about it. A banner asks the owner to update the card. If no payment succeeds in those 7 days, Dinghy ends the subscription.

When the subscription ends, the workspace becomes read-only for 90 days. The chat widget is off, and nobody can reply to visitors. The public help center stays online. Your team can still sign in, read the conversations and download an export. The owners get an email 30 days and 7 days before the deletion. To keep the workspace, an owner selects **Restart subscription** in the banner above the inbox, and pays again through Stripe. After a free trial with no payment, the button is **Subscribe**. After the 90 days, Dinghy deletes the workspace and its data.

Deleting a workspace yourself ends its subscription that day, with no refund.

## If no sign-in link arrives

Check your spam folder, and ask for another link. Each one works once, for 15 minutes, and an email gets at most 20 links an hour.

If your Dinghy install has no mail server, the sign-in page says so. Then the person who runs the server makes a link for you:

```sh
docker compose exec app chat sign-in-link you@example.com
```
