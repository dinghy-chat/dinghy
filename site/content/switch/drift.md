---
title: How to switch from Drift to Dinghy | Dinghy
nav: Drift
description: Import your Drift conversations and replace the widget before your Drift access ends.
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
| Contacts | Import the contacts in your conversations, with any app user IDs stored as external IDs. People who never chatted stay in Drift. |
| Old conversations | Import conversations, private notes and files while you still have access to Drift. |
| Saved replies or canned responses | Add the replies you need by hand in **Settings > Saved replies**. |
| Labels | Import Drift tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Salesloft plans to retire Drift on January 31, 2027. Your access can end earlier if your contract ends first. Check your deadline before you plan the switch. [Salesloft sunset FAQ](https://help.salesloft.com/s/article/Drift-Sunset-FAQ)

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. If you still have Drift access, [import your history](#import-your-history) about a week before you switch.
2. **Find the Drift widget code if you still have access.** If you still have access, look for the JavaScript snippet under **Settings > App Settings > Chatbot > Install**. [Drift installation guide](https://help.salesloft.com/s/article/How-To-Install-Drift-Using-Javascript?language=en_US)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the Drift snippet. If you've already lost access, search your site for the script that calls `drift.load`, or check your tag manager. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. If you still have Drift access, use **Import again** to bring what is new.

## Recreate your setup

- Copy saved replies into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Drift business hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Drift chatbot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. At [dev.drift.com](https://dev.drift.com), click **Build Your App** and name it.
2. Open **OAuth & Permissions**. Select `conversation_read`, `contact_read` and `user_read`.
3. Under **Activate Your App**, click **Install App to Drift**. Copy the access token.
4. In **Settings > Import**, choose **Drift**. Enter the access token.

Click **Check** to see what Dinghy finds. Choose conversations and labels. Contacts come with their conversations. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Copy the saved replies you need and set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Open **Earlier conversations from Drift** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Drift** tag.

Signed-in visitors can see public messages from their own one-person chats if you confirmed their app user IDs. Their Dinghy sign-in token must use the same ID.

Import about a week before you switch if you still have access. Use **Import again** on switch day while you still have Drift access. Finish both imports before your access ends. Dinghy adds only what is new.

If you lose API access, ask Salesloft Support for an export. If your contract runs past January 31, 2027, Salesloft takes requests for an offline copy through April 30, 2027. Salesloft deletes the remaining data on May 1. [Salesloft sunset FAQ](https://help.salesloft.com/s/article/Drift-Sunset-FAQ)

Finish open chats before your Drift access ends.

## Questions

### Can I import my Drift history into Dinghy?

Yes, while you have API access. Choose **Drift** in **Settings > Import** and enter your access token.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Signed-in visitors can see their own earlier conversations if you confirmed their app user IDs.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Will Dinghy run my Drift sales playbooks?

No. Plan how your team will handle any lead routing or sales workflows before you remove Drift.
