---
title: How to switch from Drift to Dinghy | Dinghy
nav: Drift
description: Replace Drift on your site before it stops working. Request a copy of your chats and test Dinghy before your Drift access ends.
date: 2026-12-03
updated: 2026-12-03
order: 13
card: Replace Drift before it stops working
---

# Switch from Drift to Dinghy

If Drift is still on your site, replace it before your access ends. If you've already moved off it, check what you can still export.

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

Salesloft plans to retire Drift on January 31, 2027. Your access can end earlier if your contract ends first. Check your deadline before you plan the switch. [Salesloft sunset FAQ](https://help.salesloft.com/s/article/Drift-Sunset-FAQ)

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Drift widget code if you still have access.** If you still have access, look for the JavaScript snippet under **Settings > App Settings > Chatbot > Install**. [Drift installation guide](https://help.salesloft.com/s/article/How-To-Install-Drift-Using-Javascript?language=en_US)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Drift snippet. If you've already lost access, search your site for the script that calls `drift.load`, or check your tag manager. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy saved replies into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Drift business hours in **Settings > Business hours**. Check the time zone.
- Create labels for the topics you use to sort chats in **Settings > Labels**.
- Invite your teammates as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Drift chatbot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Drift conversations today.

Ask your Salesloft account manager or Support for a data export. If your contract runs past January 31, 2027, Salesloft says you can request an offline copy through April 30, 2027. Salesloft deletes the remaining data on May 1. [Salesloft sunset FAQ](https://help.salesloft.com/s/article/Drift-Sunset-FAQ)

While you still have access, use **Reports > Chat data** to export a CSV with details such as timestamps and chat duration. Use the API for message text. It returns HTML or JSON transcripts by conversation ID. [Drift CSV export guide](https://help.salesloft.com/s/article/Drift---Export-Drift-Data?language=en_US) [Drift transcript API](https://devdocs.drift.com/docs/retrieving-a-conversations-transcript)

If your Drift access lasts a few weeks after the switch, use it to finish open chats. Request your export before your deadline.

## Questions

### Can I import my Drift history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Will Dinghy run my Drift sales playbooks?

No. Plan how your team will handle any lead routing or sales workflows before you remove Drift.
