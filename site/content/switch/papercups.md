---
title: How to switch from Papercups to Dinghy | Dinghy
nav: Papercups
description: Replace a Papercups widget with Dinghy. Save the chats you can still access and keep a backup if you run Papercups yourself.
date: 2026-12-03
updated: 2026-12-03
order: 14
card: Replace a Papercups widget
---

# Switch from Papercups to Dinghy

If your Papercups widget still loads, swap it for Dinghy. If you already removed it, use this guide to put chat back on your site.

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

The Papercups maintainers describe the project as being in maintenance mode. The project README gives no shutdown date for the hosted service. If you run it yourself, check that you can still reach your dashboard and database. If you used the hosted service and lost access, look for transcripts you already saved. [Papercups project README](https://github.com/papercups-io/papercups)

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **If you still have the Papercups widget, find its code.** Look for `window.Papercups.config` and the `widget.js` script in your site code. If you used React, look for the Papercups `ChatWidget` component. [Papercups installation guide](https://github.com/papercups-io/chat-widget)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** If you use React, remove the Papercups `ChatWidget` component. Follow the [React guide](/guides/react) to add Dinghy to your app. If you use the Papercups HTML snippet, remove its script and configuration. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy canned responses into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your working hours in **Settings > Business hours**. Check the time zone.
- Create labels for the topics you use to sort chats in **Settings > Labels**.
- Invite your teammates as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you had a custom bot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Papercups conversations today.

If your instance still runs, use the Papercups API to list conversations and messages as JSON. If you self-host, also take a PostgreSQL backup before you shut it down. If you lost access to a hosted account, start with any transcripts or exports you already have. [Papercups API reference](https://docs.papercups.io/api-endpoints)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Papercups history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I need to shut down my Papercups server first?

No. Keep access while you finish open chats and check your archive.
