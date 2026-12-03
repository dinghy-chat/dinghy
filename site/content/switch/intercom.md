---
title: How to switch from Intercom to Dinghy | Dinghy
nav: Intercom
description: Replace Intercom Messenger with Dinghy. Save your old chats and set up signed-in users again if your site has logins.
date: 2026-12-03
updated: 2026-12-03
order: 2
card: Replace Messenger and plan for Fin
---

# Switch from Intercom to Dinghy

Switch the chat on your website first. If you also use Intercom for other support channels, decide where your team will answer them.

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

List the pages that load Messenger. If you use Fin, make sure someone can answer chats when you switch.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Intercom widget code.** Go to **Settings > Channels > Messenger Live Chat > Overview**. On the **Website** card, select **Install on website**. If your workspace still uses the [older setup](https://www.intercom.com/help/en/articles/167-install-intercom-for-visitors-and-leads-on-web), go to **Settings > Channels > Messenger > Install**. [Intercom installation guide](https://www.intercom.com/help/en/articles/16946116-new-messenger-install-experience-on-your-website)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** Remove the Messenger snippet. If your app starts Messenger through an SDK, remove that setup and its calls too. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your office hours in **Settings > Business hours**. Check the time zone.
- Turn conversation tags into labels in **Settings > Labels**.
- Invite your teammates as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Fin, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Intercom conversations today.

In the Intercom Inbox, download a conversation as text or PDF. The Inbox also supports bulk downloads. For a larger archive, use the Conversations API to get the content by conversation ID. The reporting CSV has metadata and no message text. [Intercom conversation export guide](https://www.intercom.com/help/en/articles/2046229-export-your-conversations-data)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Intercom history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I reuse my Intercom identity token?

Have your server sign a Dinghy token. Use your existing user ID in the new setup.
