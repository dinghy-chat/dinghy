---
title: Papercups alternatives for self-hosted live chat | Dinghy
nav: Papercups alternatives
description: Papercups is in maintenance mode. Compare two maintained options for your site: Chatwoot and Dinghy.
date: 2026-11-09
updated: 2026-12-12
priceChecked: 2026-11-22
order: 11
card: Two maintained options for your site
stat: Maintenance mode
share: What to use after Papercups
---

# Papercups is in maintenance mode. What to use now

If your Papercups installation still works, you can keep running the MIT-licensed code. Decide who will maintain it and keep a PostgreSQL backup before you move.

If you switch, export the archived conversations you need separately. The [Dinghy import](/switch/papercups) can bring contacts, labels and conversations the API still exposes. Check a conversation with notes and files before you turn off the old server.

## Where Papercups stands today

The [Papercups README](https://github.com/papercups-io/papercups) says it is in maintenance mode. You can still run a copy under the MIT license. If you rely on it for customer support, check the project’s recent activity and decide who will maintain your install.

## Which one fits

Choose Chatwoot if you want email, WhatsApp and website chat in one inbox. For website chat alone, compare Dinghy’s shared inbox and the server setup below. Check any Slack or Mattermost workflow separately before you move.

## What it costs now

| | Dinghy | Chatwoot | Papercups |
|---|---|---|---|
| Self-hosted | Free, AGPL 3.0, widget MIT | Free, MIT, with an `enterprise/` folder under its own license | Free, MIT, in maintenance mode |
| Hosted, 1 person | $9 a month | $0 on Hacker, or $19 on Startups | No current plan verified |
| Hosted, 3 people | $9 a month | $57 a month on Startups | No current plan verified |
| Hosted, 5 people | $9 a month | $95 a month on Startups | No current plan verified |

Chatwoot prices are from [Chatwoot’s pricing page](https://www.chatwoot.com/pricing/). The free Hacker plan has 2 agents, 500 conversations a month, live chat only, and 30 days of history. [All the prices side by side](/compare/).

## Chatwoot

Chatwoot is open source. Live chat, email, WhatsApp, Facebook and more in one inbox, plus a help center, automation rules and an AI assistant on paid plans. Its self-hosting docs ask for at least 4 GB of memory and recommend 4 CPU cores. It runs a Rails app, Sidekiq workers, Postgres and Redis.

There's a longer [Dinghy vs Chatwoot](/compare/chatwoot) page.

## Dinghy

Dinghy is a small open-source live chat I built. A widget on your site, a shared inbox for your team, push alerts on your phone. If visitors leave an email address, Dinghy can email them unread replies. You can also forward support email to the inbox. There's no built-in bot and no Slack replies. But webhooks can tell another app about new messages, and your own AI agent can draft replies through MCP or the API.

To self-host it, you run one install script on a small Linux server. We ran the full install on a 2 vCPU, 4 GB Hetzner CX23 with 5,000 open chat connections, and it peaked at 539 MB of memory. Details are in the [measurements](/docs/measurements). Dinghy Cloud is $9 a month for up to 5 people.

## Moving off Papercups

Import the conversations your Papercups instance can still provide in **Settings > Import**. [Switch from Papercups to Dinghy](/switch/papercups).

For more options, see [open-source live chat in 2026](/compare/open-source).
