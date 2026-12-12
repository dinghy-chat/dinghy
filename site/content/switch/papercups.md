---
title: How to switch from Papercups to Dinghy | Dinghy
nav: Papercups
description: Import conversations that Papercups still makes available, then replace the widget with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 14
card: API key and instance address. Archived conversations stay in Papercups.
---

# Switch from Papercups to Dinghy

The Papercups API leaves out **archived conversations**. Save them separately while you have access. If you already removed the widget, [install Dinghy](#install-dinghy) and test the new chat.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import customers and any app user IDs stored as external IDs. |
| Old conversations | Import conversations with notes, files and bot messages. Archived conversations stay in Papercups. |
| Saved replies or canned responses | Add the replies you need by hand in **Settings > Saved replies**. |
| Labels | Import Papercups tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

The Papercups maintainers describe the project as being in maintenance mode. The project README gives no shutdown date for the hosted service. If you run it yourself, check that you can still reach your dashboard and database. If you used the hosted service and lost access, look for transcripts you already saved. [Papercups project README](https://github.com/papercups-io/papercups)

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. If your Papercups instance still runs, [import your history](#import-your-history) about a week before you switch.
2. **If you still have the Papercups widget, find its code.** Look for `window.Papercups.config` and the `widget.js` script in your site code. If you used React, look for the Papercups `ChatWidget` component. [Papercups installation guide](https://github.com/papercups-io/chat-widget)

### Install Dinghy

1. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
2. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
3. **Add the tag.** If you already removed Papercups, paste the Dinghy tag on the pages where you want chat. If you still use Papercups with React, remove the Papercups `ChatWidget` component. Follow the [React guide](/guides/react) to add Dinghy to your app. If you still use the Papercups HTML snippet, replace its script and configuration with the Dinghy tag. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
4. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
5. If your instance still runs on switch day, use **Import again** to bring what is new.

## Recreate your setup

- Copy canned responses into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your working hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you had a custom bot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Papercups, open **Integrations** from the menu on the left.
2. Click **Generate new API key** at the bottom of the page.
3. In **Settings > Import**, choose **Papercups**. Enter the API key and your instance address, starting with `https://`.

Click **Check** to see what Dinghy finds. Choose contacts, conversations and labels. The Papercups API leaves out archived conversations. If you self-host, take a PostgreSQL backup before you shut down Papercups. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Copy the saved replies you need and set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Papercups** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Papercups** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Papercups history into Dinghy?

Yes, if you can still reach your Papercups instance. Enter its address and API key in **Settings > Import**. Archived conversations stay in Papercups.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I need to shut down my Papercups server first?

Keep your instance running while you finish open chats and check both imports.
