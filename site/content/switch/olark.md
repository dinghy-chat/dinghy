---
title: How to switch from Olark to Dinghy | Dinghy
nav: Olark
description: Replace the Olark chatbox with Dinghy. Save the transcripts you need and test the new inbox before you switch.
date: 2026-12-03
updated: 2026-12-03
order: 12
card: Replace the Olark chatbox
---

# Switch from Olark to Dinghy

Find the Olark installation code on your site. Keep your old account open while you finish chats and save transcripts.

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

Check which pages show your Olark chatbox. If you have more than one site, check which site ID each one uses.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Olark widget code.** In Olark, go to **Chat Widget > Installation** to find the installation code and site ID. [Olark installation guide](https://www.olark.com/help/html)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Olark script from your site. For a manual install, look for `olark.identify` with your site ID. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy shortcuts into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Set the hours your team answers in **Settings > Business hours**. Check the time zone.
- Turn chat tags into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used an Olark AI Assistant, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Olark conversations today.

On a paid Olark plan, you can read past chats on the **Transcripts** page. An admin can export a CSV of chat details from **Reporting > Export Transcripts**. The report has fields such as timestamps and message counts. Use the Transcripts page to save the text of past chats you need. [Olark transcript guide](https://www.olark.com/help/view-transcripts) · [CSV report fields](https://www.olark.com/help/email-report)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Olark history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep the same place for my chat button?

Set the chat button's position in **Settings > Appearance**. Check it on a phone and a desktop.
