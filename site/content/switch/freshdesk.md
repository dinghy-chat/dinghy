---
title: How to switch from Freshdesk to Dinghy | Dinghy
nav: Freshdesk
description: Replace the Freshchat widget you use with Freshdesk. Save transcripts, copy canned responses and test Dinghy on your site.
date: 2026-12-03
updated: 2026-12-03
order: 9
card: Replace the Freshchat widget
---

# Switch from Freshdesk to Dinghy

If you use Freshchat with Freshdesk, you can switch the website widget and keep answering existing tickets in Freshdesk.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Dinghy has no contact-list importer. It adds contacts as people chat or your site identifies them. |
| Old conversations | Dinghy can't import them. Save a copy for reference. |
| Saved replies or canned responses | Copy the text of the replies you want to keep. |
| Operators | Invite each person to your Dinghy workspace. |
| Business hours | Set your hours and time zone again. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your own bot through the API or MCP if you need one. |

## Before you start

Confirm that the chat on your site is Freshchat. This guide switches your website chat. You can keep Freshdesk for tickets.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Freshchat widget code.** In Freshchat, go to **Admin settings > Channels > Web chat**. Find the **Embed code** for your widget. [Freshchat installation guide](https://crmsupport.freshworks.com/support/solutions/articles/50000004353-embed-the-freshchat-widget-on-your-website)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Freshchat widget code. If an integration loads the widget, turn it off there. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy canned responses into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Freshchat business hours in **Settings > Business hours**. Check the time zone.
- Create labels for the topics you use to sort chats in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Freddy AI Agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Freshchat conversations today.

The Freshchat **Download Transcript** marketplace app saves a conversation as a text file from the Inbox reply editor. The Freshchat API can also retrieve a conversation's messages as JSON. [Freshchat transcript guide](https://crmsupport.freshworks.com/support/solutions/articles/50000004370-how-to-download-transcripts-of-your-conversations-on-freshchat) · [Freshchat API](https://developers.freshchat.com/api/)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Freshchat history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Will switching chat remove my Freshdesk tickets?

Changing the widget on your site leaves your Freshdesk tickets in Freshdesk.
