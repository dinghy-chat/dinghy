---
title: How to switch from Chatwoot to Dinghy | Dinghy
nav: Chatwoot
description: Import Chatwoot history and replace the widget for a Chatwoot website inbox.
date: 2026-12-03
updated: 2026-12-12
order: 5
card: Admin access token. The import copies history. Other channels still need their own inbox.
---

# Switch from Chatwoot to Dinghy

Suppose your team answers website chat and WhatsApp in Chatwoot. Replace only the widget for the website inbox. Test a new chat in Dinghy and a WhatsApp message in Chatwoot.

The import copies past conversations your account can read. It does not route future messages. The widget change determines where new website chats arrive.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts and any app user IDs stored as contact identifiers. |
| Old conversations | Import conversations in any status, with private notes, email messages, files, bot messages and automation messages. |
| Saved replies or canned responses | Import canned responses as saved replies. |
| Labels | Import Chatwoot labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

If you use Chatwoot for other channels, decide which inboxes your team will keep answering there.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Chatwoot widget code.** In Chatwoot, go to **Settings > Inboxes**. Open the settings for your website inbox and find its snippet on the **Configuration** tab. [Chatwoot installation guide](https://www.chatwoot.com/hc/user-guide/articles/1677229173-lesson-1-your-first-chatwoot-conversation)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the JavaScript snippet for that inbox from your website. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Enter your website inbox's business hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Captain, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. Sign in to Chatwoot as an administrator. The import can read only what your account can see.
2. Click your avatar at the bottom left and open **Profile Settings**. Copy the token under **Access Token**.
3. In **Settings > Import**, choose **Chatwoot**. Enter the access token and your instance address, starting with `https://`.
4. Enter the account ID. It is the number after `/accounts/` in the Chatwoot address.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. Business hours and reports stay in Chatwoot. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Chatwoot** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Chatwoot** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Chatwoot history into Dinghy?

Yes. Choose **Chatwoot** in **Settings > Import**. Enter your instance address, account ID and an administrator’s access token.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep my other Chatwoot inboxes?

Yes. Replace only the widget for your website inbox.
