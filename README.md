# Dinghy

[![CI](https://github.com/dinghy-chat/dinghy/actions/workflows/ci.yml/badge.svg)](https://github.com/dinghy-chat/dinghy/actions/workflows/ci.yml)

A small open-source live support chat that you can run on one small server.

[Dinghy website](https://dinghy.chat/)

[![A customer sends a photo of a damaged parcel, the team sends the reply that Claude suggested, then the live visitors, analytics and campaigns](docs/media/demo.gif)](https://dinghy.chat/demo)

[Try the live demo](https://dinghy.chat/demo)

On a new Linux server:

```sh
git clone -b v0.113.0 https://github.com/dinghy-chat/dinghy.git
cd dinghy
sudo ./install.sh
```

New installations share [daily usage reports](docs/self-hosting.md#usage-reports) by default. Use `sudo ./install.sh --no-telemetry` to start with reports off. Upgrades preserve your choice.

The installer asks a few questions, installs Docker if it is missing, gets an HTTPS certificate and prints a sign-in link and the tag for your site. [The docs](docs/README.md) have the next steps.

Your team can answer chats and forwarded support email in one inbox. Share images and files, write help articles, and use saved replies, labels, notes with mentions, bulk actions and keyboard shortcuts. Dinghy also supports web push and email alerts, replies by email, automations, ratings, business hours, verified users, two-step sign-in, export and import. The widget supports five languages.

Answer chats on your phone with Dinghy Chat for [iPhone](https://apps.apple.com/app/id6836451908) or [Android](https://play.google.com/store/apps/details?id=chat.dinghy.operator). The [operator guide](docs/operator-guide.md#phone-notifications) explains how to sign in and set up alerts. On your own server, the apps need a mail server to sign in and get no push alerts. Browser notifications, Telegram and email alerts work there.

It can also write first. Campaigns send a message by themselves to the people you pick, on a match, a schedule, an event from your server or time on a page, with A/B tests and results. Your server can send one message to one person too, with the API or [`@dinghy-chat/sdk`](https://www.npmjs.com/package/@dinghy-chat/sdk). [Campaigns](docs/campaigns.md) and [Outbound messages](docs/outbound-messages.md) have the details.

An AI agent can install it on your site and answer chats through its MCP server, with OAuth in the browser, drafts that a person approves, and a handoff to your team. [Use Dinghy with AI agents](docs/agents.md) has the steps.

One Hetzner CX23 ran the full install with 5,000 open streams in under 600 MB. [The measurements](docs/measurements.md) have the numbers and their limits.

## Self-hosted or cloud

The code is the same. [Dinghy Cloud](https://dinghy.chat/pricing) costs $9 a month for up to 5 people, $19 for up to 15 and $39 for up to 50. A new account gets the first 14 days free, with no card.

|                      | Self-hosted    | Cloud                                                     |
| -------------------- | -------------- | --------------------------------------------------------- |
| Runs on              | Your server    | Ours                                                      |
| Updates and backups  | You run them   | We run them                                               |
| Third-party accounts | None needed    | None for you                                              |
| Your data            | On your server | Exports to a file that imports into a self-hosted install |

## Docs

- [Start here](docs/README.md)
- [Self-hosting](docs/self-hosting.md), including settings, backups, restore and upgrades
- [Add the chat to your website](docs/add-to-your-site.md)
- [Use the operator app](docs/operator-guide.md)
- [Outbound messages](docs/outbound-messages.md) and [Campaigns](docs/campaigns.md)
- [Use Dinghy with AI agents](docs/agents.md)
- [API](docs/api.md), [MCP server](docs/mcp.md) and [Webhooks](docs/webhooks.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Run on Coolify or Dokploy](docs/deploy-coolify-dokploy.md)
- [Changelog](CHANGELOG.md)
- [How releases work](RELEASING.md)
- [Security](SECURITY.md)

## Development

You need Bun, Node 24 and Docker.

```sh
bun install
bun run dev
```

That starts Postgres, Valkey and an S3-compatible store in Docker, and Dinghy at <http://localhost:3000>, with a test site for the widget at <http://localhost:3001>. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the checks, the code layout and the contributor license agreement. Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

Dinghy is open core. [`LICENSE-NOTICE.md`](LICENSE-NOTICE.md) explains the split.

- The server, the operator app and everything else outside the two folders below use the AGPL 3.0. See `LICENSE`.
- The widget (`packages/widget`) uses the MIT license, so any site can embed it. See `packages/widget/LICENSE`.
- `ee/` holds the billing, signup, plan limits and image retention that only Dinghy Cloud runs, under a source-available license. See `ee/LICENSE`. A self-hosted install has every product feature. The image ships `ee/`, and a self-hosted install never turns it on: the code stays inactive unless the cloud's settings are set, and the license allows running it that way.
