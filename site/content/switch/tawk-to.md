---
title: How to switch from tawk.to to Dinghy | Dinghy
nav: tawk.to
description: Replace the tawk.to widget with Dinghy. Save a ZIP of old chats and test the new widget on your site.
date: 2026-12-03
updated: 2026-12-03
order: 3
card: Replace the tawk.to widget
---

# Switch from tawk.to to Dinghy

You can switch one site at a time. Find the tawk.to widget for that site before you make the change.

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

If you have more than one tawk.to property, check which one runs on the site you're moving.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the tawk.to widget code.** Select your property in tawk.to. Find **Widget Code** under **Administration > Channels > Chat Widget**. [tawk.to installation guide](https://help.tawk.to/article/where-can-i-find-the-property-and-widget-id)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the tawk.to embed code. If a WordPress plugin or Google Tag Manager installed it, turn off that widget there. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy shortcuts into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Widget Scheduler hours in **Settings > Business hours**. Check the time zone.
- Turn chat tags into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used AI Assist, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import tawk.to conversations today.

An admin can select up to 50 entries at a time in the Inbox of an active property and choose **Export**. tawk.to emails a download link to a ZIP of JSON files with the chat messages. For larger batches, use its REST API. [tawk.to export guide](https://help.tawk.to/article/exporting-messages) · [tawk.to REST API](https://help.tawk.to/article/rest-api)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my tawk.to history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I need to delete my tawk.to property?

Keep it active while you finish chats and download your export.
