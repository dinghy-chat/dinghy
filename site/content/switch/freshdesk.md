---
title: How to switch from Freshdesk to Dinghy | Dinghy
nav: Freshdesk
description: Import Freshdesk tickets or Freshchat contacts, then switch your website chat to Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 9
card: Freshdesk API key for tickets or Freshchat token for contacts. Freshchat conversations stay behind.
---

# Switch from Freshdesk to Dinghy

**Freshchat conversations stay in Freshchat.** If you use both products, run two imports before switching the widget.

- [Freshdesk tickets](#freshdesk-tickets). Bring contacts, tickets, tags and canned replies. Open a ticket with a private note and a file to check the result.
- [Freshchat contacts](#freshchat-contacts). Bring contacts and their text properties. Check a known contact and save any chat transcripts you need separately.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | New chats go to your Dinghy inbox. You can keep the Freshdesk widget for help articles and ticket forms. |
| Contacts | Import Freshdesk contacts or Freshchat contacts and their text properties. Both can bring user IDs from your app. |
| Old conversations | Import Freshdesk tickets with their descriptions, replies, private notes and files. Freshchat conversations stay in Freshchat. |
| Saved replies or canned responses | Import Freshdesk canned responses as saved replies. Copy any Freshchat replies you need by hand. |
| Labels | Import Freshdesk ticket tags as labels. Create any Freshchat labels you need by hand. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Check whether your site uses Freshchat or the Freshdesk Omni web widget. The Omni widget can show help articles and ticket forms alongside live chat.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your tickets or contacts](#import-your-history) about a week before you switch.
2. **Find your widget code.** In Freshchat, go to **Admin settings > Channels > Web chat**. Find the **Embed code** for your widget. [Freshchat installation guide](https://crmsupport.freshworks.com/support/solutions/articles/50000004353-embed-the-freshchat-widget-on-your-website) In Freshdesk Omni, go to **Admin > Channels > Web Chat > Widgets**. Click **Configure** next to your widget and open **Deploy code**. [Freshdesk widget guide](https://support.freshdesk.com/support/solutions/articles/50000011578-create-widgets)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Switch your website chat.** If you keep the Omni widget for articles or forms, check where else it runs. If other sites share the widget and still need chat, clone the widget first. Use the clone only on pages you are switching. On the clone, open **Content**, turn off **Live Chat** and click **Save**. If the widget is already exclusive to these pages, make the change on that widget. Leave **Knowledge Base** and **Web Forms** enabled if you use them.

   Put the Omni and Dinghy buttons in opposite corners so they do not overlap. Test both launchers before you publish. [Freshdesk widget settings](https://support.freshdesk.com/support/solutions/articles/50000011578-create-widgets#Manage-widget)

   If you want to remove the old widget entirely, remove its code or turn off the integration that loads it. Follow the [install guide for your platform](/guides/) to add the Dinghy tag. Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget. If you kept the Freshdesk widget, check that its articles or forms still work.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- If you use Freshchat, copy any canned responses you need into **Settings > Saved replies**.
- Create any labels you need from Freshchat in **Settings > Labels**.
- Enter your business hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Freddy AI Agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

### Freshdesk tickets

1. In Freshdesk, click your profile picture and open **Profile settings** as an admin.
2. Click **View API key** and complete the check.
3. In **Settings > Import**, choose **Freshdesk**. Enter your Freshdesk domain and API key.

### Freshchat contacts

1. In Freshchat, open **Admin settings > APIs for chat**. In older accounts, open **Admin > Configure > API Tokens**.
2. If you use Freshsales Suite, open **Admin Settings > Website Tracking and APIs > API Settings**.
3. Click **Generate Token** if you have no token. Copy the API URL and token.
4. In **Settings > Import**, choose **Freshchat**. Enter the API URL and token.

### Run the import

Click **Check** to see what Dinghy finds. For Freshdesk, choose contacts, conversations, labels and saved replies. Freshdesk bot replies appear as teammate replies. For Freshchat, choose contacts. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Set your business hours in Dinghy for either tool.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Freshdesk** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Freshdesk** or **From Freshchat** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

Freshchat brings contacts with their text properties, including app user IDs stored as reference IDs. Freshchat’s API has no list of all conversations. If you need a copy, save transcripts in Freshchat. [Freshchat transcript guide](https://crmsupport.freshworks.com/support/solutions/articles/50000004370-how-to-download-transcripts-of-your-conversations-on-freshchat)

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Freshdesk tickets into Dinghy?

Yes. Choose **Freshdesk** in **Settings > Import** and enter your Freshdesk domain and an admin’s API key.

### Can I import my Freshchat history into Dinghy?

You can import Freshchat contacts. Choose **Freshchat** in **Settings > Import** and enter the API URL and token. Your chat transcripts stay in Freshchat.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Will switching chat remove my Freshdesk tickets?

Changing the widget on your site leaves your Freshdesk tickets in Freshdesk.
