---
title: Live chat for small online stores | Dinghy
nav: Online stores
description: Live chat for small Shopify and WooCommerce stores. Answer pre-sale questions from your phone, send photos both ways, and pay from $9 a month.
date: 2026-11-09
updated: 2026-12-21
order: 2
card: Answer a product question with a photo and follow up by email.
---

# Live chat for small online stores

1. **On the product page**. “Will this bag fit my 15-inch laptop?” [Add the chat to a Shopify storefront](/guides/shopify) so shoppers can ask beside the product.
2. **In the chat**. Ask for the laptop's width. Send a [photo](#photos-and-files-both-ways) of the open bag with a tape measure across the sleeve.
3. **By email**. The shopper leaves an email and closes the tab. When you reply with the inside measurements, the answer reaches their inbox. If they already bought the wrong size, use a [refund email template](/templates/refund-email-template) that matches your decision.

## Answer before they leave

[Set up phone alerts](/docs/operator-guide#phone-notifications) in the [iPhone app](https://apps.apple.com/app/id6836451908), the [Android app](https://play.google.com/store/apps/details?id=chat.dinghy.operator) or the web app. Send a test message from a product page. Tap the alert and check that it opens the right conversation.

Phones sometimes delay or drop notifications, so don't rely on them alone. If a customer leaves before you answer, they can leave an email, and your reply goes to their inbox. They answer from their mail app and it comes back into the same conversation. On Dinghy Cloud, it's already set up. Self-hosted, you need a mail server, plus an inbound address for [replies by email](/docs/self-hosting#replies-by-email). The [operator guide](/docs/operator-guide#get-alerts) has the details.

## Photos and files both ways

Customers can paste, drag or pick a photo. The scratch on the item that arrived, the size label they're not sure about. And you can send one back from the inbox, like a close-up of the stitching. Images must be PNG, JPEG or WebP, under 5 MB. Other files, like a PDF invoice, a spreadsheet or a short video, go up to 10 MB. Customers can send files as long as Visitors can send files is on in Settings > Appearance.

[Dinghy Cloud](/pricing) includes 5, 25 or 100 GB of file storage per workspace. Chat attachments, including images, expire after 12 months. Settings > Workspace shows how much you've used.

## Quick answers to the same questions

Save your shipping times and return policy as saved replies. Type **/** in the reply box to insert one. Start with these [canned responses](/templates/canned-responses). Labels like `returns` or `sizing` sort the inbox, and Analytics counts them, next to your reply times and busiest hours. Business hours tell customers when you're back, and ask for their email when you're closed.

## Add it to your store

It's one tag in your theme. No app to install.

- [Shopify](/guides/shopify). Paste the tag in `theme.liquid`, just above `</body>`. The chat shows on your store pages but not on Shopify's checkout, because Shopify builds that page itself.
- [WordPress and WooCommerce](/guides/wordpress). WooCommerce runs on WordPress, so the WordPress guide covers it. Use a header and footer plugin or your child theme.

Add your store's address under Allowed sites in Settings > Install. Add your `myshopify.com` address too if customers use it. Set your store's colors in Settings > Appearance.

## Busy season costs the same

Dinghy Cloud doesn't count conversations or contacts. December with three times the chats costs the same as a quiet February. For the days you close, there are [holiday messages](/templates/holiday-messages) for the chat and your email. [What other tools cost](/compare/).

## When Dinghy isn't the right fit

- You want order lookups, product cards or cart details in the chat. Dinghy shows the pages a customer looked at, and facts your page sends with `Dinghy.setContext()`, like a cart total. Your store has to supply those details. If you want the orders inside the inbox, look at [Gorgias](/compare/gorgias), which pulls Shopify orders into each conversation.
- You want a ready-made abandoned-cart integration. Dinghy can show a [proactive message](/blog/proactive-live-chat) on a store page, or send one when your backend reports an event. It doesn't read your cart on its own.
- You want Instagram, WhatsApp or your support email in the same inbox. Dinghy is website chat, plus email replies to visitors who left.
- You want a ready-made bot that answers "where's my order?" at 3 a.m. with no setup. Dinghy has no AI of its own. If you build or run your own bot, it can answer through MCP or the API, and by default its replies wait as drafts for you. See [Live chat for AI agents](/for/ai-agents).
- You can't reply for hours at a time. Use a contact form.

## Get started

[Start on Dinghy Cloud](https://app.dinghy.chat/signup?plan=cloud) for $9 a month, or [host it yourself](/docs/self-hosting) for free. Then follow the [Shopify guide](/guides/shopify) or the [WordPress guide](/guides/wordpress).
