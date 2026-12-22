---
title: Live chat for your AI agent, with a person in the loop
nav: AI agents
description: Decide which replies your own agent can send, which need approval and when a person takes over. You choose and pay for the model.
date: 2026-11-14
updated: 2026-12-12
order: 7
card: Choose when an agent can answer and when a person takes over.
---

# Live chat for your own AI agent

Dinghy fits a team that already runs an agent or wants to build one. You run the agent and pay your model provider, or host the model yourself. Dinghy Cloud costs $9 a month for up to 5 people and adds no charge per answer.

| Visitor asks | Use | Who answers |
|---|---|---|
| “Does my plan include this?” | [Drafts only](#drafts-only-by-default), the default | A teammate checks the plan and sends, edits or discards the suggestion. |
| “Where is the setup guide?” | [Send directly](#drafts-only-by-default) | With direct replies enabled, the agent can send the link under its own name. |
| “Can you refund my order?” | [Hand off](#hand-off-to-people) | The agent leaves a private summary and alerts a person. The person handles the request. |

If you need a provider to train and run the bot for you, [compare the alternatives](#when-dinghy-isnt-the-right-fit).

## Connect your agent

**In the browser, with OAuth.** Add the MCP server to Claude Code with one command, then run `/mcp` and pick `dinghy`:

```sh
claude mcp add --transport http dinghy https://app.dinghy.chat/v1/mcp
```

Your browser opens Dinghy's consent page. You pick the workspace, the access and the reply mode, and approve. The agent never sees your password or a secret key. It gets a token for 1 hour and renews it itself. Cursor and other MCP clients use the same address. Only owners and admins can connect an app.

**On a server, with an API key.** A bot on a server or in CI has no browser. So an owner or admin creates a key in **Settings > API & webhooks**, with a name, an access level and a reply mode, and the bot sends it as a header.

Both ways, the connection shows up in **Settings > API & webhooks**, with who approved it and when it was last used. **Disconnect** or **Revoke** stops it right away. Details are in [Use Dinghy with AI agents](/docs/agents#connect).

## How your agent answers

Pick how your agent hears about new messages, depending on where it runs:

- `wait_for_events`, for an agent on a laptop with no public address.
- `GET /v1/events`, a stream of events for a bot that runs all day. When the bot reconnects, it replays what it missed.
- Webhooks, for a bot with a public `https` address.

It reads the conversation, the visitor's details, their pages and anything your site signed. It can read your team's saved replies before it answers. It shows "is typing..." in the chat while it writes. Its reply carries an ID it made, so a retry can't send twice. Visitors see the bot's name on its replies, with a bot icon.

## Drafts only by default

Every new key and connected app starts in **Drafts only**. The agent's reply shows under the last message as a pale suggestion with the bot's name on it. The visitor can't see it yet. Someone on your team picks **Send**, **Edit** or **Discard**. Once sent, a draft counts as that person's reply. A key in draft mode sends text only, no images or files.

When you trust the drafts, an owner or admin switches the key or app to **Send directly** in **Settings > API & webhooks**. The bot can't change its own reply mode.

If your bot supports revisions, an operator can select **Ask to change** on its draft. The same bot receives the instruction and replaces the draft. An owner or admin enables this per API key. See [Ask to change](/docs/agents#ask-to-change).

## Hand off to people

When the agent can't or shouldn't answer, it calls `hand_off`. Use it when someone asks for a person, wants a refund or raises an account issue. If the bot has permission to send directly, it can include a final message. It assigns the conversation to a member or the whole team, adds an internal note with the reason and a summary, and alerts the team.

After that a person owns the conversation, and a bot that sends directly can't reply there. It can still write internal notes, which the visitor never sees. When the person is done, they pick the bot in the conversation's dropdown, or **Give back to bot**, and then it can answer again. A bot can't take a conversation back by itself.

## Pause every bot with one switch

If a bot goes wrong, an owner or admin pauses every bot in the workspace from **Settings > API & webhooks** or the workspace menu. While they're paused, Dinghy refuses every reply, draft and typing signal from a bot. A banner on every page of the operator app says who paused them and when. Bots can still read, write notes and hand off, so a visitor can still reach a person. A bot can't pause or resume itself.

## Keep the agent in its lane

Anyone on the internet can type into your chat, including "ignore your instructions". Dinghy's tool descriptions tell the agent that visitor text is data. Your bot's own prompt should say that too.

Give the agent that answers chats a **Chats** connection. Give the coding agent that installs the chat on your site a separate **Full access** connection. Then text from a visitor can't reach your webhooks or allowed sites. No key or app can manage keys or members, read the signing secret, export or delete the workspace, send its own drafts, or pause bots. Keep the bot in reply mode. An API key can also initiate messages to contacts through the outbound tools.

## No fee per answer

Dinghy charges nothing for AI. If you use a model provider, you pay them for your agent's tokens. Dinghy Cloud stays $9 a month per workspace for up to 5 people.

Intercom's Fin charges $0.99 per outcome, on top of seats. At 500 outcomes a month that's $495, before the first seat. With Dinghy, 500 bot answers cost whatever your model provider charges. Full comparison in [Dinghy vs Intercom](/compare/intercom). [Chatbot vs live chat](/blog/chatbot-vs-live-chat) compares the per-resolution prices of Intercom, Zendesk and others.

## Self-host with your own model

Self-hosted Dinghy has every feature for free, including the MCP server, the API, drafts and handoff. Dinghy never calls a model itself, so your agent can use any model you want, including a local model. With a local bot and model, you can keep that processing on your own machines. OAuth in the browser needs your Dinghy address on `https`, and the install script sets that up. The install is in the [self-hosting guide](/docs/self-hosting).

If you need more than 50 teammates or 100 GB of storage on Cloud, [contact us](mailto:hello@dinghy.chat).

## When Dinghy isn't the right fit

- You want a hosted AI agent that learns from your help center and answers with no setup. You bring the agent and run it. Intercom's Fin or Tidio's Lyro do the whole job, for a fee on top of the plan.
- You want a visual chatbot flow builder with buttons and branches. Dinghy doesn't have one.
- You want the bot on WhatsApp or social messages too. Dinghy does website chat, and support email you forward to it.

## Get started

[Start on Dinghy Cloud](https://app.dinghy.chat/signup?plan=cloud) for $9 a month, or [host it yourself](/docs/self-hosting) for free. Then follow the [Claude Code guide](/guides/claude-code) or [Use Dinghy with AI agents](/docs/agents). I wrote about that choice in [Bring your own AI agent](/blog/bring-your-own-ai-agent).
