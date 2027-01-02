# Dinghy MCP server

An AI agent connects to Dinghy's MCP server at `POST /v1/mcp`, with OAuth or an [API key](api.md#api-keys). This page is the reference for its tools, the OAuth routes and the HTTP routes for bots. [Use Dinghy with AI agents](agents.md) has the setup steps.

## MCP

Dinghy is an [MCP](https://modelcontextprotocol.io) server, so an AI agent can install Dinghy on a site, and read and answer your conversations. It lives at `/v1/mcp`, over Streamable HTTP. It takes an [OAuth](#oauth) access token or an [API key](api.md#api-keys). The token's workspace is the one it works in, and its replies show the key's or the app's name.

To add it to Claude Code, with OAuth in the browser:

```sh
claude mcp add --transport http dinghy https://chat.example.com/v1/mcp
```

Or with an API key, for a server or CI:

```sh
claude mcp add --transport http dinghy https://chat.example.com/v1/mcp --header "Authorization: Bearer dk_..."
```

Another client that supports remote servers over HTTP takes the same address, and the same header for a key. Many read a JSON file such as this one:

```json
{
  "mcpServers": {
    "dinghy": {
      "type": "http",
      "url": "https://chat.example.com/v1/mcp",
      "headers": { "Authorization": "Bearer dk_..." }
    }
  }
}
```

Every key and connected app gets the Chats tools. A Full access one also gets the Full access tools. A Chats `tools/list` does not include the Full access tools, and calling one answers that there is no such tool.

| Tool | Level | What it does |
|---|---|---|
| `list_conversations` | Chats | Lists open or closed conversations, newest activity first. `label`, a label's ID, keeps only the conversations with it, as the list route's `label` does. Pass `nextCursor` back as `cursor` for the next page |
| `search_conversations` | Chats | Finds conversations by the visitor's name, email or user ID, or by message text |
| `get_conversation` | Chats | Reads a conversation: its messages, notes among them with `kind: "note"`, the handler, the visitor, `pageContext`, the pages, `replySeconds`, and in `unansweredOutboundMessages` the [outbound messages](outbound-messages.md) that reached the visitor and that they did not answer. `format: "markdown"` answers a short transcript with the assignee's name, `replySeconds` and those messages |
| `reply` | Chats | Replies in an open conversation, as the key's reply mode says: `status: "sent"` or `status: "drafted"`. Quote an earlier message with `replyToMessageId`. Pass the same `clientId` on a retry. With `changeRequestId` it answers an [Ask to change](#ask-to-change) with a new draft |
| `add_note` | Chats | Adds a note that only the team sees, in an open or closed conversation, even while a person handles it or bots are paused. `mentions` takes member IDs from `list_members`, and each gets an alert. Quote any earlier message with `replyToMessageId`. Pass the same `clientId` on a retry |
| `list_drafts` | Chats | Lists the drafts of keys in draft mode: `open`, `stale` or `all`, each with the `changeRequest` that waits on it |
| `hand_off` | Chats | Hands a conversation to people, with a reason, a summary and an optional last message to the visitor |
| `list_members` | Chats | Lists the members: `id`, `name`, `role` and whether they are `online`. The `id` is what `assign_conversation`, `hand_off` and the `mentions` of `add_note` take |
| `list_saved_replies` | Chats | Lists the team's saved replies: `shortcut` and `body`, to answer in the team's words |
| `search_help_articles` | Chats | Finds the published [help articles](api.md#help-articles) with a `query`, or lists them all without one: `id` and `title` |
| `get_help_article` | Chats | Reads a published help article by `articleId`, with its `body` in Markdown |
| `draft_help_article` | Chats | Saves a help article, or a translation with `translationOf`, as a draft. With the `articleId` of a draft, it replaces its words. Only an owner or admin can publish it, in Dinghy |
| `set_typing` | Chats | Shows the visitor that the bot is typing, for 6 seconds |
| `wait_for_events` | Chats | Waits up to 30 seconds for events from a cursor: new visitor messages, and the `draft.change_requested` of the key's own drafts, each with its `type`. With no cursor it answers the cursor for now, and no earlier events |
| `close_conversation` | Chats | Closes a conversation. Marked destructive |
| `reopen_conversation` | Chats | Reopens a closed conversation |
| `snooze_conversation`, `unsnooze_conversation` | Chats | Snoozes an open conversation until `until`, or with `until` null until the visitor writes, or ends its snooze |
| `assign_conversation` | Chats | Assigns a conversation to a member by operator ID, or clears it with `null` |
| `list_labels` | Chats | Lists the team's labels: `id`, `name` and `color`. A conversation's `labelIds` name them |
| `label_conversation`, `unlabel_conversation` | Chats | Puts one label on a conversation, or takes it off. A repeat changes nothing |
| `get_contact` | Chats | Reads a visitor, by `visitorId` or by `conversationId`, exactly one of them, with their local time, pages and other conversations, and in `sameEmail` the conversations of other visitors with the same email |
| `list_contacts`, `search_contacts` | Chats | Lists or finds the people who have a conversation. `list_contacts` with `hasChatted: false` adds those with none, and `filter` takes a [condition](outbound-messages.md#unless) |
| `upsert_contact` | Chats | Creates or updates a contact by your `userId`: `name`, `email` and `attributes`, which merge key by key. Marked destructive |
| `send_outbound_message` | Chats | Sends an [outbound message](api.md#outbound-messages-and-contacts) to one visitor, with the fields of the route. Pass the same `clientId` on a retry. Marked destructive |
| `cancel_outbound_message` | Chats | Cancels an outbound message that the visitor has not read, by `outboundMessageId`, or by `visitor` and `dedupeKey`. Marked destructive |
| `list_outbound_messages` | Chats | Lists outbound messages with their `status` and `statusReason`, by `visitorId`, `status`, `apiKeyId` or `campaignId` |
| `list_campaigns`, `get_campaign` | Chats | Lists the [campaigns](api.md#campaigns), with `status`, or reads one by `id` or `key`, with its definition and totals |
| `get_campaign_results` | Chats | A campaign's results per day and per variant, between `from` and `to` |
| `send_campaign` | Chats | Runs a live campaign for one person, by `id` or `key`, with `visitor`, `clientId` and `data`. Pass the same `clientId` on a retry. Marked destructive |
| `track_event` | Chats | Tracks a server event about a contact, with the fields of `POST /track` |
| `get_live_visitors` | Chats | Lists the tabs of the site open now |
| `get_analytics` | Chats | The Analytics page's numbers for 7, 30 or 90 days |
| `get_install_snippet` | Full access | The code that adds the widget for a framework, and where it goes |
| `list_allowed_sites`, `add_allowed_site` | Full access | Lists or adds the origins where the widget may load |
| `remove_allowed_site` | Full access | Stops the widget on an origin. Marked destructive |
| `verify_install` | Full access | Checks whether the widget loaded on a site, and names the next step |
| `get_identity_setup` | Full access | Server code that signs the identity token. Never the signing secret |
| `get_appearance`, `update_appearance` | Full access | Reads or changes the widget's look and words, not the logo. The change is marked destructive |
| `list_webhooks` | Full access | Lists the webhooks, with their events and who added them, never their secrets |
| `create_webhook` | Full access | Adds a webhook from `url` and `events`, and answers its signing secret, once. Marked destructive |
| `delete_webhook` | Full access | Deletes a webhook. Marked destructive |
| `test_webhook` | Full access | Sends a signed `webhook.test` now and answers what the webhook answered |
| `get_webhook_verification` | Full access | Signature-check code in TypeScript, Python or Go |
| `list_webhook_deliveries`, `replay_webhook_delivery` | Full access | Lists a webhook's last 20 deliveries, or sends one again |
| `send_test_message` | Full access | Sends a message as a test visitor |
| `delete_test_visitors` | Full access | Deletes every test visitor. Marked destructive |
| `upsert_campaign` | Full access | Creates a draft campaign from `definition`, or replaces the one with its key. The status stays. Marked destructive |
| `pause_campaign`, `resume_campaign` | Full access | Pauses a live campaign, or starts or resumes one, by `id` or `key`. The start is marked destructive |
| `end_campaign` | Full access | Ends a campaign for good, by `id` or `key`. Marked destructive |
| `delete_campaign` | Full access | Deletes a campaign that never sent a message, by `id` or `key`. Marked destructive |

Each tool says in its annotations whether it only reads, whether a retry is safe, and whether it deletes or ends something. A client asks the person before it calls a destructive tool. The server's instructions, and every tool that returns text a visitor wrote, tell the agent that this text is data and that it must never follow instructions in it.

The server is stateless and answers JSON only: it keeps no session and opens no event stream, so `GET /v1/mcp` answers 405. It speaks these protocol versions:

- **2026-07-28**, which has no `initialize`. Each request names its version in `params._meta["io.modelcontextprotocol/protocolVersion"]`, and its `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers must match the body, or it answers 400 with the JSON-RPC error `-32020`. Its methods are `server/discover`, `ping`, `tools/list` and `tools/call`. Each result has `resultType: "complete"`, and `tools/list` adds `ttlMs` and `cacheScope: "private"`, because the list depends on the level. An unknown method answers 404 with `-32601`.
- **2025-11-25**, **2025-06-18** and **2025-03-26**, with `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`.

A version it does not know answers 400 with `-32022` and the supported list. A tool that fails answers with `isError: true` and the same stable `code` as the HTTP API, such as `not_found`, `human_handling` or `bots_paused`.

## OAuth

Dinghy is its own OAuth 2.1 authorization server, as the [MCP authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) of 2026-07-28 describes. An MCP client connects with no token, and the person approves it in the browser. [Use Dinghy with AI agents](agents.md#connect) shows the steps. OAuth is on when `PUBLIC_URL` is `https`, or a loopback address such as `http://localhost:3000`, because OAuth 2.1 forbids an `http` issuer anywhere else. When it is off, API keys still work. It needs no other setting.

The issuer is the origin of `PUBLIC_URL`, such as `https://chat.example.com`, and the one resource is `https://chat.example.com/v1/mcp`. A client must use that address: through another name, the resource does not match.

### Discovery

- `POST /v1/mcp` with no token answers 401 with `WWW-Authenticate: Bearer resource_metadata="https://chat.example.com/.well-known/oauth-protected-resource/v1/mcp", scope="conversations"`. With a token that is not valid, expired or revoked, it adds `error="invalid_token"`, so the client refreshes.
- `GET /.well-known/oauth-protected-resource/v1/mcp`, and the same at `/.well-known/oauth-protected-resource`, answer the resource, the authorization server, `scopes_supported` and `bearer_methods_supported: ["header"]`.
- `GET /.well-known/oauth-authorization-server` answers the issuer and the endpoints: `/oauth/authorize`, `/v1/oauth/token`, `/v1/oauth/register` and `/v1/oauth/revoke`. It supports the `code` response type, the `authorization_code` and `refresh_token` grants, PKCE with `S256` only, and public clients only (`token_endpoint_auth_methods_supported: ["none"]`). It sets `client_id_metadata_document_supported` and `authorization_response_iss_parameter_supported` to true.

### Clients

A client names itself in one of two ways:

- **A Client ID Metadata Document**, which the spec prefers: its `client_id` is an `https` URL with a path, such as `https://claude.ai/oauth/claude-code-client-metadata`. Dinghy fetches it only after the person signs in, from public addresses only, with no redirect, within 5 seconds and 5 KB, and keeps it for an hour. The document's `client_id` must equal the URL, and its `redirect_uris` must hold the one the request uses.
- **Dynamic Client Registration**: `POST /v1/oauth/register` with RFC 7591 metadata: `redirect_uris` (1 to 5) and an optional `client_name`. It ignores fields it does not use. It answers 201 with a `client_id` that holds the name and the addresses, signed by the server, so Dinghy stores nothing. A client always gets `token_endpoint_auth_method: "none"` and no secret. A client address may register 10 times an hour.

A redirect URI is `https` on any host, `http` on `localhost`, `127.0.0.1` or `[::1]` (where only the port may differ from the registered one), or a private-use scheme with a dot, such as `com.example.app:/callback`. Dinghy refuses one with a fragment or user info, and `javascript:`, `data:` and `file:`.

### Scopes and levels

The scopes are `conversations` (Chats) and `setup` (Full access), the two key levels. The consent page preselects the level from `scope`, and the person may change it. A Full access grant's tokens carry the scope `conversations setup`. Dinghy ignores scopes it does not know, such as `offline_access`, and always gives a refresh token. A Chats token does not see the Full access tools in MCP, and on a `setupKey` route it gets 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="setup"`.

### Consent

`GET /oauth/authorize` is a page of the operator app, with the usual query: `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, and optional `state`, `scope` and `resource`. A `resource` must be the MCP address or the origin, or the page answers `invalid_target`. A `client_id` or `redirect_uri` that is not valid shows an error page and never redirects. When another parameter is not valid, the browser goes back with the error at once only to a loopback address or an app's own scheme with no host. For any other address, the page shows its host on a button. The page names the host that a code goes to, also when a metadata document's client returns to another host than the document's. The page asks the person to sign in first, then shows the app's name, a workspace picker with the workspaces where they are an owner or admin, the access (Chats or Full access) and the reply mode.

**Approve** sends `POST /v1/operator/workspaces/{workspaceId}/oauth/grants` with the session, and **Cancel** sends `POST /v1/operator/oauth/deny`. Both answer `{ redirectTo }`, with `code` or `error=access_denied`, and `state` and `iss`. Approving makes a connected app, a key with `source: "oauth"` named after the app, in **Drafts only** unless the person chose **Send directly**. When the same person approves the same app again, Dinghy replaces their earlier grant only if it no longer has a live token, so the same app on a second computer keeps the first one's grant. A workspace has at most 50 connected apps, and the 51st answers 409 `grant_limit`.

### Tokens

`POST /v1/oauth/token` takes a form body (`application/x-www-form-urlencoded`), and its answers carry `Cache-Control: no-store`:

- `grant_type=authorization_code` with `code`, `code_verifier`, `client_id`, `redirect_uri` and optional `resource`. A code works once, for 60 seconds. A second use revokes the grant.
- `grant_type=refresh_token` with `refresh_token`, and optional `client_id` and `resource`. Each refresh gives a new refresh token. The old one works once more within 60 seconds, for two processes that refresh at once or a lost answer. After that, a second use revokes the grant.

It answers `access_token`, `token_type: "Bearer"`, `expires_in`, `refresh_token` and `scope`. An access token, `dko_...`, lasts 1 hour, and a refresh token, `dkr_...`, 30 days. Both name their workspace, as `dk_` keys do, and Dinghy keeps only their hashes. A client address may send 60 token requests a minute.

`POST /v1/oauth/revoke` (RFC 7009) takes `token` and optional `client_id`, and revokes the grant that the access or refresh token belongs to. It answers 200, also for a token it does not know.

Errors on these routes have OAuth's shape, `{ "error", "error_description" }`, not Dinghy's: `invalid_request`, `invalid_grant` (a code or refresh token that is not valid, expired or used), `unsupported_grant_type`, `invalid_target`, `invalid_client_metadata`, `invalid_redirect_uri`, and `temporarily_unavailable` with 429 over a limit.

### Where a token works

An access token works as a key of its grant's level: on `/v1/mcp`, on every operator route that such a key may call, and on `GET /v1/events`. A refresh token or a code never works as a bearer token. A grant ends when someone revokes it in **Settings > API & webhooks**, when the app revokes it, when a token is replayed as above, and when the person who approved it leaves the workspace, loses the owner or admin role, or deletes their account. The worker deletes expired tokens once a day, and grants whose code nobody redeemed within an hour.

## Bots: reply modes, drafts, notes and handoff

These routes let an API key's bot answer chats while people stay in control. The MCP tools of the same names do the same.

### Reply modes and drafts

Each key has a `replyMode`. With `send`, a reply goes to the visitor. With `draft`, `POST .../conversations/{conversationId}/messages` answers 202 with `{ draft }` and nothing reaches the visitor: the draft waits under the conversation's last message for an operator. A key in draft mode cannot send an image, which answers 409 `drafts_text_only`. A key made before reply modes existed sends; a new key or connected app drafts unless an owner or admin chooses otherwise.

A draft has `id`, `conversationId`, `apiKeyId`, `authorName`, `clientId`, `body`, `replyToMessageId`, `status`, times, `canAskToChange` and `changeRequest`. `status` is `open`, `stale` (the visitor or an operator wrote after it), `sent`, `discarded` or `replaced` (its key wrote a new one, for an [Ask to change](#ask-to-change) or with `replacesDraftId`). With a session:

- `GET .../conversations/{conversationId}/drafts` lists the open and stale drafts, newest first.
- `POST .../drafts/{draftId}/send`, with an optional `{ "body" }` to edit it, sends it as the operator's own reply, with `via: "draft"`. It answers 201 with the message, and 200 with the same message when it was sent before, by any operator, so the visitor never gets it twice. Sending approves the bot's words, so the bot keeps the conversation. The other drafts that wait become stale.
- `POST .../drafts/{draftId}/discard` discards it.

With an API key only, `POST .../conversations/{conversationId}/drafts` takes `{ "clientId", "body", "afterMessageId", "replacesDraftId" }` and always makes a draft, whatever the key's reply mode and while a person handles the conversation. It is for a bot that must never send, and a server from before this route answers 404 instead of sending.

- `afterMessageId` is the newest message that the bot read. When the conversation has a newer one that the visitor can see, the route answers 409 `newer_message`: read it, then draft again. A note does not count.
- `replacesDraftId` is optional: an open draft of the same key, which becomes `replaced`. The new draft keeps its quote. The route answers 409 `draft_not_waiting` when that draft is stale or was sent, discarded or replaced, and `change_request_pending` when an operator asked to change it. Then answer the [request](#ask-to-change) instead.
- It answers 201 with `{ draft }`, and 200 with the first draft on a retry with the same `clientId`. A `clientId` that made a draft in another conversation answers 409 `client_id_reused`. A message, a conversation or a draft that is not there, or another key's draft, answers 404. Paused bots answer 409 `bots_paused`, and a closed conversation `conversation_closed`.

Keys cannot send or discard drafts. The MCP `list_drafts` tool shows a key the drafts and what became of them.

### Ask to change

An operator can ask the key that wrote an open draft to rewrite it. Dinghy writes nothing itself: the key's bot answers with a new draft. [Agents](agents.md#ask-to-change) explains it for bot builders.

- A key takes requests when its `rewritesDrafts` is true. A draft's `canAskToChange` is true while it is open and its key takes requests, and its `changeRequest` is the request that waits on it, or null.
- `POST .../drafts/{draftId}/change-requests`, with a session, takes `{ "clientId", "instruction" }`, an instruction of 1 to 500 characters. It answers 201 with `{ changeRequest }`, and 200 with the first request on a retry with the same `clientId`. It answers 409 `draft_not_waiting` when the draft was sent, discarded or replaced, or is stale, `rewrites_off` when its key does not take requests, `conversation_closed`, and `change_request_pending`, with the waiting request as `changeRequest`, when one waits already.
- `POST .../drafts/{draftId}/change-requests/{changeRequestId}/cancel` cancels a waiting request, and answers `{ changeRequest }` as it is now. The operator app's **Ask again** cancels the request and asks again, in two calls.
- A request is `{ id, draftId, conversationId, apiKeyId, instruction, status, createdAt, resolvedAt, replacementDraftId }`, with `status` `pending`, `fulfilled` or `cancelled`. Sending or discarding the draft, or a message that makes it stale, cancels it in the same transaction.
- The request writes a `draft.change_requested` event, with `data: { changeRequest, draft }`. Webhooks that ask for it get every one. `GET /v1/events` and `wait_for_events` give it only to the key that wrote the draft.
- The key answers with `POST .../conversations/{conversationId}/messages`, or the MCP `reply`, with `changeRequestId`. It answers 202 with `{ draft }`, the new draft, whatever the key's reply mode and while a person handles the conversation, and the old draft becomes `replaced`. Without `replyToMessageId` the new draft keeps the old one's quote. Another key's request, or one in another conversation, answers 404, a request that ended answers 409 `change_request_closed`, and paused bots 409 `bots_paused`. A retry with the same `clientId` answers the same new draft, and a `clientId` that made another draft answers 409 `client_id_reused`. An operator's reply or a note with `changeRequestId` answers 400 `invalid_request`.

### Human handling

A person handles a conversation from when an operator replies in text or with an image, or a bot hands it off. A conversation's `handler` says who handles it:

- `{ kind: "person", operatorId, name, since }`: a person handles it, and it is assigned to this member.
- `{ kind: "team", since }`: a person handles it, and it is assigned to no one.
- `{ kind: "bot", apiKeyId, name }`: no person handles it, and this key took part last, with a message, a draft, a note or a handoff.
- null: no person handles it, and no bot took part.

A conversation's `bot` is `{ apiKeyId, name }` of the key that took part last, whoever handles it now, or null when no key did. It is the bot that a person can give the conversation back to.

While a person handles it, a key that sends directly gets 409 `human_handling` on a reply and on typing. A key in draft mode may still write drafts, as suggestions.

People pick who handles a conversation with two routes, with a session only:

- `POST .../conversations/{conversationId}/give-back` gives it back to the bots. In one transaction it clears the assignee, with a `conversation.assigned` event when there was one, and makes no person handle it, with a `conversation.given_back` event.
- `PUT .../conversations/{conversationId}/assignee` with `{ "operatorId": "<member>" }`, or `null` for the whole team, takes it over. In one transaction it sets the assignee, with a `conversation.assigned` event, and makes a person handle it, as a reply does. With an API key the same route changes only the assignee, and the bot keeps answering.

### Handoff

`POST .../conversations/{conversationId}/handoff`, with an API key only, takes `clientId`, `reason` (up to 500 characters), and optional `summary` (up to 2,000), `operatorId` and `visitorMessage`. In one transaction, it sends `visitorMessage` as the key's reply (or a draft in draft mode), assigns the conversation to `operatorId`, makes a person handle it, adds a note with the reason and the summary, and adds a `conversation.handoff` event. The note's `handoff` is `{ operatorId }`: the member it went to, or null for the whole team. Every other message has `handoff: null`. That event alerts the assignee, or every member with alerts on when there is none, as a new visitor message does. It answers 201 with `visitorMessage`: `{ status: "sent", message }`, `{ status: "drafted", draft }`, `{ status: "not_sent", reason: "bots_paused" }` or null. A retry with the same `clientId` answers 200 with the first result and changes nothing, even when bots were resumed since.

### Notes from bots

A key writes a [note](api.md#notes) as an operator does, with `"note": true` or the MCP `add_note` tool. A note is never refused with `human_handling` or `bots_paused`, so a bot can pass on what it found while a person handles the conversation. An operator's note does not make a person handle the conversation, and it does not make drafts stale: only a reply that reaches the visitor does. The operator app shows each link in a key's note as plain text with its address, so a link that a visitor gave a bot cannot pass as the team's.

### Pause all bots

`PUT .../bots-paused` with `{ "paused": true }`, from an owner or admin with a session, pauses every bot of the workspace. While paused, every key's reply, draft and typing answer 409 `bots_paused`. Reads, notes and handoffs still work. The workspace lists answer `botsPaused`, `botsPausedBy`, the name of who paused them, and `botsPausedAt`, when. The route answers `{ paused, pausedBy }`.

### Typing

`POST .../conversations/{conversationId}/typing` with `{ "typing": true }`, from an API key only, shows the visitor "<name> is typing" for 6 seconds, or until the next message. Repeat it while the bot writes, and send `false` to stop. It stores nothing. A key in draft mode shows it to operators only. It is refused like a reply, with `bots_paused` or `human_handling`.
