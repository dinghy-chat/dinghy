---
title: How to switch from LiveChat to Dinghy | Dinghy
nav: LiveChat
description: Replace your LiveChat widget with Dinghy. Save the transcripts you need and check that your team can answer in the new inbox.
date: 2026-12-03
updated: 2026-12-03
order: 6
card: Replace the LiveChat widget
---

# Switch from LiveChat to Dinghy

Start with the widget on your site. Have your team finish old chats in LiveChat while new chats go to Dinghy.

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

Check whether your site uses the LiveChat widget or the newer Text widget. Both have their own installation settings.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the LiveChat widget code.** In LiveChat, find the snippet under **Settings > Channels > Website**. If you use the Text widget, go to **Settings > Website widgets** in Text. [LiveChat installation guide](https://www.livechat.com/help/setting-up-livechat-on-your-website/)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the JavaScript snippet. If an integration adds the widget, turn the widget off there. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy canned responses into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your work scheduler hours in **Settings > Business hours**. Check the time zone.
- Turn chat tags into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used ChatBot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import LiveChat conversations today.

In **Archives**, open a chat and choose **Send transcript** to email a copy. For a bulk archive of past chats, use the API. Transcript forwarding only sends new transcripts after you turn it on. [LiveChat transcript guide](https://www.livechat.com/help/how-to-get-chat-transcripts/)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my LiveChat history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep my LiveChat canned responses?

Copy the text of the replies your team uses into **Settings > Saved replies**.
