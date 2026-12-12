---
title: How to switch from LiveChat to Dinghy | Dinghy
nav: LiveChat
description: Import your LiveChat archives and replace the widget with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 6
card: Personal access token. Only archived chats and their customers come over.
---

# Switch from LiveChat to Dinghy

Dinghy imports **archived chats**, the finished conversations in your LiveChat archive. An open chat has to reach the archive before you can bring it over. Customers without an archived chat need a separate contact import.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import customers in archived chats. Customers who never chatted stay in LiveChat. |
| Old conversations | Import archived chat threads, internal messages as notes, files and bot messages. |
| Saved replies or canned responses | Import canned responses with tags as saved replies. The first tag becomes the shortcut. |
| Labels | Import LiveChat tags as labels. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

- Check for open chats. Finish them in LiveChat and check the archive before your last import.
- Compare your contact list with the archive. For missing contacts, use [a contacts CSV](/switch/#what-you-can-bring).

Check whether your site uses the LiveChat widget or the newer Text widget. Both have their own installation settings.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the LiveChat widget code.** In LiveChat, find the snippet under **Settings > Channels > Website**. If you use the Text widget, go to **Settings > Website widgets** in Text. [LiveChat installation guide](https://www.livechat.com/help/setting-up-livechat-on-your-website/)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the JavaScript snippet. If an integration adds the widget, turn the widget off there. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- For canned responses without a tag, add the replies you need in **Settings > Saved replies**.
- Enter your work scheduler hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used ChatBot, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In the Text Developer Console, open **Settings > Authorization > Personal Access Tokens**.
2. Click **Create token**. Select the read scopes for chats, agents, bots, tags and canned responses.
3. In **Settings > Import**, choose **LiveChat**. Enter your account ID and personal access token.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. LiveChat stores no app user IDs, so Dinghy matches contacts by email.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Dinghy skips canned responses without a tag. Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from LiveChat** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From LiveChat** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my LiveChat history into Dinghy?

Yes. Choose **LiveChat** in **Settings > Import**. Enter your account ID and a personal access token with the read scopes above.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep my LiveChat canned responses?

Yes. Import canned responses with tags. For replies without tags, add them to **Settings > Saved replies** by hand.
