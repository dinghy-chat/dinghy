---
title: How to switch from tawk.to to Dinghy | Dinghy
nav: tawk.to
description: Import old chats from your tawk.to Inbox export, then replace the widget with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 3
card: Inbox ZIP or JSON, 50 chats per export. Tickets and ratings stay in tawk.to.
---

# Switch from tawk.to to Dinghy

Export up to 50 chats at a time from **Inbox > Chats**. Before you remove the widget, check what the export leaves out.

- Finish open tickets in tawk.to.
- Save any ratings and activity events you need separately.
- Invite agents to Dinghy yourself. The export keeps their names but leaves out their email addresses.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import visitors in the exported chats. |
| Old conversations | Import chats, messages, whispers as notes, and files from the Inbox export. Tickets, ratings and activity events stay in tawk.to. |
| Saved replies or canned responses | Add the replies you need by hand in **Settings > Saved replies**. |
| Labels | Import tags from the export as labels. |
| Operators | Invite your agents by hand. The export has no teammate emails, so old replies keep their tawk.to author names. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

If you have more than one tawk.to property, check which one runs on the site you're moving.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the tawk.to widget code.** Select your property in tawk.to. Find **Widget Code** under **Administration > Channels > Chat Widget**. [tawk.to installation guide](https://help.tawk.to/article/where-can-i-find-the-property-and-widget-id)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the tawk.to embed code. If a WordPress plugin or Google Tag Manager installed it, turn off that widget there. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. Export new or updated chats from tawk.to. Then upload the export with **Import again**.

## Recreate your setup

- Copy shortcuts into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Widget Scheduler hours in **Settings > Business hours**. Check the time zone.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used AI Assist, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In tawk.to, go to **Inbox > Chats**. Select the chats you want to bring.
2. Click **Export**. Export up to 50 at a time.
3. Enter your email and click **Send**. Download the ZIP from the email. [tawk.to export guide](https://help.tawk.to/article/exporting-messages)
4. In **Settings > Import**, choose **tawk.to**. Upload the ZIP files or the JSON files inside them.

Click **Check** to see what Dinghy finds. Choose contacts, conversations and labels. The export has no app user IDs, so Dinghy matches contacts by email.

Keep tickets in tawk.to. Copy any shortcuts you need and set up business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from tawk.to** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From tawk.to** tag.

Import about a week before you switch. On switch day, export any new or updated chats and upload the new files with **Import again**. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my tawk.to history into Dinghy?

Yes. Export your chats from the tawk.to Inbox. Upload the ZIP or JSON files under **tawk.to** in **Settings > Import**.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I need to delete my tawk.to property?

Keep it active while you finish chats and run both imports.
