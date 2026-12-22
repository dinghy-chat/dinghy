---
title: A lightweight self-hosted Chatwoot alternative | Dinghy
nav: Dinghy vs Chatwoot
description: Compare Dinghy and Chatwoot for self-hosted website chat. See what each runs, which channels it supports, and how to try Dinghy.
date: 2026-11-08
updated: 2026-12-22
priceChecked: 2026-11-22
order: 6
card: Website chat, self-hosting and other support channels
stat: $19/agent
versus: Chatwoot
verdict: Chatwoot brings email, WhatsApp and website chat into one inbox. Dinghy handles website chat and forwarded support email. It runs as one app with Postgres and Valkey.
prices: 1 person = $0 | 3 people = $57 | 5 people = $95
---

# A lightweight self-hosted Chatwoot alternative

## Pick Dinghy if

- You only answer website chat, and follow up by email.
- You want every feature when you host it yourself.
- You want one install script and few parts to run.
- You want hosted chat for 3 to 5 people at $9 a month.

## Pick Chatwoot if

- The same people answer email, WhatsApp, Facebook or Telegram.
- You need a public help center, or automation rules you build yourself.
- You want a built-in AI assistant.
- You are 1 or 2 people, and 500 conversations a month is enough. Its Hacker plan is free.

## Worth knowing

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
| Free plan | No | Hacker, $0 for 2 agents, 500 conversations a month, 30 days of history |
| 3 people | $9 a month | $57 a month on Startups |
| 5 people | $9 a month | $95 a month on Startups |
| On a phone | [iPhone](https://apps.apple.com/app/id6836451908), [Android](https://play.google.com/store/apps/details?id=chat.dinghy.operator) or the [web app with alerts](/docs/operator-guide#phone-notifications) | Native mobile apps |
| Channels | Website chat and forwarded support email | Website chat, email, WhatsApp and more |
| AI | None built in. Your own agent connects through MCP or the API, and its replies wait as drafts | Captain, its AI assistant |

See [Chatwoot’s pricing page](https://www.chatwoot.com/pricing/) or [all prices side by side](/compare/).

## What Chatwoot does that Dinghy doesn't

- Lots of channels in one inbox: WhatsApp, Facebook, Telegram, and email sent from your own address. Dinghy takes forwarded email and answers from its own address.
- A public help center. Dinghy's help articles show in the chat only.
- Custom automation rules. Dinghy can assign conversations in turn, label them by page and alert you about long waits.
- Captain, a built-in AI assistant.

## What Dinghy does differently

You get a shared inbox with saved replies, labels and [campaigns](/blog/proactive-live-chat), even when you self-host. If you want AI to help with replies, [connect your own agent](/blog/bring-your-own-ai-agent). It starts by drafting replies for your team.

## Moving over

Import your Chatwoot history in **Settings > Import**. [Switch from Chatwoot to Dinghy](/switch/chatwoot).

Keep the previous widget tag handy so you can restore it if necessary.
