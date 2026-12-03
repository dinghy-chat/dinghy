---
title: How to switch from Front to Dinghy | Dinghy
nav: Front
description: Replace Front Chat with Dinghy on your website. Ask Front for a shared inbox export before you close your account.
date: 2026-12-03
updated: 2026-12-03
order: 10
card: Replace the Front Chat widget
---

# Switch from Front to Dinghy

Switch the widget that sends new chats to Front. Ask Front Support for a copy of the old conversations you need.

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

Find the Front inbox that receives your website chats. Decide which other inboxes your team will keep using in Front.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. **Find the Front widget code.** Open your Front Chat channel. Find **Widget code snippet** on its **Installation** tab. If you use Resolve, look in **Deploy** in the Resolve channel settings. [Front installation guide](https://help.front.com/en/articles/2049)
2. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
3. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
4. **Replace the widget.** If you use Front Chat, remove its script and the call to `FrontChat('init', ...)`. If you use Resolve, remove its boot script (`companion.frontapp.com/assets/boot.bundle.js`). If you use a custom Resolve launcher, also remove the call to `FrontCompanion.init()` and disconnect the button from `FrontCompanion.show()`. [Resolve SDK reference](https://dev.frontapp.com/docs/autopilot-resolve-sdk-reference) Paste the Dinghy tag where the old script was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
5. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.

## Recreate your setup

- Copy message templates into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your Front business hours in **Settings > Business hours**. Check the time zone.
- Turn conversation tags into labels in **Settings > Labels**.
- Invite your teammates as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used AI Answers, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Your old conversations

Dinghy can't import Front conversations today.

Ask a company admin to request an account data export from Front Support. Front sends CSV files organized by inbox with shared inbox conversations, messages and comments. Request EML if you also need attachments. The export excludes individual inboxes. [Front account export guide](https://help.front.com/en/articles/2225)

If you still have access, keep it for a few weeks after the switch. Use your old inbox to finish open chats.

## Questions

### Can I import my Front history into Dinghy?

No. Keep the export for reference. Your Dinghy inbox starts empty.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. They won't see their old messages there.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Where is the snippet if I use Resolve?

Open **Deploy** in your Resolve channel settings. [Front Resolve guide](https://help.front.com/en/articles/4836160)
