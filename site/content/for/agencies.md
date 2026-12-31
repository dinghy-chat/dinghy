---
title: Live chat for agencies and freelancers | Dinghy
nav: Agencies
description: Live chat for client sites: one Dinghy workspace per client, one login for all of them. From $9 a month per client on Dinghy Cloud.
date: 2026-11-09
updated: 2026-12-31
order: 4
card: Manage client sites with separate inboxes and plan the handoff.
share: Live chat for agencies
---

# Live chat for agencies and freelancers

On the $9 [Cloud plan](/pricing), three clients with one workspace each cost **3 × $9 = $27 a month**. Each workspace has its own subscription and room for up to 5 people. You can switch between all three with one login.

## Who owns what

| Arrangement | Who pays | When the contract ends |
|---|---|---|
| Your agency creates and owns the workspace | The agency pays from $9 a month and can include chat in its care plan. | Make the client an owner before you leave, or [export to their server](#handing-a-client-off). |
| The client creates the workspace and invites you as an admin | The client pays from $9 a month directly. | The client keeps the workspace and can remove your access. |

**Branding**. Each client can have their own logo, colors, button and greeting. The widget keeps the [Live chat by Dinghy link](/docs/add-to-your-site#change-how-it-looks) under the message box.

Members answer, assign, close and block. Admins can also change settings and invite members. Owners can also invite admins, change roles and download exports. The full table is in the [operator guide](/docs/operator-guide#set-up-your-team).

## One workspace per client

A workspace has its own inbox, team, widget tag, allowed sites and signing secret. Each team can open the workspaces it belongs to.

1. Have the chosen owner sign up on Dinghy Cloud and create the client's workspace.
2. If the agency owns the next workspace too, open the workspace menu at the top of the sidebar and select Create a workspace. Each one has its own subscription. The 14-day free trial covers only the first workspace of a new account.
3. Paste each workspace's tag on that client's site, from Settings > Install, and add the client's domain under Allowed sites on the same page.
4. Set the client's colors, chat button and words in Settings > Appearance, with no code, and their logo in Settings > Workspace.

To use [Claude Code or Cursor](/docs/agents#set-up-the-chat-on-a-site), connect the agent to the client's workspace with Full access. It can add the tag, allow the site, set colors and check the install. Upload the logo yourself in Settings > Workspace.

Send a test message from each site. Use the workspace menu to check that each message reaches only that client's inbox.

## Self-hosting for clients

Dinghy is open source. Its license lets you host it for other people with no agreement and no fee, as long as the cloud billing features stay off. Every product feature is in the self-hosted version. If you change the server code, the AGPL says you have to offer the changed source to the people who use it.

A self-hosted install starts with one workspace. The setup command creates it and runs once, and Create a workspace in the menu is a Dinghy Cloud feature. Each query filters by workspace. Postgres row-level security adds a second check. And the import command can add a workspace exported from another Dinghy server. You can't create a second workspace from the self-hosted app.

For now, use one self-hosted install per client. We measured the install on a 2 vCPU, 4 GB server, and the numbers are on the [measurements page](/docs/measurements). We haven't tested lots of workspaces on one server. The [self-hosting guide](/docs/self-hosting) covers the install, backups and upgrades.

## Handing a client off

If a client moves to their own server later, the owner downloads an export from Settings > Workspace. It has the conversations, contacts, outbound messages, team, settings and chat attachments, and it imports into a self-hosted Dinghy. The public key and allowed sites don't change, so the only thing that changes in the tag is the script address. Steps are in [Moving a workspace](/docs/self-hosting#moving-a-workspace).

If you need more than 50 teammates or 100 GB of storage on Cloud, [contact us](mailto:hello@dinghy.chat).

## When Dinghy isn't the right fit

- You want one bill for all your clients. On Dinghy Cloud, each workspace is its own subscription.
- You want to resell chat under your own brand to many clients from one self-hosted server. The self-hosted version can't create extra workspaces from the app.
- A client wants a full email inbox, WhatsApp and social messages next to the chat. With Dinghy, they can forward support email to the inbox, and [replies can come from the client's own domain](/docs/operator-guide#sender-address). Dinghy has no WhatsApp or social messages. [Front](/compare/front) puts email, SMS and social in one inbox.
- A client wants a ready-made AI agent trained on their help center. Dinghy has no AI of its own, but the client's own bot can answer through MCP or the API. See [Live chat for AI agents](/for/ai-agents).

## Get started

[Start on Dinghy Cloud](https://app.dinghy.chat/signup?plan=cloud) at $9 a month per client workspace, or [host it yourself](/docs/self-hosting) for free.
