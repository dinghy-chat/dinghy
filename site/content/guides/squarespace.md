---
title: How to add live chat to a Squarespace site | Dinghy
nav: Squarespace
description: Add the Dinghy live chat to Squarespace by pasting one tag in the footer field of Code Injection. Works on the Core, Plus and Advanced plans.
date: 2026-11-09
updated: 2026-12-12
order: 6
card: Code Injection requires Core, Plus, Advanced or an eligible older plan.
logo: squarespace
---

# Add live chat to Squarespace

**Can you see Code Injection?** Open **Pages > Website tools > Code injection**.

Squarespace includes [Code Injection](https://support.squarespace.com/hc/en-us/articles/205815908-Customize-parts-of-your-site-with-code-injection) on Core, Plus and Advanced and some older billing plans. If you don't see the panel, your plan doesn't have it.

If you already pasted the tag but see no chat in the editor, [test the published site](#check-that-it-works).

## Get your tag

It's in the Dinghy operator app, under Settings > Install:

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

## Add your site to Allowed sites

In Dinghy, open Settings > Install and add your domain under Allowed sites, like `https://www.example.com`. If people also visit your built-in `squarespace.com` address, add `https://your-site.squarespace.com` too.

## Paste the tag

1. In Squarespace, open the Pages panel, then Website tools, then Code injection.
2. Paste the tag in the Footer field.
3. Click Save.

## Check that it works

Open your live site in a private window, click the chat button and send a test message. It shows up in your Dinghy inbox.

Squarespace can turn off scripts in the editor preview, and it shows a banner when it does. That only changes what you see while logged in. Visitors still get the chat.

No button? Open the browser's developer console. If `loader.js` failed, the address in the tag is wrong or a Content Security Policy blocks it. If the button shows but every message says "Not sent", add the exact address you're on to Allowed sites, `www` included. [Troubleshooting](/docs/troubleshooting#the-chat-widget) has more.

## Things to know

- The chat won't show on checkout pages. Squarespace doesn't allow code there.
- Squarespace support won't help with custom code. If something looks off, ask us at `hello@dinghy.chat`.

## Next

- Change colors, the chat button and the words in Settings > Appearance. No code. The tag's `data-primary` and `data-accent` win over the setting. See [Add the chat to your site](/docs/add-to-your-site#change-how-it-looks).
- To open the chat from your own button, use `data-launcher="hidden"` and `Dinghy.open()`. See [Control it from your page](/docs/add-to-your-site#control-it-from-your-page).
