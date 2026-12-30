---
title: How to switch from Zendesk to Dinghy | Dinghy
nav: Zendesk
description: Import Zendesk tickets and their Messaging transcripts, then replace the Zendesk website widget with Dinghy.
date: 2026-12-03
updated: 2026-12-30
order: 7
card: API token. Only Messaging transcripts on tickets come over. Classic Chat history stays in Zendesk.
---

# Switch from Zendesk to Dinghy

- [Messaging installation](https://support.zendesk.com/hc/en-us/articles/4500748175258-Installing-the-Web-Widget-for-messaging). Check that the chats you need have tickets with transcripts.
- [Web Widget (Classic) installation](https://support.zendesk.com/hc/en-us/articles/4408821673242-Adding-Web-Widget-Classic-to-your-website-or-help-center). Save classic Chat history separately before removing the widget.

Both routes use the same ticket import. It brings ticket transcripts, active macros as saved replies and the 100 most used ticket tags as labels.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import end users and any app user IDs stored as external IDs. |
| Old conversations | Import tickets with comments, private notes, files, bot messages and Messaging transcripts on those tickets. |
| Saved replies or canned responses | Import active macros as saved replies. |
| Labels | Import the 100 most used ticket tags as labels. |
| Help center | Import it with its page addresses. [Read this first](#move-your-help-center) if it is on `acme.zendesk.com`. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Check [which Zendesk widget](https://support.zendesk.com/hc/en-us/articles/4408825493914-Which-Zendesk-widget-do-I-have-with-my-account-and-website) your website uses. Make a list of any ticket forms or help center links you want to keep on your site.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Zendesk widget code.** For Messaging, go to **Admin Center > Channels > Messaging and social > Messaging**. Open your **Web Widget** and find its code under **Installation**. [Zendesk installation guide](https://support.zendesk.com/hc/en-us/articles/4500748175258-Installing-the-Web-Widget-for-messaging)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** If you use [Web Widget (Classic)](https://support.zendesk.com/hc/en-us/articles/4408821673242-Adding-Web-Widget-Classic-to-your-website-or-help-center), remove its code instead. Remove the widget script from every page you want to switch. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Enter the business hours from your Zendesk schedule in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used a Zendesk AI agent, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Zendesk, open **Admin Center > Apps and integrations > APIs > API tokens**.
2. Click **Add API token**. Turn on token access first if Zendesk asks.
3. In **Settings > Import**, choose **Zendesk**. Enter the API token, your subdomain and an admin’s email.

Click **Check** to see what Dinghy finds. Choose contacts, conversations, labels and saved replies. Messaging chats without a ticket and Classic Chat history stay in Zendesk. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Zendesk** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Zendesk** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you use standalone Zendesk Chat, save transcripts from **History > Actions > Export chat transcripts**. For other Classic Chat accounts, open the ticket linked to the chat to see its history. [Zendesk Chat history guide](https://support.zendesk.com/hc/en-us/articles/4408893866778-Reviewing-and-exporting-past-chats-in-History)

If you can, keep your old inbox open for a few weeks to finish open chats.

## Move your help center

Dinghy imports your help center from Zendesk: articles, categories, languages, images and the address of each page. Zendesk stays as it is while you prepare. **Look at its address first, because the owner of that address decides what happens to your links.**

**On your own domain**, such as `help.acme.com`, your addresses stay the same. You import, fix what the comparison finds, then change 1 DNS record.

**On Zendesk's domain**, such as `acme.zendesk.com`, move to your own domain before you leave Zendesk. The address belongs to Zendesk. If you cancel first, your old links can stop working and you can lose your Google traffic.

1. Import the help center in **Settings > Import**, with the same key as your history.
2. In **Settings > Help center**, open **Move from your old tool**. Dinghy opens each old page and lists what differs from the new one: title, text, images, links and language.
3. If your address is on Zendesk's domain, [connect your own domain in Zendesk](https://support.zendesk.com/hc/en-us/articles/4408838571930-Host-mapping-Changing-the-URL-of-your-help-center) while your account is active. Dinghy then checks whether each old address forwards to yours, and lists the ones that do not. Wait until Google shows your domain.
4. Publish in Dinghy and look at your articles at their Dinghy address. Your readers still see the old help center, and search engines can't list the new one yet.
5. Prove your domain with a TXT record. Your readers notice nothing.
6. Replace the domain's DNS record with the CNAME record Dinghy shows, then check that your domain opens the new help center. To go back, restore the old record. Zendesk can remove the domain from its settings after the record leaves it, so check it there first.
7. If your old address was on Zendesk's domain, check the old addresses again after the switch, because Zendesk can stop its forwards when the domain leaves it. Keep Zendesk active for a year if you can.

Nobody can promise the same rankings, because Google decides them. Dinghy keeps each address that the old tool gives and copies the text and images. Its report shows which pages differ. Dinghy can't read redirects you made in Zendesk, so open those yourself after the switch. A help center that asks for a password or an account comes in as drafts, and you choose what to publish. See [Help center](/docs/help-center#move-from-another-tool) for every step.

## Questions

### Can I import my Zendesk history into Dinghy?

Yes. Choose **Zendesk** in **Settings > Import** to bring tickets and their Messaging transcripts. Chats without a ticket and Classic Chat history stay in Zendesk.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Will I lose my Google traffic when I move my help center?

If it is on your own domain, each page keeps its address and its content. If it is on `acme.zendesk.com`, move it to your own domain while Zendesk still forwards the old links. See [Move your help center](#move-your-help-center).

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep Zendesk for email tickets?

Yes. Leave your ticket setup in place and switch the chat on your website.
