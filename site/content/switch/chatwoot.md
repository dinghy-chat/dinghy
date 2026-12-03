---
title: How to switch from Chatwoot to Dinghy | Dinghy
nav: Chatwoot
description: Replace the widget for a Chatwoot website inbox. Keep your old messages and test Dinghy before you switch.
date: 2026-12-03
updated: 2026-12-03
order: 5
card: Replace a Chatwoot website inbox
---

# Switch from Chatwoot to Dinghy

Switch website chat one inbox at a time. Your team can keep using Chatwoot for its other channels.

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

If you use Chatwoot for other channels, decide which inboxes your team will keep answering there.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Chatwoot widget code.** In Chatwoot, go to **Settings > Inboxes**. Open the settings for your website inbox and find its snippet on the **Configuration** tab. [Chatwoot installation guide](https://www.chatwoot.com/hc/user-guide/articles/1677229173-lesson-1-your-first-chatwoot-conversation)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the JavaScript snippet for that inbox from your website. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy canned responses into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your website inbox's business hours in **Settings > Business hours**. Check the time zone.
- Turn conversation labels into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Captain, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Chatwoot conversations today.

Use Chatwoot's application API to list conversations and fetch each conversation's messages as JSON. Use a user API token that can access those conversations. On Chatwoot Cloud's Hacker plan, data retention is 30 days. [Chatwoot plan details](https://www.chatwoot.com/pricing/) [Chatwoot message API](https://developers.chatwoot.com/api-reference/messages/get-messages)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Chatwoot history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep my other Chatwoot inboxes?

Yes. Replace only the widget for your website inbox.
