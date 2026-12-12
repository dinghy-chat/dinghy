---
title: Install guides: add live chat to your website | Dinghy
nav: All guides
description: Choose your site builder or framework, ask a coding agent to install the chat, or show your team which signed-in user is asking.
date: 2026-11-08
updated: 2026-12-12
order: 0
---

# Add live chat to your website

[Get your workspace tag](#before-you-start) and [allow your site](#add-your-site-to-allowed-sites). Choose [a site builder](#site-builders-and-stores), [a framework or HTML](#frameworks-and-html), [agent setup](#agent-setup) or [signed-in users](#signed-in-users).

## Pick your platform

### Site builders and stores

<!-- pages 1-8 -->

### Frameworks and HTML

<!-- pages 9-12 -->

For a site without a framework, use [Any website](/guides/html). The [widget reference](/docs/add-to-your-site) covers colors, custom buttons and events.

## Agent setup

Give a coding agent access to the site repository to install the tag. Use a separate connection for answering chats.

<!-- pages 13-19 -->

## Signed-in users

If your app has logins, your team can see who's chatting and the chat follows each user across devices. Each example uses the Next.js App Router and needs a server route to sign tokens.

<!-- pages 20-99 -->

## Before you start

If you [self-host](/docs/self-hosting), the installer prints the tag at the end. It's also in the operator app under Settings > Install, and that's where it is on Dinghy Cloud too.

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

The `data-key` is public. It only names your workspace, so it's safe in your page source and in git.

## Add your site to Allowed sites

In Settings > Install, add your site's address under Allowed sites, like `https://www.example.com`. The chat only works on sites on that list. Anywhere else the button still shows, but messages don't send. And `https://example.com` and `https://www.example.com` are two different sites, so add both if people use both.
