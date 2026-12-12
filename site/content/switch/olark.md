---
title: How to switch from Olark to Dinghy | Dinghy
nav: Olark
description: Import contacts from an Olark transcript report, then replace the chatbox with Dinghy.
date: 2026-12-03
updated: 2026-12-12
order: 12
card: Transcript report CSV. Only contacts with email addresses move. Save message text separately.
---

# Switch from Olark to Dinghy

Olark’s transcript report contains links to chats and leaves out the message text. Save the transcripts you need while you can still open them. The CSV import brings contacts with email addresses only.

## What moves and what doesn't

| What you use | What happens when you switch |
| --- | --- |
| Chat on your site | Replace the widget. New chats go to your Dinghy inbox. |
| Contacts | Import contacts with email addresses from the transcript report. Organization, phone, location and custom fields come in as contact attributes. |
| Old conversations | Save the transcripts you need separately. The report has links to transcripts and leaves out message text. |
| Saved replies or canned responses | Add the replies you need by hand in **Settings > Saved replies**. |
| Labels | Create the labels you need by hand. |
| Operators | Invite your agents by hand. The report has no teammate emails. |
| Business hours | Set your hours and time zone in **Settings > Business hours**. |
| Signed-in users | Set up identity with a token your server signs for Dinghy. |
| Bots or AI | Set up your bot or AI again if you need it. |

## Before you start

Check which pages show your Olark chatbox. If you have more than one site, check which site ID each one uses.

Set up your Dinghy workspace. Make sure you can edit and publish your website. If you have a test site, try Dinghy there first.

## Step by step

1. [Import your contacts](#import-your-history) about a week before you switch.
2. **Find the Olark widget code.** In Olark, go to **Chat Widget > Installation** to find the installation code and site ID. [Olark installation guide](https://www.olark.com/help/html)
3. **Get your Dinghy tag.** Open **Settings > Install** and copy the tag.
4. **Add your site to Allowed sites.** Add your site's address with no path, like `https://www.example.com`, and your test site if you have one. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. **Replace the widget.** Remove the Olark script from your site. For a manual install, look for `olark.identify` with your site ID. Paste the Dinghy tag where the old snippet was. If you turned off an app or plugin, follow the [install guide for your platform](/guides/). Publish your changes.
6. **Test both directions.** Open your site in a private window and send a message. Reply from the Dinghy inbox and check that the reply reaches the widget.
7. Export a new Olark report. Then upload it with **Import again**.

## Recreate your setup

- Copy shortcuts into **Settings > Saved replies**. Use **/** in the reply box to insert a reply.
- Set the hours your team answers in **Settings > Business hours**. Check the time zone.
- Turn chat tags into labels in **Settings > Labels**.
- Invite your agents as operators in **Settings > Team**.
- If your site has logins, [set up signed-in users](/docs/add-to-your-site#show-who-is-chatting). Use the user ID from your own app when your server signs the token.
- If you used an Olark AI Assistant, you can [connect your own bot through the API or MCP](/docs/agents). Replies start as drafts for your team to review.

## Import your history

You need to be an owner or admin of your Dinghy workspace.

1. As an Olark admin, go to **Reporting > Export Transcripts**. Download the CSV. [Olark transcript guide](https://www.olark.com/help/view-transcripts)
2. Open the links in the report or visit **Transcripts** in Olark. Save the text you need separately and check that you can read it outside Olark.
3. In **Settings > Import**, choose **Olark**. Upload the transcript report CSV.

Click **Check** to see what Dinghy finds. Choose contacts. Dinghy skips visitors without an email. The report leaves out message text and user IDs from your app.

Copy any shortcuts and labels you need. Set your business hours in Dinghy.

Click **Start import**. You can follow the progress or click **Cancel import**. Dinghy sends nothing to customers during the import. Check the summary for what came in and what Dinghy skipped.

In **Contacts**, choose **Imported, not visited yet**. Contacts from the transcript report have a **From Olark** tag.

Import about a week before you switch. On switch day, export another report and upload it with **Import again**. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## Questions

### Can I import my Olark history into Dinghy?

You can bring contacts with email addresses. Upload the transcript report under **Olark** in **Settings > Import**. The report leaves out message text.

### Will my visitors notice the switch?

Visitors will see the Dinghy chat button and a new chat window. Their earlier chats stay out of the new widget.

### Can I run both chats at once?

If you still have access to the old chat, you can test Dinghy on a separate page or site. Use one chat widget per live page so visitors know where to write.

### Can I keep the same place for my chat button?

Set the chat button's position in **Settings > Appearance**. Check it on a phone and a desktop.
