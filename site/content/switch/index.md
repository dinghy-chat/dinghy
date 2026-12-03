---
title: Switch from your live chat tool to Dinghy | Dinghy
nav: All switching guides
description: Find out what you can import from your live chat tool. Then replace your widget and test Dinghy on your site.
date: 2026-12-03
updated: 2026-12-03
order: 0
---

# Switch to Dinghy

Use **Settings > Import** to bring data from your old chat tool before you replace its widget. Your tool’s guide lists what you can bring and what you need to set up by hand.

## How to switch

1. Set up your Dinghy workspace.
2. About a week before you switch, ask a workspace owner or admin to open **Settings > Import**. Pick your tool and enter the key or upload the export file the page asks for.
3. Click **Check** to see what Dinghy finds. Choose what to bring. Click **Start import**. You can follow the progress or click **Cancel import**. Read the summary when the import ends.
4. Open **Settings > Install** and copy your tag. In **Allowed sites**, add your site's address with no path, like `https://www.example.com`. Add both `https://example.com` and `https://www.example.com` if visitors use both.
5. Remove your old chat snippet and paste the Dinghy tag in its place. If an app or plugin added your old widget, turn it off. Follow the [install guide for your platform](/guides/).
6. Open your site in a private window and send a test message. Reply from the Dinghy inbox. Check that the reply reaches the widget.
7. On switch day, use **Import again**. Enter the key again or upload a fresh export. Dinghy adds only what is new.

If you can, keep your old inbox open for a few weeks to finish open chats.

## What you can bring

The options depend on your tool. You can also choose **A CSV file** for any tool. For contacts, use the columns `email`, `name` and `user_id`. For saved replies, use `shortcut` and `text`. The CSV option brings contacts and saved replies only.

Dinghy matches teammates by email when your tool provides it. Use **Invite** for the others before you start. Dinghy sends nothing to customers during an import.

## Where your history appears

Look for a heading such as **Earlier conversations from Crisp** beside the chat or on the contact page. Imported conversations are read only. You can also find them in inbox search. Find imported contacts in **Contacts** with a tag such as **From Crisp**.

Signed-in visitors can see public messages from their own Intercom chats that had no other customer, if you confirmed their app user IDs during the import. Their Dinghy sign-in token must use the same ID. Other tools do not say who else could read a conversation, so their history stays with your team.

## Find your old chat tool

<!-- pages -->
