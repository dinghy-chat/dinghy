---
title: How to add live chat to a Webflow site | Dinghy
nav: Webflow
description: Add the Dinghy live chat to Webflow by pasting one tag in your site's footer code, then publish.
date: 2026-11-08
updated: 2026-12-12
order: 3
card: Requires an active Site plan or a Core, Growth, Agency or Freelancer Workspace plan.
logo: webflow
---

# Add live chat to Webflow

Webflow requires an active Site plan or a Core, Growth, Agency or Freelancer Workspace plan for [custom code](https://help.webflow.com/hc/en-us/articles/33961357265299-Custom-code-in-head-and-body-tags).

## Get your tag

It's in the Dinghy operator app, under Settings > Install:

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

## Add your site to Allowed sites

In **Settings > Install**, add each address you plan to publish under **Allowed sites**. Put one address on each line.

- **Staging**. Add `https://your-site.webflow.io` to test before launch.
- **Live site**. Add the address visitors use, such as `https://www.example.com`.

## Paste the tag

1. In Webflow, open your site's settings.
2. Go to the Custom code tab.
3. Paste the tag in the Footer code box. Webflow puts that code before `</body>` on every page.
4. Save.
5. Publish the site.

## Check that it works

Open the published staging page in a private window. The Designer preview skips custom code. Send “Staging test” and check your Dinghy inbox. After you publish to the live domain, repeat the test there with “Live test”.

No button? Check you published after saving, then open the browser's developer console. If `loader.js` failed, the address in the tag is wrong or a Content Security Policy blocks it. If the button shows but every message says "Not sent", add the exact address you're on to Allowed sites, `www` included.

## Open the chat from your own button

Add `data-launcher="hidden"` to the tag to hide Dinghy's button. Then link your button to `#chat` and add this script in the Footer code, after the tag:

```html
<script>
  document.addEventListener("click", (e) => {
    if (!e.target.closest('a[href="#chat"]')) return;
    e.preventDefault();
    // Before the chat's script has loaded, the call waits in its queue.
    if (window.Dinghy?.open) Dinghy.open();
    else (window.Dinghy ??= { q: [] }).q?.push(["open"]);
  });
</script>
```

See [Add the chat to your site](/docs/add-to-your-site#control-it-from-your-page) for `Dinghy.open()`.
