---
title: How to switch from Freshdesk to Dinghy | Dinghy
nav: Freshdesk
description: Switch from Freshchat or Freshdesk Omni live chat to Dinghy. Keep your Freshdesk help articles and ticket forms if you use them.
date: 2026-12-03
updated: 2026-12-03
order: 9
card: Switch Freshchat or Freshdesk Omni chat
---

# Switch from Freshdesk to Dinghy

If you use Freshchat or Freshdesk Omni, you can switch your website chat and keep answering existing tickets in Freshdesk.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | New chats go to your Dinghy inbox. You can keep the Freshdesk widget for help articles and ticket forms. |
| Contacts | Dinghy has no contact-list importer. It adds contacts as people chat or your site identifies them. |
| Old conversations | Dinghy can't import them. Save a copy for reference. |
| Saved replies or canned responses | Copy the text of the replies you want to keep. |
| Operators | Invite each person to your Dinghy workspace. |
| Business hours | Set your hours and time zone again. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your own bot through the API or MCP if you need one. |

## Before you start

Check whether your site uses Freshchat or the Freshdesk Omni web widget. The Omni widget can show help articles and ticket forms alongside live chat.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find your widget code.** In Freshchat, go to **Admin settings > Channels > Web chat**. Find the **Embed code** for your widget. [Freshchat installation guide](https://crmsupport.freshworks.com/support/solutions/articles/50000004353-embed-the-freshchat-widget-on-your-website) In Freshdesk Omni, go to **Admin > Channels > Web Chat > Widgets**. Click **Configure** next to your widget and open **Deploy code**. [Freshdesk widget guide](https://support.freshdesk.com/support/solutions/articles/50000011578-create-widgets)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Switch your website chat.** If you want to keep the Freshdesk Omni widget for articles or forms, open its **Content** tab. Turn off **Live Chat** and click **Save**. Leave **Knowledge Base** and **Web Forms** enabled if you use them. Keep the widget code on your site. If you want to remove the old widget entirely, remove its code or turn off the integration that loads it. Follow the [install guide for your platform](/guides/) to add the Dinghy tag. Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget. If you kept the Freshdesk widget, check that its articles or forms still work.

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
