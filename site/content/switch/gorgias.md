---
title: How to switch from Gorgias to Dinghy | Dinghy
nav: Gorgias
description: Replace Gorgias Chat with Dinghy. Export ticket messages, copy the replies you use and test chat on your store.
date: 2026-12-03
updated: 2026-12-03
order: 11
card: Replace Gorgias Chat on your store
---

# Switch from Gorgias to Dinghy

Switch the chat widget on your store. Your team can finish old chat tickets in Gorgias.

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

List the stores that use Gorgias Chat. Decide where to keep answering tickets that did not start in website chat.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Gorgias widget code.** In Gorgias, open **Settings > Channels > Chat** and select your chat integration. Open **Installation** to check how you installed it. [Gorgias installation guide](https://docs.gorgias.com/en-US/configure-chat-for-your-gorgias-helpdesk-81789)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** If you used manual installation, remove the widget code. If you used Quick install for Shopify, turn off the Gorgias chat widget in your theme. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your business hours in **Settings > Business hours**. Check the time zone.
- Turn ticket tags you use for chats into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Gorgias AI Agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Gorgias conversations today.

Use an **Analytics** drill-down and choose **Export with message content** for a CSV with public messages. It covers up to 30 days and 100,000 tickets. A ticket view exports metadata and links only. Exports are available on all Helpdesk plans to owners, admins and leads. [Gorgias ticket export guide](https://docs.gorgias.com/en-US/export-tickets-from-gorgias-404844)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Gorgias history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep Gorgias for email?

Yes. Switch the website widget and keep answering email tickets in Gorgias.
