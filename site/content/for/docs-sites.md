---
title: Live chat for developer tools and docs sites | Dinghy
nav: Docs and dev tools
description: Open-source live chat for dev tools, open-source projects and docs sites. Self-host it, a script under 4 KB, and it runs under a strict CSP.
date: 2026-11-09
updated: 2026-12-12
order: 5
card: Turn a reader’s question into a fix for the page they were reading.
share: Live chat for docs sites
---

# Live chat for developer tools and docs sites

A reader on `/docs/install` asks, “Where do I put the script if every page uses the same layout?”

The inbox shows the page title and path with the chat. [Page history](/docs/add-to-your-site#what-operators-see-about-a-visitor) leaves out query strings and fragments. If a reader has several examples on one page, ask which one they followed.

> Put the tag just before `</body>` in your shared layout. Open two pages and check that each has one chat button.

Add that reply next to the script in the installation guide. The next reader can check the result without asking.

## Why it fits a docs site

**What loads.** The loader is under 4 KB and downloads asynchronously. The full chat loads when a reader opens it or comes back to a chat. The full chat also loads if your site identifies the reader or they have an outbound message waiting.

**It doesn't fight your theme.** The widget renders in its own Shadow DOM. The widget keeps its styles separate from your docs theme. Pick your colors, the chat button and a light, dark or automatic theme in Settings > Appearance, or set `data-primary` and `data-accent` on the tag. `data-mascot="false"` hides the little boat.

**It works under a strict CSP.** Allow your Dinghy address in three directives:

```text
script-src https://chat.example.com;
connect-src https://chat.example.com;
img-src https://chat.example.com;
```

No `unsafe-inline` needed. If you serve images and files from a separate origin, see [the CSP section](/docs/add-to-your-site#if-your-site-has-a-content-security-policy).

**It's open source.** The server uses the AGPL and the widget uses the MIT license. [Read the code on GitHub](https://github.com/dinghy-chat/dinghy).

## Add it to your docs

Paste the tag before `</body>` on every page. Most docs generators have a spot for that, like a custom footer or a theme override. Then add the docs site's address under Allowed sites in Settings > Install. `https://docs.example.com` and `https://example.com` are two different sites, so list every one the chat runs on.

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

If your product has accounts, your server can sign a token so the chat knows which user is asking. Steps are in [Show who is chatting](/docs/add-to-your-site#show-who-is-chatting).

## Host it yourself

Self-hosting is free. You don't need a third-party account or an API key. Dinghy has no license check. New installs share [daily usage reports](/docs/self-hosting#usage-reports) by default. You can turn them off at setup or later. It's one Docker image with Postgres and Valkey. One install script on a fresh Linux server sets up Docker, HTTPS and your login. Commands, backups and upgrades are in the [self-hosting guide](/docs/self-hosting).

Every install has an HTTP API with an OpenAPI description at `/v1/openapi.json`, webhooks for chat and campaign events, and an MCP server at `/v1/mcp`. The widget is on npm too, as `@dinghy-chat/widget`. See [the API page](/docs/api) and [Use Dinghy with AI agents](/docs/agents).

Or skip the server and use Dinghy Cloud, $9 a month for up to 5 people. A workspace exports to one file that imports into a self-hosted Dinghy, so you can move later.

## When Dinghy isn't the right fit

- Your questions are better answered in public. If the same question comes up a hundred times, GitHub Discussions or a forum leaves an answer the next person can find. A chat leaves it in one inbox.
- Nobody on the project can watch the inbox. If nobody checks the inbox, use an issue tracker.
- You want a hosted AI agent that reads your docs and answers with no setup. Dinghy has no AI of its own. You can connect your own bot through MCP or the API, and by default its replies wait as drafts for a person. See [Live chat for AI agents](/for/ai-agents). [Chatbot vs live chat](/blog/chatbot-vs-live-chat) explains when a bot helps and what it costs per answer.
- You want a community chat where users talk to each other. Dinghy is one visitor talking to your team.

## Get started

[Start on Dinghy Cloud](https://app.dinghy.chat/signup?plan=cloud), free for 14 days and then $9 a month, or [host it yourself](/docs/self-hosting) for free. More on the stack and the license in [Open-source live chat](/open-source-live-chat).
