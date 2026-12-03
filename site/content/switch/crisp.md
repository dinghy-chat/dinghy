---
title: How to switch from Crisp to Dinghy | Dinghy
nav: Crisp
description: Replace the Crisp chatbox with Dinghy. Save the conversations you need before you close your Crisp workspace.
date: 2026-12-03
updated: 2026-12-03
order: 1
card: Replace the Crisp chatbox
---

# Switch from Crisp to Dinghy

Switch the chatbox on your site and keep Crisp open while your team finishes its old chats.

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

If you used several Crisp inboxes, decide which website chat your team will answer in Dinghy.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Crisp widget code.** In Crisp, go to **Settings > Workspace Settings > Setup & Integrations**. Open **Chatbox setup instructions** and find the script with your Website ID. [Crisp installation guide](https://help.crisp.chat/en/article/how-to-install-crisp-live-chat-software-on-a-custom-website-10wcj3l/)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Search your site for `CRISP_WEBSITE_ID` and remove the whole chatbox script. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy message shortcuts into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Crisp schedule in **Settings > Business hours**. Check the time zone.
- Turn conversation segments into labels in **Settings > Labels**.
- Invite your operators as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Hugo, Crisp's AI agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Crisp conversations today.

Open a Crisp conversation and choose **Transcript**. Download it as a text file or email a copy. [Crisp transcript guide](https://help.crisp.chat/en/article/how-to-send-and-manage-chat-transcripts-bz8lwr/)

For a larger archive, use the Crisp REST API to list conversations and get the messages for each one. The contact CSV is a separate export. [Crisp REST API](https://docs.crisp.chat/references/rest-api/v1/) · [Crisp contact export](https://help.crisp.chat/en/article/how-to-export-contact-profiles-g1h8jm/)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Crisp history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I use the Crisp Website ID in Dinghy?

Copy the Dinghy tag for your workspace. It already contains your Dinghy key.
