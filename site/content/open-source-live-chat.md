---
title: Open-source live chat you can host yourself | Dinghy
nav: Open-source live chat
description: Dinghy is an open-source live chat for your website. Run it free on one small server with one script, or we host it from $9 a month.
date: 2026-11-08
updated: 2026-12-30
order: 1
card: Free on your server, or from $9 on ours
---

# Open-source live chat you can host yourself

<span id="why-i-made-another-one">I wanted people to reach me from my website without setting up a separate help desk.</span> A visitor should be able to send a screenshot, close the tab and still get my answer. I built Dinghy around that conversation.

[See a sample conversation](/live-chat-widget#demo) · [Read the code on GitHub](https://github.com/dinghy-chat/dinghy) · [Install Dinghy](/docs/self-hosting)

One 4 GB server handled 5,000 open chats in [our test](#what-one-small-server-can-handle). You can run it for free or pay from $9 a month for [Dinghy Cloud](/pricing).

## The short version

- A chat button on your site, and a shared inbox where your team answers.
- The self-hosted server is AGPL 3.0 and the widget you embed is MIT. The cloud billing and signup code has a [separate source-available license](https://github.com/dinghy-chat/dinghy/blob/main/ee/LICENSE).
- One Docker image, plus Postgres and Valkey. The installer sets up all three.
- One install script on a fresh Linux server. It sets up Docker, HTTPS and your login.
- No license check. New installs share [daily usage reports](/docs/self-hosting#usage-reports) by default. You can turn them off at setup or later. You don't need a third-party account or an API key.
- An HTTP API, webhooks and an MCP server, so your own scripts and AI agents can work with it.
- We measured it on a 2 vCPU, 4 GB server. Numbers below.

You get the chat, a shared inbox with saved replies, notes and labels, [site and support analytics](/blog/live-chat-analytics-without-cookies), and [campaigns](/blog/proactive-live-chat) that can send a message before a visitor writes.

## Installing it

On a new Linux server, clone the repo at the latest release and run `sudo ./install.sh`. The script asks for your domain and email, installs Docker if it's missing, gets a real HTTPS certificate, sets up nightly backups if the server runs cron, and prints a sign-in link plus the tag for your site.

The [self-hosting guide](/docs/self-hosting) has the exact commands, the settings, backups, restores and upgrades.

Email and S3 storage are optional. Without a mail server Dinghy still works. It just can't send email to you or your visitors.

## What one small server can handle

We ran the full install on a Hetzner CX23, 2 shared vCPUs and 4 GB of memory. With 5,000 open chat connections, 20 messages a second and a large image upload every second, it peaked at 539 MB of memory, and no message failed. In an earlier run, the same size of server held 20,000 open connections in about 1 GB, without the background jobs or images.

Above about 50 messages a second inside one workspace, delivery starts to lag. We didn't test TLS on the server, or many workspaces at once. See the [measurements page](/docs/measurements) for the results and test limits. The [blog post](/blog/one-small-server) explains the test.

## Self-hosted or Dinghy Cloud

| | Self-hosted | Dinghy Cloud |
|---|---|---|
| Price | Free | Free for 14 days, then $9, $19 or $39 a month per workspace |
| Who runs it | You | Us |
| Updates and backups | You do | We do |
| Operators | As many as you want | Up to 5, 15 or 50 |
| Images and files | As much as your disk holds | 5, 25 or 100 GB, kept 12 months |
| Your data | On your server | Exports to a file that imports into a self-hosted install |

## What it doesn't do

Dinghy has no AI of its own and no channels like WhatsApp or Facebook. Your help articles show in the chat and on a public help center, on your own domain. You can forward support email to the inbox. If you need more than that, look at [Chatwoot](/compare/chatwoot). It's open source.

You can still bring your own AI agent. It connects through the MCP server or the API, and its replies wait as drafts for a person to send, unless you let it send directly. Self-host Dinghy, run the bot with a model on your own server, and no chat leaves your machines. See [Live chat for AI agents](/for/ai-agents).

## How it compares

- [Compare open-source live chat tools](/compare/open-source), including their licenses and server requirements
- [Dinghy vs Chatwoot](/compare/chatwoot), another self-hosted option
- [Dinghy vs Intercom](/compare/intercom)
- [Dinghy vs Crisp](/compare/crisp)
- [Live chat prices for 1, 3 and 5 people](/compare/)
