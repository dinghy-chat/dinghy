---
title: How to switch from Tidio to Dinghy | Dinghy
nav: Tidio
description: Import contacts and message history from Tidio Plus or Premium. Then replace the widget with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 4
card: Plus or Premium API. Messages merge into one conversation per contact. CSV brings contacts only.
---

# Switch from Tidio to Dinghy

To import messages, you need **Tidio Plus or Premium**. Dinghy groups all messages into **one conversation per contact**. Separate threads, notes and files stay in Tidio.

On other plans, use a CSV to bring contacts only. Keep a copy of the chat history you need before you cancel.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts, their properties and any app user IDs stored as distinct IDs. You can also import contacts from a CSV. |
| Old conversations | Import one conversation per contact with Tidio Plus or Premium. Separate threads, notes and files stay in Tidio. |
| Saved replies or canned responses | Add the replies you need by hand in **Settings > Saved replies**. |
| Labels | Create the labels you need by hand. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Check whether you added Tidio through your site code, a Shopify app or a WordPress plugin.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Tidio widget code.** Find the Tidio installation code under **Settings > Live Chat > Installation > Manual install**. [Tidio installation guide](https://help.tidio.com/articles/install-website/)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the Tidio JavaScript code. If an app or plugin added it, turn off its widget on your site. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your operating hours in **Settings > Business hours**. Check the time zone.
- Create labels for the topics you use to sort chats in **Settings > Labels**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Lyro, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Tidio, open **Settings > Developer > OpenAPI** as an owner or admin. You need Tidio Plus or Premium.
2. Click **Generate API Key**.
3. In **Settings > Import**, choose **Tidio**. Enter the client ID and client secret.

If you have a Tidio contact export, you can choose **A CSV file** and upload it instead. That option brings contacts only.

Click **Check** to see what Dinghy finds. For a Tidio API import, choose contacts and conversations. Each contact gets one conversation with their messages and replies from operators and bots. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Separate threads, notes and files stay in Tidio. Copy the saved replies and labels you need. Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Tidio** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Tidio** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new. If you imported a CSV, upload a fresh contact export instead.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Tidio history into Dinghy?

Yes, if you have Tidio Plus or Premium. Choose **Tidio** in **Settings > Import** and enter the client ID and client secret.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I switch on Shopify?

Yes. Turn off the Tidio widget and follow the [Shopify install guide](/guides/shopify).
