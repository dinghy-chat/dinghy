---
title: How to switch from Intercom to Dinghy | Dinghy
nav: Intercom
description: Import your Intercom conversations and replace Messenger with Dinghy.
date: 2026-12-03
updated: 2026-12-30
order: 2
card: Access token. Group threads appear for every participant. Import macro text separately by CSV.
---

# Switch from Intercom to Dinghy

Switch the chat on your website first. If you also use Intercom for other support channels, decide where your team will answer them.

The company behind Intercom is now called Fin, and [Salesforce bought it](https://www.salesforce.com/news/press-releases/2026/09/10/salesforce-completes-acquisition-of-fin/) in September 2026. The help desk is still called Intercom, and so are the settings in this guide.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts and any user IDs that Intercom stored from your app. |
| Old conversations | Import conversations, including group threads, notes, files and bot messages. |
| Saved replies or canned responses | Import the reply text from macros by CSV or add it in **Settings > Saved replies**. |
| Labels | Import Intercom tags as labels. |
| Help center | Import it with its page addresses. [Read this first](#move-your-help-center) if it is on `intercom.help/acme`. |
| Operators | Dinghy matches teammates by email. Invite teammates who have yet to join your workspace. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

List the pages that load Messenger. If you use Fin, make sure someone can answer chats when you switch.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Check a group conversation

Suppose Ana and Lee both took part in a chat. After the import, open Ana’s contact page, then Lee’s. Under **Earlier conversations from Intercom**, both should show that thread. Fin’s answers appear as bot messages.

An example import summary might show 2 contacts, 1 conversation and 6 messages. Check the conversation itself to see who sent each message before you replace Messenger.

## Step by step

1. [Import your history](#import-your-history) about a week before you switch.
2. **Find the Intercom widget code.** Go to **Settings > Channels > Messenger Live Chat > Overview**. On the **Website** card, select **Install on website**. If your workspace still uses the [older setup](https://www.intercom.com/help/en/articles/167-install-intercom-for-visitors-and-leads-on-web), go to **Settings > Channels > Messenger > Install**. [Intercom installation guide](https://www.intercom.com/help/en/articles/16946116-new-messenger-install-experience-on-your-website)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the Messenger snippet. If your app starts Messenger through an SDK, remove that setup and its calls too. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. On switch day, use **Import again** to bring what is new.

## Recreate your setup

- Copy macro reply text into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Enter your office hours in **Settings > Business hours**. Check the time zone.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used Fin, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. In Intercom, open **Settings > Integrations > Developer Hub** and click **New app**.
2. Name the app and pick your workspace. Click **Create app**.
3. Open **Configure > Authentication** and copy the access token.
4. In **Settings > Import**, choose **Intercom**. Enter the access token and your workspace ID. Find the ID after `/apps/` in the Intercom address.

Click **Check** to see what Dinghy finds. Choose contacts, conversations and labels. Fin replies appear as bot messages. You can find a group thread under each participant. If Dinghy shows sample app user IDs, confirm them only if they match the IDs from your app. Dinghy then also matches contacts by these IDs.

Dinghy matches teammates by email. Use **Invite** for the others before you start.

Use **A CSV file** for macro replies or copy them by hand. Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

Imported history is for your team. Open **Earlier conversations from Intercom** beside a chat or on the contact page when the contact matches. The imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with the **From Intercom** tag.

Import about a week before you switch. On switch day, use **Import again** and enter the key again. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Move your help center

Dinghy imports your help center from Intercom: articles, categories, languages, images and the address of each page. Intercom stays as it is while you prepare. **Look at its address first, because the owner of that address decides what happens to your links.**

**On your own domain**, such as `help.acme.com`, your addresses stay the same. You import, fix what the comparison finds, then change 1 DNS record.

**In a folder of your site**, such as `acme.com/help`, your addresses stay the same too. You change your site's rule for the folder in place of a DNS record. Follow [the steps for a folder](/docs/help-center#if-it-is-in-a-folder-of-your-site).

**On Intercom's domain**, such as `intercom.help/acme`, move to your own domain before you leave Intercom. The address belongs to Intercom. If you cancel first, your old links can stop working and you can lose your Google traffic.

1. Import the help center in **Settings > Import**, with the same key as your history.
2. In **Settings > Help center**, open **Move from your old tool**. Dinghy opens each old page and lists what differs from the new one: title, text, images, links and language.
3. If your address is on Intercom's domain, [connect your own domain in Intercom](https://www.intercom.com/help/en/articles/1039696-set-up-a-custom-domain-for-your-help-center) while your account is active. Dinghy then checks whether each old address forwards to yours, and lists the ones that do not. Wait until Google shows your domain.
4. Publish in Dinghy and look at your articles at their Dinghy address. Your readers still see the old help center, and search engines can't list the new one yet.
5. Prove your domain with a TXT record. Your readers notice nothing.
6. Replace the domain's DNS record with the CNAME record Dinghy shows, then check that your domain opens the new help center. To go back, restore the old record. Leave the domain set up in Intercom so you can.
7. If your old address was on Intercom's domain, check the old addresses again after the switch, because Intercom can stop its forwards when the domain leaves it. Keep Intercom active for a year if you can.

Nobody can promise the same rankings, because Google decides them. Dinghy keeps each address that the old tool gives and copies the text and images. Its report shows which pages differ. Dinghy can't read redirects you made in Intercom, so open those yourself after the switch. An article comes in as a draft unless Dinghy can open its public page and find all of its words, links and images there. See [Help center](/docs/help-center#move-from-another-tool) for every step.

## Questions

### Can I import my Intercom history into Dinghy?

Yes. Choose **Intercom** in **Settings > Import** and enter your workspace ID and access token.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Will I lose my Google traffic when I move my help center?

If it is on your own domain, each page keeps its address and its content. If it is on `intercom.help/acme`, move it to your own domain while Intercom still forwards the old links. See [Move your help center](#move-your-help-center).

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I reuse my Intercom identity token?

Have your server sign a Dinghy token. Use your existing user ID in the new setup.
