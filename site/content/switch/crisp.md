---
title: How to switch from Crisp to Dinghy | Dinghy
nav: Crisp
description: Import your Crisp contacts and conversations, then replace the Crisp chatbox with Dinghy.
date: 2026-12-03
updated: 2026-12-30
order: 1
card: API token. Free hides messages after 30 days. Import shortcuts separately by CSV.
---

# Switch from Crisp to Dinghy

Switch the chatbox on your site and keep Crisp open while your team finishes its old chats.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts from your Crisp workspace. |
| Old conversations | Import conversations, messages, notes and files. **Crisp Free hides messages older than 30 days.** Dinghy skips them. |
| Saved replies or canned responses | Run a separate import with **A CSV file** for shortcuts, or copy them by hand. |
| Labels | Import Crisp segments as labels. |
| Help center | Import it with its page addresses. [Read this first](#move-your-help-center) if it is on `acme.crisp.help`. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

If you used several Crisp inboxes, decide which website chat your team will answer in Dinghy.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Crisp widget code.** In Crisp, go to **Settings > Workspace Settings > Setup & Integrations**. Open **Chatbox setup instructions** and find the script with your Website ID. [Crisp installation guide](https://help.crisp.chat/en/article/how-to-install-crisp-live-chat-software-on-a-custom-website-10wcj3l/)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Search your site for `CRISP_WEBSITE_ID` and remove the whole chatbox script. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Export your Crisp shortcuts and choose **A CSV file** in **Settings > Import**. Use the columns `shortcut` and `text`. You can also add replies in **Settings > Saved replies**.
- Enter your Crisp schedule in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Hugo, Crisp's AI agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Crisp, open **Settings > Workspace Settings > Advanced configuration**.
2. Under **API Token**, click **Generate Token**.
3. In **Settings > Import**, choose **Crisp**. Enter the Website ID, token identifier and token key.

Click **Check** to see what Dinghy finds. Choose contacts, conversations and labels. Crisp stores no user IDs from your app, so Dinghy matches contacts by email.

On the Free plan, Crisp hides messages older than 30 days. Its API sends each one with every letter changed to "x". Dinghy leaves those messages out and lists them in the summary. Crisp's paid plans keep the full history.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the number of skipped messages under **Left out**. Open an older conversation in both inboxes before you remove Crisp.

Imported history is for your team. Open **Earlier conversations from Crisp** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Crisp** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Move your help center

Dinghy imports your help center from Crisp: articles, categories, languages, images and the address of each page. Crisp stays as it is while you prepare. **Look at its address first, because the owner of that address decides what happens to your links.**

**On your own domain**, such as `help.acme.com`, your addresses stay the same. You import, fix what the comparison finds, then change 1 DNS record.

**On Crisp's domain**, such as `acme.crisp.help`, move to your own domain before you leave Crisp. The address belongs to Crisp. If you cancel first, your old links can stop working and you can lose your Google traffic.

1. Import the help center in **Settings > Import**, with the same key as your history.
2. In **Settings > Help center**, open **Move from your old tool**. Dinghy opens each old page and lists what differs from the new one: title, text, images, links and language.
3. If your address is on Crisp's domain, [connect your own domain in Crisp](https://help.crisp.chat/en/article/how-to-setup-a-custom-domain-for-the-knowledge-base-1fkjw73/) while your account is active. Dinghy then checks whether each old address forwards to yours, and lists the ones that do not. Wait until Google shows your domain.
4. Publish in Dinghy and look at your articles at their Dinghy address. Your readers still see the old help center, and search engines can't list the new one yet.
5. Prove your domain with a TXT record. Your readers notice nothing.
6. Replace the domain's DNS record with the CNAME record Dinghy shows, then check that your domain opens the new help center. To go back, restore the old record. Leave the domain set up in Crisp so you can.
7. If your old address was on Crisp's domain, check the old addresses again after the switch, because Crisp can stop its forwards when the domain leaves it. Keep Crisp active for a year if you can.

Nobody can promise the same rankings, because Google decides them. Dinghy keeps each address that the old tool gives and copies the text and images. Its report shows which pages differ. Dinghy also brings the redirects you made in Crisp. A help center that asks for a password or an account comes in as drafts, and you choose what to publish. See [Help center](/docs/help-center#move-from-another-tool) for every step.

## Questions

### Can I import my Crisp history into Dinghy?

Yes. Choose **Crisp** in **Settings > Import** and enter your Website ID, token identifier and token key.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Will I lose my Google traffic when I move my help center?

If it is on your own domain, each page keeps its address and its content. If it is on `acme.crisp.help`, move it to your own domain while Crisp still forwards the old links. See [Move your help center](#move-your-help-center).

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I use the Crisp Website ID in Dinghy?

Use your Crisp Website ID in **Settings > Import**. For your site, copy the Dinghy tag from **Settings > Install**.
