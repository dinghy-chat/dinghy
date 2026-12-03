---
title: How to switch from Help Scout to Dinghy | Dinghy
nav: Help Scout
description: Replace Help Scout Beacon chat with Dinghy. Keep Beacon for other features if you need it and save old conversations through the API.
date: 2026-12-03
updated: 2026-12-03
order: 8
card: Replace Beacon chat
---

# Switch from Help Scout to Dinghy

You can replace chat on your site and keep Beacon for Docs or your contact form.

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

Decide whether you still need Beacon for Docs or your contact form.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Help Scout widget code.** Find the Beacon installation code under **Tools > Beacons > your Beacon > Edit Beacon > Installation**. [Help Scout installation guide](https://docs.helpscout.com/article/1356-add-beacon-to-your-website-or-app)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Beacon snippet if you only used it for chat. If you still need Beacon, [turn off Chat in Beacon's contact settings](https://docs.helpscout.com/article/1233-manage-beacon-contact-settings) and add Dinghy to the same pages. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy saved replies into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your office hours in **Settings > Business hours**. Check the time zone.
- Turn conversation tags into labels in **Settings > Labels**.
- Invite your users as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Scout, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Help Scout conversations today.

Help Scout includes the [Inbox API on paid plans](https://docs.helpscout.com/article/1140-mailbox-api). Use it to retrieve conversations and their [threads](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list/). The in-app reporting export is available as CSV or XLSX. It covers resolved conversations and leaves out the messages. [Help Scout data export options](https://docs.helpscout.com/article/466-data-export-options) · [Report export guide](https://docs.helpscout.com/article/849-export-reporting-data)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Help Scout history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I have to remove Beacon?

You can keep it for Docs or your contact form. Turn off chat in Beacon before you put Dinghy on those pages.
