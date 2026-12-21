---
title: A lightweight self-hosted Chatwoot alternative | Dinghy
nav: Dinghy vs Chatwoot
description: Compare Dinghy and Chatwoot for self-hosted website chat. See what each runs, which channels it supports, and how to try Dinghy.
date: 2026-11-08
updated: 2026-12-21
priceChecked: 2026-11-22
order: 6
card: Website chat, self-hosting and other support channels
stat: $19/agent
---

# A lightweight self-hosted Chatwoot alternative

**Do you need other channels?** If the same people answer email, WhatsApp and website chat in one inbox, look at Chatwoot. If they only answer website chat and follow up by email, Dinghy can handle both steps.

## Which one fits

Both can run on a 4 GB server. The figures below describe different workloads. We [tested Dinghy](/blog/one-small-server) with 5,000 open connections. Chatwoot publishes deployment requirements. We did not run the same test on Chatwoot.

## Self-hosting

| | Dinghy | Chatwoot |
|---|---|---|
| What runs | One Node app, Postgres, Valkey | Rails app, Sidekiq workers, Postgres, Redis |
| Server size | Ran on 2 vCPUs and 4 GB in our load test, peak 539 MB | 4 GB minimum, 4 cores recommended in its docs |
| Install | One script on a fresh Linux server | Docker, Linux script, Kubernetes and more |
| License | AGPL 3.0, widget MIT, cloud billing in `ee/` under a source-available license | MIT, with an `enterprise/` folder under its own license |
| Paid features when self-hosted | None | Some |

Chatwoot publishes its [server requirements](https://www.chatwoot.com/docs/self-hosted/deployment/requirements/) and [license](https://github.com/chatwoot/chatwoot/blob/develop/LICENSE). See [Dinghy's measurements](/docs/measurements) for the workload, timings and test limits.

## Hosted plans

| | Dinghy Cloud | Chatwoot Cloud |
|---|---|---|
| Free plan | No | Hacker, 2 agents, 500 conversations a month, 30 days of history |
| 3 people | $9 a month | $57 a month on Startups |
| 5 people | $9 a month | $95 a month on Startups |
| On a phone | [iPhone](https://apps.apple.com/app/id6836451908), [Android](https://play.google.com/store/apps/details?id=chat.dinghy.operator) or the [web app with alerts](/docs/operator-guide#phone-notifications) | Native mobile apps |
| Channels | Website chat, and replies by email to visitors who left | Website chat, email, WhatsApp and more |
| AI | None built in. Your own agent connects through MCP or the API, and its replies wait as drafts | Captain, its AI assistant |

See [Chatwoot’s pricing page](https://www.chatwoot.com/pricing/) or [all prices side by side](/compare/).

## What Chatwoot does that Dinghy doesn't

- Lots of channels in one inbox: email, WhatsApp, Facebook, Telegram.
- A help center and automation rules.
- Captain, a built-in AI assistant.

## What Dinghy does differently

You get a shared inbox with saved replies, labels and [campaigns](/blog/proactive-live-chat), even when you self-host. If you want AI to help with replies, [connect your own agent](/blog/bring-your-own-ai-agent). It starts by drafting replies for your team.

## Moving over

Import your Chatwoot history in **Settings > Import**. [Switch from Chatwoot to Dinghy](/switch/chatwoot).

1. Set up Dinghy on a test page. Add that page's origin in **Settings > Install**.
2. Send a test message from the widget. Reply from the shared inbox and check the visitor receives it.
3. Add your production site's origin. Replace the Chatwoot widget tag with the Dinghy tag when your team is ready to switch.

Keep the previous widget tag handy so you can restore it if necessary.
