---
title: How to switch from Tidio to Dinghy | Dinghy
nav: Tidio
description: Replace Tidio with Dinghy on your site. Save transcripts, copy your replies and test the new widget before you switch.
date: 2026-12-03
updated: 2026-12-03
order: 4
card: Replace the Tidio widget and save transcripts
---

# Switch from Tidio to Dinghy

You can switch whether you installed Tidio with a script, an app or a plugin.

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

Check whether you added Tidio through your site code, a Shopify app or a WordPress plugin.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Tidio widget code.** Find the Tidio installation code under **Settings > Live Chat > Installation > Manual install**. [Tidio installation guide](https://help.tidio.com/articles/install-website/)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Tidio JavaScript code. If an app or plugin added it, turn off its widget on your site. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your operating hours in **Settings > Business hours**. Check the time zone.
- Create labels for the topics you use to sort chats in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Lyro, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Tidio conversations today.

Open a chat in the Tidio Inbox. Open **More options** and choose **Transcript preview**, then **Export to .CSV**. You can also choose **Send transcript** to email a copy. The Inbox exports one transcript at a time. [Tidio transcript guide](https://help.tidio.com/articles/chat-transcripts/)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Tidio history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I switch on Shopify?

Yes. Turn off the Tidio widget and follow the [Shopify install guide](/guides/shopify).
