---
title: How to add live chat to a Shopify store | Dinghy
nav: Shopify
description: Add the Dinghy live chat to your Shopify store by pasting one tag in theme.liquid. There's no app to install.
date: 2026-11-08
updated: 2026-12-12
order: 2
card: Edit theme.liquid for the storefront. Buy a paid theme before editing it.
logo: shopify
---

# Add live chat to Shopify

The tag runs on storefront pages that use `theme.liquid`. **Shopify checkout uses a separate layout**, so the chat won't appear there.

## Things to know

- If you switch themes later, paste the tag into the new theme's `theme.liquid` too.
- A theme update can drop code edits that clash with the new version. After an update, check the chat's still there.
- Shopify requires you to [purchase a paid theme before editing its code](https://help.shopify.com/en/manual/online-store/themes/customizing-themes/edit-code/edit-theme-code).

## Get your tag

It's in the Dinghy operator app, under Settings > Install:

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

## Add your store to Allowed sites

In Dinghy, open Settings > Install and add your store's address under Allowed sites, like `https://shop.example.com`. If customers also reach you at your `myshopify.com` address, add `https://your-store.myshopify.com` too. The chat only works on sites on the list. Anywhere else the button still shows, but messages don't send.

## Paste the tag in your theme

1. In your Shopify admin, go to Online Store.
2. Next to your current theme, click the three dots and pick Duplicate. That's your backup.
3. Click the three dots again and pick Edit code.
4. In the Layout folder, open `theme.liquid`.
5. Paste your tag before `</body>`.
6. Click Save.

```liquid
    <script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
  </body>
</html>
```

## Check that it works

Open your store in a private window. The chat button should be in the corner. Send a test message and it shows up in your Dinghy inbox.

Reply from Dinghy. Check that the reply appears on the product page without a reload.

## Make it fit your store

Set your colors, the chat button and the words in Settings > Appearance. No code. Colors on the tag, like `data-primary="#1a1a2e"`, win over the setting. [Add the chat to your site](/docs/add-to-your-site#change-how-it-looks) lists every option.
