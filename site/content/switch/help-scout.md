---
title: How to switch from Help Scout to Dinghy | Dinghy
nav: Help Scout
description: Import Help Scout conversations and replace Beacon chat with Dinghy. Keep Beacon for Docs or your contact form.
date: 2026-12-03
updated: 2026-12-12
order: 8
card: App ID and secret. Only accessible inboxes move. Beacon’s Docs stay in Help Scout.
---

# Switch from Help Scout to Dinghy

- **Keep Beacon for Docs or forms.** [Turn off Chat in Beacon](https://docs.helpscout.com/article/1233-manage-beacon-contact-settings). Keep its script and add Dinghy. Check that Beacon still opens Docs or your form and only Dinghy offers chat.
- **Remove Beacon completely.** Replace its script with the Dinghy tag. Open a private window and check for one chat button and no Beacon launcher.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import customers that your Help Scout user can access. |
| Old conversations | Import conversations with their threads, notes and files. |
| Saved replies or canned responses | Import saved replies from every inbox the app can read. |
| Labels | Import Help Scout tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

If you keep both launchers, put them in opposite corners and check that neither covers the other on a phone.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Help Scout widget code.** Find the Beacon installation code under **Tools > Beacons > your Beacon > Edit Beacon > Installation**. [Help Scout installation guide](https://docs.helpscout.com/article/1356-add-beacon-to-your-website-or-app)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Install Dinghy.** Follow the Beacon choice above on each page that offers chat. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Enter your office hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Scout, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. Sign in to Help Scout as a user who can see every inbox and the customer list.
2. Open **Your Profile > My Apps** and click **Create My App**.
3. Name the app. Enter `https://dinghy.chat` as the redirect URL.
4. In **Settings > Import**, choose **Help Scout**. Enter the App ID and App Secret.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. Help Scout stores no user IDs from your app, so Dinghy matches contacts by email.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Set your office hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Help Scout** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Help Scout** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Help Scout history into Dinghy?

Yes. Choose **Help Scout** in **Settings > Import** and enter your App ID and App Secret.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Do I have to remove Beacon?

You can keep it for Docs or your contact form. Turn off chat in Beacon before you put Dinghy on those pages.
