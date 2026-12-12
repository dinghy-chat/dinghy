---
title: How to switch from Front to Dinghy | Dinghy
nav: Front
description: Import your Front conversations and replace Front Chat or Resolve with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 10
card: API token. Only conversations from inboxes the token can read come over.
---

# Switch from Front to Dinghy

Switch the widget that sends new chats to Front. Import the old conversations your token can read.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts. If a custom contact handle contains your app’s user ID, confirm it during the import. |
| Old conversations | Import conversations and files from inboxes the token can read. Comments come in as notes. |
| Saved replies or canned responses | Import message templates as saved replies. |
| Labels | Import Front tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Find the Front inbox that receives your website chats. Decide which other inboxes your team will keep using in Front.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Which Front widget do you use?

- **Front Chat.** Find **Widget code snippet** on your channel’s **Installation** tab. When you switch, remove that script and the call to `FrontChat('init', ...)`. [Front installation guide](https://help.front.com/en/articles/2049)
- **Resolve.** Look under **Deploy** in the Resolve channel settings. Remove `companion.frontapp.com/assets/boot.bundle.js` and all `FrontCompanion` calls, including `init()` and `show()`, even with the built-in launcher. [Resolve SDK reference](https://dev.frontapp.com/docs/autopilot-resolve-sdk-reference)

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Check inbox coverage.** Compare the preview with your Front account. The preview shows counts and teammates, so also search for one imported conversation from each expected inbox. If any are missing, check token access and repeat the import before switching.
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the code for your widget as described above. Paste the Dinghy tag where the old script was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Enter your Front business hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used AI Answers, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Front, open **Settings > Developers > API Tokens** and click **Create API token**.
2. Name the token. Give it read access to **Global resources** and **Shared resources**.
3. Copy the token when Front shows it. In **Settings > Import**, choose **Front** and enter the API token.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. Rule and AI replies appear as bot messages. Conversations in inboxes the token cannot read stay in Front. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Front** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Front** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Front history into Dinghy?

Yes. Choose **Front** in **Settings > Import** and enter an API token with read access to the inboxes you need.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Where is the snippet if I use Resolve?

Open **Deploy** in your Resolve channel settings. [Front Resolve guide](https://help.front.com/en/articles/4836160)
