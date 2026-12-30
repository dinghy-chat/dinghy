# Dinghy docs

Install the chat on a website, reply to your first visitor or run Dinghy on your own server.

## Start here

- [Add the chat to your site](add-to-your-site.md#add-the-tag). Copy the tag from **Settings > Install**, or [pick a guide for your platform](https://dinghy.chat/guides/).
- [Answer your first chat](operator-guide.md#answer-a-chat). Send a test message as a visitor and reply from the inbox.
- [Set up Dinghy Chat on iPhone or Android](operator-guide.md#phone-notifications). Download the app, sign in and test alerts.
- [Run the server](self-hosting.md#what-you-need). Check the requirements, then choose the installer or the manual steps.

If something goes wrong, [find the symptom](troubleshooting.md) or [contact Support](https://dinghy.chat/support).

## Use Dinghy

- [Widget guide](add-to-your-site.md) covers appearance, custom buttons and signed-in visitors.
- [Help center](help-center.md) covers your public help articles, your own domain, and moving from Crisp, Intercom or Zendesk without losing links.
- [Operator guide](operator-guide.md) covers replies, alerts, teammates and settings.
- [What's new](https://dinghy.chat/changelog/) lists the updates you can also read in the operator app's sidebar.

## Run the server

- [Self-hosting](self-hosting.md) has the install, the settings, running behind your own proxy, backups, restore, upgrades and going back.
- [Replies by email](replies-by-email.md) lets visitors answer from their mail app, and brings your support email into the inbox.
- [Runbooks](runbooks.md) say what to do when the disk is full, a service is down, mail fails or a release breaks.
- [Coolify and Dokploy](deploy-coolify-dokploy.md) has the steps for those platforms, tested on both.
- [Measurements](measurements.md) has what one small server can do, and what we have not measured.
- [Phone push check](phone-push-check.md) tests alerts on real phones.
- [Changelog](../CHANGELOG.md) says what changed in each release, and what you must do.

## Build on it

- [Use Dinghy with AI agents](agents.md) connects Claude Code or your own bot with OAuth or an API key, and explains drafts, handoff and safety.
- [Outbound messages](outbound-messages.md) sends a visitor a message from your server or an agent before any chat, with recipes.
- [Campaigns](campaigns.md) sends outbound messages by a rule: who, when, what and how often, written in the operator app or kept in your code, with results and recipes.
- [Architecture](architecture.md) explains how the processes, tenant isolation, messages, live signals and jobs fit together.
- [API](api.md) describes the HTTP API, and links its OpenAPI document at `/v1/openapi.json`.
- [MCP server](mcp.md) lists the tools for AI agents, the OAuth routes and the routes for bots.
- [Webhooks](webhooks.md) has the events Dinghy sends to your server, how to check their signature, and the event stream.
