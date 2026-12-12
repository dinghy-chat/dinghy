---
title: How to switch from Gorgias to Dinghy | Dinghy
nav: Gorgias
description: Import Gorgias tickets and macros, then replace the chat widget on your store.
date: 2026-12-03
updated: 2026-12-12
order: 11
card: REST API key. Tickets and notes move as history. Order actions stay in your store tools.
---

# Switch from Gorgias to Dinghy

A shopper asks, “Can you change my delivery address?” The bot replies, “We’ll check with the warehouse.” A teammate adds a private note, “Label already printed.”

After import, open that ticket in Dinghy. You should see the question, a bot message and an internal note. The history is read only. If you switch only chat, keep making order changes and refunds in Gorgias or your store admin.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import customers and any app user IDs stored as external IDs. |
| Old conversations | Import tickets with messages, internal notes, files and bot messages. |
| Saved replies or canned responses | Import macros as saved replies. |
| Labels | Import Gorgias tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

List the stores that use Gorgias Chat. Decide where to keep answering tickets that did not start in website chat.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Gorgias widget code.** In Gorgias, open **Settings > Channels > Chat** and select your chat integration. Open **Installation** to check how you installed it. [Gorgias installation guide](https://docs.gorgias.com/en-US/configure-chat-for-your-gorgias-helpdesk-81789)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** If you used manual installation, remove the widget code. If you used Quick install for Shopify, turn off the Gorgias chat widget in your theme. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Enter your business hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Gorgias AI Agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Gorgias, click the settings icon at the bottom left and open **Account > REST API**.
2. Under **API Access & Credentials**, click **Create API Key** if you have no key.
3. In **Settings > Import**, choose **Gorgias**. Enter the base API URL, username and API key.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. Rule replies and messages from bot users appear as bot messages. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Gorgias** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Gorgias** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Gorgias history into Dinghy?

Yes. Choose **Gorgias** in **Settings > Import** and enter your base API URL, username and API key.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep Gorgias for email?

Yes. Switch the website widget and keep answering email tickets in Gorgias.
