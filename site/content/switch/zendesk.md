---
title: How to switch from Zendesk to Dinghy | Dinghy
nav: Zendesk
description: Replace Zendesk's website widget with Dinghy. Find the right snippet for Messaging or Classic and keep a copy of your chats.
date: 2026-12-03
updated: 2026-12-03
order: 7
card: Replace Messaging or Web Widget (Classic)
---

# Switch from Zendesk to Dinghy

Check whether your site uses Messaging or classic Chat before you look for the widget code.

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

Check [which Zendesk widget](https://support.zendesk.com/hc/en-us/articles/4408825493914-Which-Zendesk-widget-do-I-have-with-my-account-and-website) your website uses. Make a list of any ticket forms or help center links you want to keep on your site.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Zendesk widget code.** For Messaging, go to **Admin Center > Channels > Messaging and social > Messaging**. Open your **Web Widget** and find its code under **Installation**. [Zendesk installation guide](https://support.zendesk.com/hc/en-us/articles/4500748175258-Installing-the-Web-Widget-for-messaging)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** If you use [Web Widget (Classic)](https://support.zendesk.com/hc/en-us/articles/4408821673242-Adding-Web-Widget-Classic-to-your-website-or-help-center), remove its code instead. Remove the widget script from every page you want to switch. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter the business hours from your Zendesk schedule in **Settings > Business hours**. Check the time zone.
- Turn ticket tags you use for chats into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Zendesk AI agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Zendesk conversations today.

For Messaging, use the Conversation Log API to get the message history for each ticket. The Ticket Comments API can miss chats when nobody added the transcript as a public reply. For a large export, first get ticket IDs through an incremental export. [Conversation Log API](https://developer.zendesk.com/api-reference/ticketing/tickets/conversation_log/)

If you have a standalone Zendesk Chat account, use **History > Actions > Export chat transcripts**. Agents can email individual text transcripts. Admins can export them in bulk. The chat details CSV leaves out the transcript. On Lite, History covers the past 30 days. For other classic Chat accounts, open the ticket linked to the chat to see its history. [Zendesk Chat history guide](https://support.zendesk.com/hc/en-us/articles/4408893866778-Reviewing-and-exporting-past-chats-in-History)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Zendesk history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep Zendesk for email tickets?

Yes. Leave your ticket setup in place and switch the chat on your website.
