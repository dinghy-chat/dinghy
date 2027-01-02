# Dinghy API

Start with [authentication](#two-apis-and-the-ways-to-sign-in), [error codes](#errors) or the [method index](#method-index). Every install serves the full OpenAPI 3.1 document at `/v1/openapi.json`, such as [Dinghy Cloud's](https://app.dinghy.chat/v1/openapi.json). Each operation has an `operationId` that stays the same within `/v1`, such as `getWorkspaceConversations`. The [repository copy](../apps/server/openapi.json) lists all paths, request bodies and responses.

## Method index

Common calls by task. Jump to [widget](#widget-methods), [inbox](#inbox-methods), [workspace](#workspace-methods) or [integrations](#integration-methods). Replace each value in braces with its actual ID or key.

### Widget methods

Start each path with `/v1/widget/{key}`. For example, the visitor's first request for a browser token goes to `POST /v1/widget/{key}/visitors`.

- [`GET /appearance`](#the-widgets-look) and [`POST /visitors`](#two-apis-and-the-ways-to-sign-in)
- [`GET /messages`](#read-message-history), [`POST /messages`](#sending-without-duplicates), [`POST /uploads`](#images-and-files) and [`GET /stream`](#live-updates)
- [`POST /beat`, `POST /page`, `POST /context` and `POST /typing`](#visitors)
- [`GET /outbound-messages`](#the-widgets-part) and [`POST /campaigns/{id}/show`](#campaigns)
- [`GET /articles` and `GET /articles/{id}`](#help-articles), [`POST /ratings`](#ratings)

### Inbox methods

Start each path with `/v1/operator/workspaces/{workspaceId}`. See [API keys](#api-keys) for a complete request and the actions each key can take.

- [`GET /conversations` and `GET /conversations/search`](#visitors), [`GET /stream`](#live-updates)
- [`POST /conversations/bulk`](#bulk-actions) and [`GET /saved-replies`](#saved-replies)
- [`GET /articles` and `GET /articles/{articleId}`](#help-articles)
- [`PATCH /conversations/{conversationId}`](#close-reopen-and-snooze) to close, reopen or snooze

For a single conversation, append these paths to `/v1/operator/workspaces/{workspaceId}/conversations/{conversationId}`.

- [`GET /messages`](#read-message-history) for history, [`POST /messages`](#sending-without-duplicates) for a reply or [private note](#notes), [`POST /uploads`](#images-and-files) for a file
- [`PATCH /messages/{messageId}` and `DELETE /messages/{messageId}`](#quotes-edits-and-deletes)
- [`PUT /labels/{labelId}` and `DELETE /labels/{labelId}`](#labels)
- [`GET /drafts` and `POST /drafts`](mcp.md#reply-modes-and-drafts), [`POST /drafts/{draftId}/change-requests`](mcp.md#ask-to-change) and [`POST /handoff`](mcp.md#handoff)

### Workspace methods

Start each path with `/v1/operator/workspaces/{workspaceId}`.

- [`GET /install/snippet`, `POST /sites` and `GET /install/check`](#install-and-test-visitors)
- [`GET /widget` and `PUT /widget`](#the-widgets-look), [`PUT /business-hours`](#business-hours)
- [`GET /contacts` and `GET /analytics`](#visitors), [`POST /imports/check` and `POST /imports`](#imports-from-another-chat-tool)
- [`PUT /contacts/by-user/{userId}` and `POST /outbound-messages`](#outbound-messages-and-contacts)
- [`POST /campaigns`, `PUT /campaigns/by-key/{ref}` and `POST /track`](#campaigns)
- [`POST /api-keys`](#api-keys), [`POST /webhooks`](webhooks.md#webhooks) and [`PUT /bots-paused`](mcp.md#pause-all-bots)
- [`GET /automations` and `PUT /automations`](#automations), [`POST /email-inbox`](#email-that-starts-a-conversation) and [`POST /sender-address`](#sender-address)
- [`GET /audit`](#audit-history) and [`GET /update`](#check-for-updates)

### Integration methods

These are full paths.

- [`POST /v1/oauth/register`](mcp.md#clients), [`POST /v1/oauth/token` and `POST /v1/oauth/revoke`](mcp.md#tokens)
- [`GET /v1/events`](webhooks.md#events-for-api-keys) and [`POST /v1/mcp`](mcp.md#mcp)
- [`POST /v1/inbound-email`](#replies-by-email) and [`POST /v1/inbound-email/shipmail`](#through-shipmail)

## Versions

Every route starts with `/v1`. Within `v1`, a release may add routes, fields and error codes. A change that would break a client is meant for a new version, and the [changelog](../CHANGELOG.md) names every API change.

## Two APIs and the ways to sign in

- **The widget API**, at `/v1/widget/{key}`, where `key` is the workspace's public key. It answers only pages whose `Origin` is on the workspace's allowed sites. `POST /v1/widget/{key}/visitors` creates a visitor and returns its browser token once. Other calls send it as `Authorization: Bearer <token>`. For a signed-in user, the bearer token is a host token that your site's server signs instead, as [Add the chat to your website](add-to-your-site.md#show-who-is-chatting) explains.
- **A reply email's chat page**, at `/chat/{token}` on the Dinghy server itself. Its page uses the widget API with the link's token, which starts with `dcl_`, as `Authorization: Bearer dcl_...`. The widget API takes that token only from the Dinghy server's own origin, or with no `Origin` header. It takes another token from there only when that origin is on the workspace's allowed sites. It works for 30 days.
- **The operator API**, at `/v1/operator`. It uses the session cookie that sign-in sets. Sign-in and sign-out live at `/v1/auth`: `POST /v1/auth/sign-in/magic-link` with `{ "email" }` emails a link, `POST /v1/auth/magic-link/verify` with `{ "token" }` uses one, which the button on the page the link opens does, and `POST /v1/auth/sign-out` ends the session. They pass through to the BetterAuth library, so their shape follows it and is not part of the versioned API. A request that changes something must also send the server's own `Origin`, so with a session the operator API works only from the operator app's pages.
- **An API key**, for your own scripts and AI agents. It works on part of the operator API, with no session and no `Origin`, as `Authorization: Bearer dk_...`. See [API keys](#api-keys).
- **An OAuth access token**, which an MCP client such as Claude Code gets after an owner or admin approves it in the browser. It starts with `dko_` and works wherever an API key of its level works. See [OAuth](mcp.md#oauth).

[Use Dinghy with AI agents](agents.md) explains how to connect an agent and what it should do.

## Errors

The widget and operator APIs use the same error format. OAuth and MCP also have protocol-specific errors.

```json
{ "error": { "code": "too_many_requests", "message": "Too many requests. Try again later." } }
```

Branch on `code`, which is stable, and show `message` only to people. The OpenAPI document lists every code and the statuses each route can answer. Some answers also carry a `requestId`, which the server's log holds too. The common ones:

| Status | Codes | When |
|---|---|---|
| 400 | `invalid_request`, `invalid_reply_to`, `bad_origin`, `not_a_member` | The request does not match its schema, a reply quotes a message that is not in its conversation, a site is not an `http` or `https` origin, or an operator ID is not in the workspace |
| 401 | `unauthorized`, `two_factor_required` | No token or session, or one that is no longer valid. With `two_factor_required`, the session must pass [two-step sign-in](#two-step-sign-in) first |
| 402 | `payment_required`, `read_only` | On the cloud plan, a workspace that is not paid for. A self-hosted install never answers 402 |
| 403 | `origin_not_allowed`, `suspended`, `forbidden`, `blocked` | The site is not allowed or the widget is off, the workspace is suspended, the role or the key's level does not allow it, or an operator blocked the visitor |
| 403 | `send_mode_required`, `send_as_member_required`, `send_email_required` | For an API key's [outbound message](#outbound-messages-and-contacts): the key drafts replies, it may not send as a member, or it may not send with `sendEmail: true` |
| 403 | `first_payment_required` | An outbound message with `sendEmail: true`, or a campaign with `sendEmail` or `emailIfUnread`, in a Dinghy Cloud free trial. Both work after the first payment |
| 404 | `not_found` | It does not exist, or it is in another workspace |
| 409 | `conversation_closed`, `webhook_limit`, `site_limit`, `grant_limit`, `message_seen` | Reopen the conversation to reply or to snooze it, the workspace has 5 webhooks, 20 allowed sites or 50 connected apps already, or an email may have included the reply you tried to edit |
| 409 | `campaign_key_taken`, `campaign_ended`, `campaign_not_live`, `campaign_live`, `campaign_sent` | For a [campaign](#campaigns): another campaign has the key, the campaign ended, a send names a campaign that is not live, or a delete names one that is live or sent messages |
| 409 | `human_handling`, `bots_paused`, `drafts_text_only` | For an API key: a person handles the conversation and the key sends directly, an owner or admin paused every bot, or a key in draft mode sent an image or a file. See [Bots](mcp.md#bots-reply-modes-drafts-notes-and-handoff) |
| 409 | `draft_not_waiting`, `rewrites_off`, `change_request_pending`, `change_request_closed`, `client_id_reused` | For [Ask to change](mcp.md#ask-to-change): the draft no longer waits or is stale, its key does not rewrite drafts, another request waits on it, a key's answer came after the request ended, or its `clientId` made another draft |
| 409 | `newer_message` | For a key's [draft](mcp.md#reply-modes-and-drafts): the conversation has a newer message than `afterMessageId`. Read it, then draft again |
| 409 | `article_limit`, `email_not_available` | The workspace has 2,000 [help articles](#help-articles) already, or the server does not both send and receive email, so it has no [support address](#email-that-starts-a-conversation) |
| 409 | `campaign_changed`, `team_changed` | The campaign changed during an edit, or team membership changed during account deletion. Check the current state before retrying |
| 413 | `too_large` | The body is too large |
| 415 | `unsupported_media_type` | Send a content type listed for this operation. For JSON, set `Content-Type: application/json` |
| 429 | `too_many_requests`, `too_many_streams` | A rate limit. Wait for the `Retry-After` header's seconds |
| 429 | `too_many_waiting` | The visitor has 5 [outbound messages](#outbound-messages-and-contacts) that wait. Cancel one, or wait for them to end |
| 502 | `update_check_failed` | Dinghy couldn't get a valid release from GitHub during the [check for updates](#check-for-updates) |
| 503 | `busy`, `check_unavailable` | The server is overloaded for a moment, or it cannot count [two-step sign-in](#two-step-sign-in) attempts. Try again |

In a read-only or suspended workspace, operators can read and export, and a write answers 402 `read_only` or 403 `suspended`. A route whose OpenAPI entry has `x-workspace-access: closed` still works then: presence, removing a member, revoking an invite, and the bulk route, which allows only `mark_read` then. Deleting the workspace, with `x-workspace-access: always`, works in every state, also while a cloud workspace waits for its first payment. On Dinghy Cloud, an operator of a read-only workspace can still send a text reply in its welcome chat, which is the route with `x-workspace-access: welcome`; anywhere else it answers 402 `read_only`.

## Two-step sign-in

An operator can turn on two-step sign-in, with a TOTP code (RFC 6238: 30 seconds, 6 digits). A new session of that operator then answers 401 `two_factor_required` on every operator route, the event stream, an upload's end and OAuth consent included, until it passes the check. Only `GET /v1/operator/me`, the check and `POST /v1/auth/sign-out` work before. `me` answers `twoFactor`: `off`, `on`, or `required` while the session waits for the check, and then lists no workspace. It also answers `recoveryCodesLeft`, the recovery codes not used yet, or null unless `twoFactor` is `on`. API keys and OAuth tokens never need it.

- `POST /v1/operator/two-factor/setup` returns a new secret, as base32 and as an `otpauth://` URI for a QR code. It answers 409 `two_factor_on` when it is on already.
- `POST /v1/operator/two-factor/enable` with `{ "code" }` confirms the setup with a first code, turns it on, counts this session as passed and returns 10 `recoveryCodes`. They never show again. Every other session of the account must pass the check.
- `POST /v1/operator/two-factor/check` with `{ "code" }` passes the check, with a code from the app or a recovery code.
- `POST /v1/operator/two-factor/recovery-codes` with `{ "code" }` returns 10 new `recoveryCodes`, which show only now, and the old ones stop working. It takes only a current 6-digit code from the app, not a recovery code, and writes a `two_factor.recovery_regenerated` audit line.
- `POST /v1/operator/two-factor/disable` with `{ "code" }` turns it off. Sessions that never passed the check end.

A wrong code, or one used before, answers 400 `wrong_code`. A code from the app works once, and so does a recovery code. After 5 wrong codes in 15 minutes, the check, new recovery codes and the turn-off answer 429 `too_many_attempts` and end the session, and they refuse every code until 15 minutes after the first wrong one. When Valkey does not answer, they check no code and answer 503 `check_unavailable`, because the limit cannot count. When the stored secret does not open, because `AUTH_SECRET` changed, they answer 500 `two_factor_unreadable`, and only the server's admin can turn it off, with `chat two-factor-reset`.

With a mail server, the account gets an email when two-step sign-in is turned on, turned off, by the operator or by `chat two-factor-reset`, when a recovery code is used, and when the 5th wrong code ends a session.

### Removal request

An operator who lost their app and their recovery codes can ask to remove two-step sign-in after 72 hours. The [operator guide](operator-guide.md#if-you-lose-your-authenticator-app) explains who is warned and how it stops.

- `POST /v1/operator/two-factor/removal` starts the request from a session that has not passed the check, and that an email link made in the last 15 minutes. It answers `completesAt`. While a request waits, it answers the same and changes nothing. It answers 409 `removal_not_needed` for a session that passed or with two-step sign-in off, `sign_in_again` for an older session, `removal_blocked` for 7 days after a cancel, and `manual_review` when nobody else can stop it: no other owner or admin in the account's workspaces and no unexpired session that passed the check, or a server with no mail server.
- `POST /v1/operator/two-factor/removal/cancel` cancels it from a session that passed the check, or answers 409 `no_removal`.
- `POST /v1/account/two-factor-removal/cancel` with `{ "token" }` cancels it with the token from the email's link, with no session. The link opens a page of the app, and only its button sends this, so opening the link does nothing. It answers 400 `link_invalid` once the request has ended.
- A correct code from the app or a recovery code, on any route that takes one, also cancels it.
- `POST /v1/operator/two-factor/skip-prompt` stops the prompt to turn it on again.

The worker sends the warnings, and the 72 hours count from the first one, so `completesAt` can move later by the time it takes. A request never completes before that warning went out. A cancel ends every session of the account that never passed the check and refuses new requests for 7 days. At the end, the worker removes the secret and the recovery codes and ends every session. `me` answers `removalCompletesAt`, the end of a waiting request or null, and `asksTwoFactorAgain`, true after a removal request or a reset removed it until the operator turns it on again or skips. The members list answers `twoFactor` as `removal_requested` while a request waits, and `canResetTwoFactor`. Each change records `team.changed` in the account's workspaces, so the Team pages and the account's open apps read the members and `me` again.

`POST /v1/operator/workspaces/{workspaceId}/members/{operatorId}/two-factor-reset` removes a teammate's two-step sign-in at once and ends their sessions. Owners reset admins and members, and admins reset members, only for a teammate in no other workspace. Every other case answers the same 403 `forbidden`, and 409 `two_factor_off` when it is off.

## Sending without duplicates

Send text with `POST /v1/widget/{key}/messages` as a visitor or `POST /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/messages` as the team. Both take a JSON body like this one.

```json
{ "clientId": "m_4f9a2c", "body": "Can you help me with my order?" }
```

Generate a fresh `clientId` for each message, image or file. If the network fails, retry with the same ID. Dinghy returns the original message. A bot using [draft mode](mcp.md#reply-modes-and-drafts) gets a draft for review.

A widget send also answers `conversationStarted`: true when that message started a new conversation. A retry of that message answers true too. A visitor who has no open conversation but a closed one writes into their newest closed one: the send reopens it, with its assignee, and answers false. Its status line and `conversation.reopened` event come before the message, with the visitor as the author. Only a visitor's first message starts a conversation.

The widget's send also takes `outboundIds`, up to 5 IDs of [outbound messages](#outbound-messages-and-contacts) that the visitor read and this message answers, and `button`, `{ outboundMessageId, index }`, for a value button the visitor chose, by its place from 0. The outbound messages go in the conversation first, in the order the visitor read them, then the message, whose `body` becomes the button's label. An outbound message that is not this visitor's, was cancelled or expired, or was not read, is left out, and the message still goes in. `pageCampaign`, `{ id, button? }`, answers a [page campaign](campaigns.md#page)'s card: the campaign's message goes in the conversation first, then the visitor's.

### Read message history

- In the widget, use `GET /v1/widget/{key}/messages`. Pass the returned `cursor` as `after` to read later changes. An edit or deletion returns the same message ID again. Replace that message and keep sorting by `seq`.
- To show the newest messages first in the widget, open the stream with `newest=true` and no `after`. It sends the newest 50 messages in `seq` order, then `ready` with a `cursor` and `hasOlder`. While `hasOlder` is true, pass the oldest `seq` you have as `before` to `GET /v1/widget/{key}/messages/older`, which answers `{ messages, hasOlder }`. Save only the cursor of `ready` and of later messages: after a drop before `ready`, the page comes again. An edit of a message that you have not read yet also arrives on the stream, so skip a message below your oldest `seq`. If the stream sends something while you read an older page, read that page again.
- In the inbox, use `GET /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/messages?before=end` for the newest page. While `hasMore` is true, use the first message's `seq` as `before` to read the previous page.

Save the newest page's `sync.cursor` before you load older pages. To catch up, pass it as `changesAfter` on the same route, without `before`. Use `changesAfter=0` to read all messages in change order instead. Replace each message by ID and display messages in `seq` order. An edit or deletion can also update replies that quote the message.

If `sync.resync` is true, discard the previous history before you apply this page. Keep pending sends. After you apply each page, save its `sync.cursor`. While `hasMore` is true, request the next change page with that cursor.

For new messages as they arrive, [open a stream](#live-updates). On an open stream, each `resync` starts a new replay. Wait for the next `ready` before announcing live messages again.

### Close, reopen and snooze

`PATCH /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}` takes one of:

- `{ "status": "closed" }` or `{ "status": "open" }` to close or reopen it.
- `{ "snooze": { "until": "2026-11-16T09:00:00.000Z" } }` to snooze an open conversation until a time, or `{ "snooze": { "until": null } }` until the visitor writes again. `{ "snooze": null }` ends a snooze.

A snoozed conversation stays open, and does not count as waiting for a reply until its time passes or the visitor writes. A reply from the team does not end it. A close ends it, and a reopen starts with none. Snoozing a closed conversation answers 409 `conversation_closed`. Each `Conversation` has `snooze`: `{ "until" }` while it is snoozed, with `until` null until the visitor writes, and null otherwise. A snooze writes a `conversation.snoozed` change to the operator stream, and the visitor hears nothing of it: no status line, no stream event and no webhook.

A message's `body` is plain text that the widget, the operator app and reply emails show as a small Markdown: `**bold**`, `*italic*`, `` `code` ``, blocks between lines of three backticks, `[words](https://...)` links, bare `http` and `https` addresses, and lists that start with `-`, `*`, `+` or `1.`. HTML, images and headings stay text, and only `http`, `https` and `mailto` links work. The API stores and answers the body as it was sent.

`POST /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/transcript` emails the visitor the whole conversation now, open or closed, whatever the `transcript` setting says. The email holds the newest messages that fit, at most 100, so Gmail does not cut it. It answers 409 `no_email` when the visitor gave no email and `email_unavailable` when the server sends no email. It adds a `transcript.requested` event, and the worker sends it at least once, as it does reply emails. A transcript drops the visitor's waiting reply email, unless that email also carries a reply from another conversation. Transcripts go to visitors only, never to operators.

A message's `kind` is `text`, `image` or `file` for what people wrote, and `note` for a [note](#notes) that only the team sees. Closing or reopening a conversation writes a status line in the same transaction as its `conversation.closed` or `conversation.reopened` event and with the event's position, so the widget and the operator app show it in order: `kind` is `closed` or `reopened`, `body` is null, and the author is whoever made the change (an operator, an API key, or no one shown on Dinghy Cloud's welcome chat). A status line has no `message.created` event, so it raises no alert, no push and no webhook, it is never a conversation's `lastMessage`, and it counts toward neither unread replies nor first replies. A client that shows only chat skips these kinds.

### Ratings

`POST /v1/widget/{key}/ratings` with `{ "messageId", "rating" }` rates a conversation that was closed. `messageId` is the ID of its `closed` line, `rating` is `good` or `bad`, and a later answer replaces the earlier one. It takes the visitor's token, as a send does, and answers 404 when the line is not in this visitor's conversations. A visitor who comes back and has the conversation closed again gets a new `closed` line, with a rating of its own.

In the widget API, operator API and MCP, every message has a `rating` field. It's `good` or `bad` on a rated `closed` message and null otherwise. A rating emits `message.updated` on both streams without triggering a webhook. The [analytics](#visitors) count each conversation's latest rating in `ratings`. The widget asks when a conversation closes after a reply and its [look](#the-widgets-look) has `rating` enabled. The API accepts ratings even when the prompt is off.

### Images and files

`POST /v1/widget/{key}/uploads` and `POST /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/uploads` take an image or a file as the raw request body, with `clientId` in the query. One message carries one image or one file, as its `attachment`, which is null on any other message. The widget's route takes 10 uploads a minute from one address, and in a day up to 100 MB from one visitor, 500 MB from one address and 5 GB for one workspace. Over any of them it answers 429 with `Retry-After`.

- PNG, JPEG and WebP bytes become an `image` message, whatever their name. Dinghy encodes each image again, up to 5 MB and 16 megapixels, and a message has `attachment: { type: "image", url, previewUrl, width, height }`. `url` is the full image, up to 2560 pixels on its longest side. `previewUrl` is a WebP copy at most 900 pixels wide, for a list of messages. It is missing when the image has no such copy: one that is already small, or one from before 0.93. `width` and `height` are those of the full image.
- Any other file needs `filename` in the query, such as `filename=Order%201042.pdf`. Its extension must be PDF, TXT, CSV, LOG, JSON, ZIP, DOC, DOCX, XLS, XLSX, PPT, PPTX, ODT, ODS, MP4 or MOV, and its first bytes must match the type where the type has a signature. It can be up to 10 MB. Dinghy stores it as it came, keeps its name with letters, digits, spaces and `._()-` only, up to 100 characters, and answers a `file` message with `attachment: { type: "file", url, name, size }`, `size` in bytes.
- Anything else answers 400 `type_not_allowed`, with the allowed types in its message. Visitors may send files only while the widget's `visitorFiles` setting is on, which it is by default for a new workspace. A workspace from before the release that added files has it off until an owner or admin turns it on. With it off, a visitor's file answers 400 `not_an_image`. Operators and API keys can always send files.

The `url` of an image or a file is signed and works for at least 15 minutes. A file's URL serves only a download: `Content-Disposition: attachment` with its name, `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`. Dinghy does not scan files for viruses. On Dinghy Cloud, a file counts toward the workspace's storage as an image does, and goes after 12 months: then `attachment` is `{ type, removed: true }`, with `type` `image` or `file`. A full workspace answers 507 `storage_full`, and text still sends. Reply emails and transcripts show a file by its name, with a link to the conversation, never as an attachment.

An operator's first reply in a conversation with no assignee assigns it to them, with a `conversation.assigned` event. A reply with an API key never assigns.

### Labels

Labels sort conversations, such as billing or bugs. `GET /v1/operator/workspaces/{workspaceId}/labels` lists them by name, each `{ id, name, color }`. `color` is one of `gray`, `red`, `orange`, `yellow`, `green`, `teal`, `blue` and `purple`. Every `Conversation` has `labelIds`, the IDs of its labels, and `GET .../conversations?label={labelId}` lists only the conversations with that label. Any member, and any API key, reads them. Dinghy can also apply labels automatically based on the [page](#automations) where a conversation starts.

With a session, any member adds a label with `POST .../labels` and `{ "name", "color" }`, where `color` defaults to `gray`. Owners and admins change one with `PATCH .../labels/{labelId}` and either field, and delete one with `DELETE`, which takes it off every conversation. A name is 1 to 40 characters on one line, and unique in the workspace whatever its case: a second one answers 409 `label_name_taken`. A workspace keeps up to 100, and the next answers 409 `label_limit`. Each of these changes writes a `workspace.changed` change to the operator stream.

`PUT .../conversations/{conversationId}/labels/{labelId}` puts one label on a conversation, and `DELETE` on the same path takes it off. Each call changes that label only, so two people, or a person and a bot, never overwrite each other's labels. A repeat changes nothing and answers 200. Signed in or with an API key, both answer 404 when the conversation or the label does not exist. A change writes a `conversation.labeled` event, for the operator stream and the [webhooks](webhooks.md#webhooks).

### Bulk actions

`POST /v1/operator/workspaces/{workspaceId}/conversations/bulk`, with a session, changes up to 100 conversations at once. Its body has an `action`, the `conversationIds`, 1 to 100 of them, and the action's own field:

| `action` | Field | What it does to each conversation |
|---|---|---|
| `close` | | Closes it, as `PATCH` with `{ "status": "closed" }` does |
| `assign` | `operatorId`, a member or `null` | Assigns it, and makes a person handle it, as `PUT .../assignee` with a session does. A non-member answers 400 `not_a_member` |
| `label` | `labelId` | Puts the label on it. A missing label answers 404 |
| `mark_read` | | Marks it read up to its newest message, for the signed-in operator. It is the only action a read-only or suspended workspace allows, and the others answer 402 `read_only` or 403 `suspended` there |
| `delete` | | Deletes it, with its messages, images and files. Owners and admins only |

It answers `{ "results": [{ "conversationId", "result" }] }`, one per ID in the order sent, with a repeated ID once. `result` is `ok`, `unchanged` when it already was as asked (for `mark_read`, when it was read up to its newest message already), or `not_found`. A member's `delete` answers 403 `forbidden` for the whole request, as the single delete does. Each conversation goes through the same code as the single action, with its own event, so webhooks and alerts behave as if done one by one. They change 25 to a transaction, so a failure partway keeps the transactions before it, and a retry of the same request is safe. There is no bulk reply.

### Notes

A note is a message that only the workspace's team sees. Send `"note": true` in the body of `POST .../conversations/{conversationId}/messages`, with a signed-in operator or an API key of either level, or use the MCP `add_note` tool. It takes the same `clientId` and `replyToMessageId` as a reply, and answers the same `InboxMessage`, with `kind` `note`. A note is text only: the image upload refuses a `note` with 400 `invalid_request`.

- A note goes in a closed conversation too, and leaves it closed. It never assigns the conversation, and an operator's first reply after it still does.
- The visitor never gets a note in any form: not in the widget's message list or stream, not as an edit or a delete there, not in a reply email or a transcript, and not as a quote, because a reply that quotes a note answers 400 `invalid_reply_to`. A note can quote any message, another note too.
- A note raises a push and an email only for the members it [mentions](#mentions). It is never a conversation's `lastMessage`, it does not stop a conversation from waiting, it does not move the conversation up the list, it is unread only for the members it mentions, and it is not a first reply in analytics. Its receipt is always `{ "readAt": null, "emailedAt": null }`.
- Its author edits it at any time, as the visitor never sees it, and deletes it as a reply. An owner or admin deletes anyone's.
- Its `message.created`, `message.updated` and `message.deleted` events reach webhooks as any message's do, with `data.message.kind` set to `note`. On the operator stream, its `message.created` change has `fromVisitor` false.
- A workspace export keeps notes, with their kind.

### Mentions

A note can mention members: pass their operator IDs, from `GET .../members` or the MCP `list_members` tool, as `mentions` in the body of the send, at most 10. Write `@Name` in the text too, so people reading the note see who it is for. The server keeps only the IDs of current members, without the note's author, and drops the rest. Every message has `mentions`, the list it kept, which is empty for anything but a note.

- Each member a note mentions gets an alert with the note's text, by push and by email as their email alert setting says, even when the conversation is assigned to someone else. A member the note names in its text but not in `mentions` gets nothing.
- The conversation is unread for each of them until they read past the note.
- An edit takes `mentions` too, and replaces the list. Only the members it did not mention before get an alert, and removing a mention sends nothing. An edit with no `mentions` keeps them.
- A workspace export keeps them, and an import maps them to the operators of the new server.

### Automations

`GET /v1/operator/workspaces/{workspaceId}/automations` returns the workspace's automation settings. `PUT` on the same route replaces them. Both require an owner or admin session. Every field is required.

| Field | Value |
|---|---|
| `assignInTurn` | Online members take turns getting new conversations. Dinghy assigns the next one to the member who has waited longest for a turn and emits `conversation.assigned`. It skips assignment if nobody is online or the conversation already has an assignee |
| `waitAlertMinutes` | 5, 10, 15, 30, 60, 120 or 240: how long a visitor waits for a reply before the team gets an alert, once for each wait. Null turns it off |
| `pageLabels` | Up to 20 rules of the form `{ page, labelId }`. Each matching rule adds a label when a conversation starts. `page` uses the same pattern as a [page campaign](campaigns.md#page). Dinghy skips rules with missing labels |

Assignment and page labels run in the first message's transaction and don't run again when a conversation reopens. A worker checks for long waits separately. If business hours are on, only those hours count.

### Saved replies

Saved replies are the team's own answers to common questions, which an operator inserts in the composer by typing `/`. `GET /v1/operator/workspaces/{workspaceId}/saved-replies` lists them by `shortcut`, with `id`, `body` in Markdown and `updatedAt`. Any member, and any API key, reads them, and MCP has `list_saved_replies`, so a bot can answer in the team's words. A body can hold variables such as `{{ firstName | default: "there" }}`, which the operator app fills in for the visitor and the API returns as written.

With a session, any member adds one with `POST .../saved-replies` and `{ "shortcut", "body" }`, changes one with `PATCH .../saved-replies/{savedReplyId}` and either field, and deletes one with `DELETE`. A shortcut is 1 to 32 lowercase letters, digits and dashes, starts with a letter or a digit, and is unique in the workspace: a second one answers 409 `saved_reply_shortcut_taken`. A body is 1 to 5,000 characters. A workspace keeps up to 200, and the next answers 409 `saved_reply_limit`. API keys cannot change them.

### Help articles

Help articles are the team's answers that visitors read in the widget and on the [public help center](help-center.md). `GET /v1/operator/workspaces/{workspaceId}/articles` lists them in the team's order. Each entry has `id`, `locale`, `groupId` (the same in each translation), `categoryId`, `title`, `description`, `url` (null until it is public), `helped` and `notHelped`, `publishedAt` (null for drafts) and `updatedAt`. `GET .../articles/{articleId}` also returns the Markdown `body`. `?locale=fr` keeps one language. `?q=` with up to 200 characters returns up to 10 articles matching at least one search term, best first. Members can read all articles. API keys can read only published articles and get 404 for drafts. MCP provides `search_help_articles` and `get_help_article`.

You need an owner or admin session to write. To create an article, call `POST .../articles` with `{ "title", "body", "isPublished" }`, and `description`, `locale`, `categoryId` or `translationOf` if you want. Send any of them but `locale` and `translationOf` to `PATCH .../articles/{articleId}` to update it. Use `DELETE` to remove it. A title has 1 to 300 characters, a description up to 500 and a body 1 to 200,000. Adding an article beyond the workspace limit of 2,000 returns 409 `article_limit`. API keys cannot change articles, but the MCP tool `draft_help_article` saves a draft for a person to publish.

The widget reads the published ones with `GET /v1/widget/{key}/articles`, with `?q=` for a search and `?locale=` for the reader's language, and `GET /v1/widget/{key}/articles/{id}`. They need an allowed `Origin` and no visitor token, so reading an article creates no visitor. The widget shows the help button when `hasArticles` is true. Browsers can cache this setting for 5 minutes, so an open page may need a reload.

#### The public help center

These routes are under `/v1/operator/workspaces/{workspaceId}/help-center` and need a session. Members can read, and owners and admins can write.

| Route | What it does |
|---|---|
| `GET /` | The settings, the categories, and how many addresses of an old help center it holds. `center` is null before the first save |
| `PATCH /` | Changes `name`, `slug`, `isPublic`, `isIndexed`, `defaultLocale`, `hostname`, `folderUrl` or the parts of `design` it names. A domain removes the folder, and a folder removes the domain. A `slug` in use answers 409 `help_name_taken`, and words that bring the saved design over 60 languages answer 409 `language_limit`. More than 60 in 1 request answer 400 |
| `GET /preview` | The home page, or an article with `?page=article`, as HTML. `?design=` takes changes to the design, which it shows without saving them: JSON, compressed with raw DEFLATE and encoded in base64url, up to 12,000 characters |
| `POST /domain/check` | Looks for the domain's DNS records now, and connects the domain when one is there. `isLive` says whether the domain opens this help center over HTTPS |
| `POST /categories`, `PATCH /categories/{categoryId}`, `DELETE /categories/{categoryId}` | Adds, renames or deletes a category or a section. The 501st answers 409 `category_limit` |
| `PUT /order` | Sets the order of a list of categories or articles |
| `POST /images` | Stores an image of up to 5 MB, and returns `markdown`, `url`, `width` and `height`. A body shows it as `![words](<markdown>)`, such as `![Button](image:<id>)` |
| `GET /searches` | The searches of the last 90 days that found no article, the most frequent first |
| `GET /old-pages`, `POST /old-pages/check` | How the addresses of the old help center compare with the pages here, how many forward from the old tool's domain, and a new comparison |

The public pages, `/sitemap.xml`, `/llms.txt` and the readers' MCP server are described in [Help center](help-center.md#for-ai-agents-and-search-engines).

### Quotes, edits and deletes

A send can quote one earlier message of the same conversation: pass its ID as `replyToMessageId` in the body of a text reply or the widget's send, in the query of an image upload, or to the MCP `reply` tool. It must be text or an image that was not deleted, or the send answers 400 `invalid_reply_to`. Every message then has `replyTo`, null or `{ id, authorName, fromVisitor, text, hasImage, image }`. `text` is the quoted message's whole text with its line breaks, with its Markdown marks removed. `image` is `{ url, width, height }` when the quoted message is an image, with a signed URL that expires as an [attachment's](#images-and-files) does, and null otherwise or once the image was removed. When the quoted message is deleted later, `id` is null and `text` is empty: show "Original message deleted". The widget API gives an operator's first name as `authorName`, and null for the visitor's own message.

`PATCH /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/messages/{messageId}` with `{ "body" }`, and a note's `mentions`, changes the text of the signed-in operator's own text reply or note, and sets `editedAt`. A visitor reading the reply in chat does not prevent an edit. The server returns 409 `message_seen` if Dinghy sent the reply by email or in a transcript, or is sending it now. The same limit applies once the reply is 30 days old because the delivery records may have expired. A reply email still waiting reads the text when it goes, so it carries the edit. Nobody edits a visitor's message, and API keys and MCP cannot edit.

`DELETE` on the same path deletes a message: an operator deletes their own, and an owner or admin deletes anyone's, a visitor's too, such as a pasted card number. The row stays, so positions, receipts and quotes keep working: `deleted` is true, and `body` and `attachment` are null in every answer and webhook, and `body` is null in the export. Its image or file goes from storage as other deleted ones do. API keys cannot delete.

An edit adds a `message.updated` event and a delete a `message.deleted` event, in the same transaction. The widget's stream and message list send the message again at that event's position, with its `seq` unchanged, so a client replaces its copy by `id` and keeps sorting by `seq`.

A message has `via`: `api` or `mcp` for a key's reply, `draft` for a draft an operator sent, `email` for a visitor's message that came as a [reply by email](#replies-by-email), and null otherwise. A message that an [outbound message](#outbound-messages-and-contacts) became keeps its `via` and has `outboundId`, the outbound message's ID, and `sender`: `"team"` or `{ operatorId, name }` when the visitor saw the workspace or a member rather than its author, and null otherwise. A visitor's answer with a button has `button: { value, label }`, and its `body` is the label. `outboundId`, `sender` and `button` are null on every other message, and `message.created` webhooks and `wait_for_events` carry them too. Only a message with `via: "email"` has `fromAddress`: the address the email came from, lowercased, or null when it was the visitor's email. `readAt` is when the visitor's read position first passed a reply, null before that and for replies read before this field existed. `GET .../messages/{messageId}/receipt` returns `readAt` and `emailedAt`. The latter is when the first email or transcript containing this reply went out.

If no email carrying the reply succeeded, the receipt includes the latest recorded failure as `emailFailure` with `deliveryId`, `failedAt`, `attempts`, `reason` and `isRetrying`, which is true while another email that can carry the reply is on its way. The reason is one of `suppressed`, `rejected`, `policy`, `authentication`, `timeout`, `connection`, `temporary` or `unknown`. Older failures return `unknown`. The visitor can still read the reply in chat.

`POST .../messages/{messageId}/email-retry` sends the failed email again, as a reply email or as a transcript. It takes an operator's session, not an API key. It adds a `reply_email.requested` or `transcript.requested` event, and the worker sends the email at least once. A second request while an email waits answers 200 and sends nothing more. It answers 409 with one of these codes:

- `email_not_failed`: no email for this reply failed, one went out since, or the visitor read the reply in the chat.
- `no_email`: the visitor gave no email.
- `email_stopped`: the visitor turned these emails off.
- `email_limit`: the visitor got 5 emails in the last 24 hours.
- `reply_emails_off`: the workspace sends no emails for unread replies.
- `email_unavailable`: the server sends no email.

## Visitors

The operator API's `Conversation` describes the visitor: `name`, `email`, `userId`, `attributes` (the custom attributes your site signed), `blocked`, `device` (such as `"Chrome on macOS"`), `lastPage`, `lastSeenAt`, `country` (ISO 3166-1 alpha-2) and `timeZone` (IANA), the last two from the widget's beat. The conversation also has `pageContext`: what the page last sent with `Dinghy.setContext()`, or null. Your site does not sign it, so anyone can change it in their browser. Treat it as a hint, never as proof. A conversation's messages also answer `visitorOnline`: true while the visitor has a widget stream open, and null when the server cannot tell.

`POST /v1/widget/{key}/page` with `{ "page", "title" }` reports the page the visitor is on. The widget sends it only for a visitor who has chatted, when it loads and when the address changes. The server keeps the origin and path, never the query string or `#` part, up to 2,000 characters, and the title on one line, up to 200 characters. It stores nothing for a visitor with no conversation, and a host token sent here never creates a visitor. Each report adds a row to the visitor's page journey, unless it repeats the newest row's address, in which case it only fills in a new title. A visitor keeps the newest 100 rows, and the worker deletes rows after 90 days. The widget's `GET /v1/widget/{key}/me` answers `chatted`, true once the visitor has a conversation.

`POST /v1/widget/{key}/context` with `{ "locale", "context": { ... } }` sends the widget's language, `en`, `fr`, `es`, `de` or `pt`, and what the page set with `Dinghy.setContext()`. Either may be left out, but not both. `context` holds at most 20 keys of 1 to 40 characters, each with a string of up to 200 characters, a number, `true`, `false` or `null`. Each report replaces the last one. The widget sends it on each page load for a visitor who has chatted, and again after the first message, and the server keeps it only for a visitor who has a conversation. It goes with the visitor's last conversation, as the page journey does. The visitor's `locale` sets the language of their reply emails, transcripts and chat page, and the inbox shows it on the conversation's `visitor`.

`POST /v1/widget/{key}/beat` with `{ "tab", "page", "title", "referrer", "timeZone" }` says a tab of the site is open, for the live view. The loader sends it on load, once a minute while the tab shows, and when a chat starts, with the visitor's token when they have one. `tab` is 6 to 32 lowercase letters and digits that the page keeps in memory only. The server keeps the page's origin and path, the title, the referrer's origin unless it is the site's own and a known time zone, looks up the country of the request's address and drops the address, and keeps the tab in Valkey for 90 seconds after its last beat, at most 2,000 tabs a workspace. For a visitor with a token, it saves `country` and `timeZone` on the visitor. It answers `{ "ok": true, "waiting", "pages" }`, where `waiting` counts the visitor's [outbound messages](#outbound-messages-and-contacts) that wait to show, so the loader fetches the chat only when one waits, and `pages` lists the live [page campaigns](campaigns.md#page) for this visitor, each `{ id, url, seconds }`. A beat never creates a visitor. `POST /v1/widget/{key}/leave?tab=` drops a tab at once, and the loader sends it with `sendBeacon`. `GET /v1/operator/workspaces/{workspaceId}/visitors/live` lists the open tabs, newest first, with `visitor` (`id`, `name`, `email`, `userId` and `conversationId`) for a visitor who has chatted, as `visitors`, and the most tabs open at once in each of the last 60 minutes, oldest first, as `lastHour`. `/visitors/live/count` counts the open tabs. Each answers null when Valkey cannot tell. A chatting visitor's `waitingSince` is the time of their message when their open, unsnoozed conversation's newest message is theirs, else null. `GET .../visitors/stats?days=7|30|90&tz=` (default 30 days and UTC) answers the site's numbers for a period, which the Analytics page shows. A period runs from the start of the day, `days - 1` days ago, in `tz`, to now, as for analytics below. It holds `visits`, `pageViews` and `chats` (the conversations visitors started, without the welcome chat and test visitors), and `previous` with the same three counts for a period of the same length just before, or null when the stored hours do not reach back to its start, `peak` (`{ count, at }`, the minute with the most tabs open at once, or null), `series` (the visits per day in `tz`, oldest first), and the top 8 `pages` (`{ page, title, count }`) and `referrers` (`{ referrer, count }`, with null for none). A visit is a new tab with no referrer or one from another origin, and a page view a new tab or a page change in one. The beats count each hour in Valkey, at most 200 distinct pages and 200 referrers an hour, and the worker copies the hours to Postgres within about a minute and keeps them 182 days.

`POST /v1/widget/{key}/typing` with `{ "draft" }`, up to 2,000 characters, passes a visitor's unsent words to the workspace's open operator apps, which get it as a `notice`. It stores nothing, and does nothing for a visitor with no open conversation, a blocked visitor, or a workspace whose `typingPreview` is off. Owners and admins change that with `PUT /v1/operator/workspaces/{workspaceId}/widget/typing-preview` and `{ "enabled" }`, and the appearance answers `typingPreview`, so the widget sends nothing when it is off.

`GET /v1/operator/workspaces/{workspaceId}/contacts` lists the visitors who have a conversation, newest seen first, or with `sort=firstSeen` newest first. `q` matches the name, email or user ID, and `limit` is 1 to 100. `hasChatted=false` adds the people who have no conversation: those your server created, a signed-in user your site identified, and those you sent an outbound message to. `filter` keeps the contacts that match a [condition](outbound-messages.md#unless), as JSON text, such as `filter={"field":"attributes.plan","op":"eq","value":"pro"}` URL-encoded. Each contact has `company` (the signed `company` attribute), `country`, `timeZone`, `lastSeenAt`, `createdAt`, `conversationCount` and `pictureUrl` (on Dinghy Cloud, the founder's picture on the new workspace's founder contact, and null for everyone else), and the answer's `next` goes in `before` for the next page. `GET .../contacts/export` downloads them all as CSV, with every cell that a spreadsheet would read as a formula starting with a quote mark. `GET .../contacts/{visitorId}` adds `online` (null when the server cannot tell), `attributes`, `pageContext`, the team's private `note`, the pages, and every conversation with `messageCount`, `assigneeName`, `closedBy` (the member or API key that closed it, null while open or when the visitor closed it) and `firstReplySeconds`. `PATCH` on it changes `note`, and for a visitor your site did not sign in, `name` and `email`. A signed-in visitor's name and email answer `signed_in`. The email of someone who wrote to the support address answers `email_only`, because replies go there. `emailOnly` marks them. Owners and admins `DELETE` a contact with all their conversations, messages and images.

A conversation's messages answer `visitorPages`: the visitor's newest 20 pages, newest first, each with `path` (origin and path), `title` (null when the page had none) and `viewedAt`. They also answer `welcome`, which is null except on Dinghy Cloud's welcome chat (see [Architecture](architecture.md#core-and-ee)). On the new workspace's side, `welcome` is `{ "with": "founder", "pictureUrl" }`, and the conversation's `visitor.pictureUrl` holds the same picture, in lists too. Every other visitor's `pictureUrl` is null. And they answer `receipts`: how far the visitor has seen the replies, as message positions. A reply at or below `readSeq` was read in the chat. Each entry of `emails` is a reply email or a transcript, with the positions of the first and last message it carried, `fromSeq` and `toSeq`, and `sent`. A reply inside a sent one's range went out by email, and one inside only failed ones' ranges was in an email that failed. A reply in none and above `readSeq` is stored only.

`GET /v1/operator/workspaces/{workspaceId}/alerts` returns the signed-in operator's alert settings and the workspace's `replyEmailDelayMinutes`. Send `PATCH` to the same path with either `{ "email": true }` to change personal email alerts or `{ "replyEmailDelayMinutes": 5 }` to change the workspace delay. Only owners and admins can set the delay. Use 1, 5 (default), 15 or 30 minutes, or 0 to turn off [unread reply emails](operator-guide.md#visitor-emails). Both requests require a session.

`GET /v1/operator/workspaces/{workspaceId}/get-started` answers which first steps are done for the signed-in member: `install`, `logo`, `widget`, `team`, `notifications` and `chat`, and `dismissed`. `POST .../get-started/dismiss` hides them for that member.

`GET /v1/operator/workspaces/{workspaceId}/conversations` answers `waiting`, the open conversations whose newest message is the visitor's and that are not snoozed, `snoozeEndsInMs`, the milliseconds until the workspace's next timed snooze ends (null with none), after which `waiting` can change with no change on the stream, and `openBy`, the open conversations for each filter: `all`, `mine` (always 0 for an API key) and `unassigned`. Each `Conversation` has `startedBy`: `visitor`, or `team` when an outbound message started it. `?startedBy=team` lists only the conversations an outbound message started and the visitor has not answered yet. They do not count in `waiting`. `GET /v1/operator/waiting` answers `waiting` for each of the signed-in operator's workspaces, for the workspace menu.

To page through the list, pass the last row’s `updatedAt` and `id` as `beforeUpdatedAt` and `beforeId`. For a live list, add `changesAfter=0` to the first page. Save `sync.cursor` and send it as `changesAfter` on the next first-page refresh with the same workspace, filter and page size. Older pages ignore this parameter.

If `sync.refreshOlder` is false, put the new first page first and keep older rows whose IDs are absent from it. If the first page has no more results, discard all older rows. When `sync` is missing or `refreshOlder` is true, fetch the older pages you still need again. Recheck older rows periodically and when a snooze ends. A read on another device or a timed snooze can change a row without an event.

To download only what changed, add `changedOnly=true` beside the saved cursor. The answer then has `sync.changed`, the IDs of the conversations that changed, and `conversations` holds only those of them that belong in the list. Remove every row whose ID is in `sync.changed`, add the rows of the answer, and sort: by `updatedAt` and `id`, newest first, or by `queueAt` and `id`, oldest first, when rows have `queueAt`. If your last page had more after it, leave out an added row that sorts after your last row. `hasMore` says nothing about the list in such an answer, so keep yours. The answer has no `sync.changed` when a change can reach more than the conversations it names, when more conversations changed than `limit`, or on an older server. Then `conversations` is the whole first page, and the paragraph above applies. Load a whole page every few minutes, after a new stream's `ready` and when a snooze ends.

Each operator has their own read position in each conversation. A `Conversation` has `unread`, true when a visitor message that is not deleted is past the signed-in operator's position, and always false for an API key. `POST /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/read` with `{ "seq" }`, a message's `seq`, moves the position forward to it, never back and never past the newest message. Only a signed-in operator calls it; an API key gets 403.

`GET /v1/operator/workspaces/{workspaceId}/conversations/search?q=` searches open and closed conversations by the visitor's name, email or user ID and by message text, ignoring case. `q` has 3 to 100 characters, and the answer has at most 50 conversations, newest activity first. A conversation found by a message has that message's text as `lastMessage.body` and `text` as its `kind`, while `fromVisitor` and `createdAt` stay those of the newest message. `matchCount` counts the messages and notes that hold the text, and is 0 for a conversation found only by the visitor's details.

`GET /v1/operator/workspaces/{workspaceId}/analytics?days=30&tz=Europe/Paris` answers support numbers for any member and any API key. `days` is 7, 30 or 90, and `tz` is an IANA time zone, by default `UTC`. The period runs from the start of the day, `days - 1` days ago, in `tz`, to now, and every number is about the conversations that started in it: `started`, `startedByTeam` (those of `started` that an outbound message started), `closed` (closed now), `answered`, `firstReply` with `medianSeconds`, `p90Seconds` and `fast` (how many of `started` got a first reply within 5 minutes), `perDay` (one `{ date, conversations }` per day, oldest first), `repliers` (conversations by who sent the first reply, most first: `{ kind: "operator", operatorId, name }`, `{ kind: "api_key", apiKeyId, name }`, or one `{ kind: "former" }` for deleted operators, each with `conversations`) `hours` (7 rows, Monday first, of 24 counts by the hour each conversation started) and `labels` (conversations by each [label](#labels) they have now, most first: `{ labelId, name, color, conversations }`, leaving out labels on none), `ratings` (counts of conversations by latest [rating](#ratings), `{ good, bad }`), and `previous`, with `started` and `firstReply` (`medianSeconds` and `fast`) for a period of the same length just before, which ends `days` days ago, to compare with. A first reply is the first message from an operator or an API key after the visitor's first message, timed from that message, so a conversation the team started waits only once the visitor writes. The numbers come from the stored conversations and messages; nothing tracks visitors for them. On Dinghy Cloud, the welcome chat counts nowhere, and [test visitors](#install-and-test-visitors) count nowhere either.

## Replies by email

On a server with `INBOUND_EMAIL_DOMAIN` and a receiver set (see [Replies by email](replies-by-email.md)), each reply email and transcript has `Reply-To: "<workspace name>" <reply+<workspace>.<token>@<INBOUND_EMAIL_DOMAIN>>`, with the name quoted or encoded as it needs, where the workspace is its ID in hex with no dashes and the token is 25 characters of lowercase letters and digits. The server stores only the token's hash, with the conversation and the visitor. The address works until 90 days after its last use and goes with its conversation, and exports leave it out, as they do chat links. Its emails start with a marker line, "Write your reply above this line" in the visitor's language. When a reply email carries replies from several of the visitor's conversations, its address goes to the conversation of the newest reply.

The mail forwarder posts each email to `POST /v1/inbound-email` as the raw message, up to 25 MB, with a `Content-Length` and `Dinghy-Inbound-Signature: t=<unix seconds>,v1=<hex>`. The hex is the HMAC-SHA256 of the time, a dot and the body's bytes under `INBOUND_EMAIL_SECRET`, as [webhooks](webhooks.md#webhooks) sign, and the time must be within 5 minutes of the server's. The server refuses a request without a `Content-Length` with 411 `length_required` and a larger one with 413 `too_large`, and checks the signature's age and how many emails it holds, all before it reads the body. It checks the signature itself before it parses the email. It answers:

- 200 `{ "ok": true }` when it took the email, when it had already taken it, and when it dropped an automatic answer (one with `Auto-Submitted` other than `no`, `Precedence: bulk` or `list`, or a common out-of-office subject) or an email with no sender.
- 401 `bad_signature`, 411 `length_required`, 413 `too_large` for an email over 25 MB or with more than 100,000 characters of text, 404 `not_found` when no recipient in `To`, `Cc` or a delivery header (`Delivered-To`, `X-Forwarded-To`, `X-Original-To`, `Envelope-To` or `Received`) is a current reply address or a workspace's support address, or its workspace was deleted, 403 `blocked` for a blocked visitor and `suspended` for a suspended workspace, 402 `payment_required` or `read_only` for a workspace that waits for payment or is read-only, 429 `too_many_requests` past 20 emails to one address in an hour, and 503 `busy` when 4 emails are being received or the image queue is full. A forwarder retries on 429 and 503, and refuses the email on the other errors.

The email becomes the visitor's messages in the address's conversation, never in another, and reopens it when it is closed, as a widget message does. They alert the team and go to webhooks like any visitor message, with `via: "email"`. Up to 5 attachments come first, one message each, with the same checks and limits as `POST /v1/widget/{key}/uploads`, and `visitorFiles` decides whether files other than images go in. An inline image under 16 KB, one inside the HTML such as a signature logo, is skipped, because it would come with every answer. A larger one, such as a pasted screenshot, counts as an attachment. The text comes last: the plain text part, or the HTML part made into text with its entities decoded. It is cut where the quote of the marker starts: the marker as a whole line, once quote marks go, and the block of lines just above it when that block names the quote, such as "On Monday, Acme wrote:" or Outlook's `From:` and `Sent:` lines, in any language the widget speaks. Any other block, such as "Order: 1042", is the visitor's text and stays. Without the marker it stays whole. Text longer than a message goes in as consecutive messages of up to 10,000 characters each, split at a paragraph or line break when one is near, and at most 10 of them. When an attachment is left out, a note in the visitor's language says so at the end of the text, as part of its `body`. Their `clientId` is `email:` and the SHA-256 of the email's `Message-ID`, or of the whole email when it has none, with `:1` to `:5` for the attachments and `:text1`, `:text2` and on for the text, so the sender's retry adds nothing. A `From` other than the visitor's email is taken, and goes in `fromAddress`.

### Email that starts a conversation

Each workspace can have one support address in the form `reply+<workspace>.<token>@<INBOUND_EMAIL_DOMAIN>`. Forward your support email to it. `GET /v1/operator/workspaces/{workspaceId}/email-inbox` returns `{ isAvailable, address }`. `isAvailable` is false unless the server both sends and receives email. `address` is null when forwarding is off or unavailable. `POST` creates a new address and disables the old one. It returns 409 `email_not_available` if the server can't do both. `DELETE` disables the address. All three routes require an owner or admin session. The address doesn't expire.

An email to it comes in through the same two routes and with the same rules for its text and attachments. The sender's address decides whose conversation it is: Dinghy makes a contact for it on the first email, and later emails go to that contact's open conversation, or reopen the newest closed one. The contact is never a visitor who gave that email in the chat or a signed-in user, because anyone can write any address in `From`. The subject goes first in the text, unless the email answers another one. Beyond the errors above:

- An email from the address in `MAIL_FROM`, or from the workspace's [sender address](#sender-address), is dropped with a 200, so the server's own alerts start nothing.
- The support address accepts up to 20 emails per sender and 300 per workspace each hour. Further requests return 429.
- Dinghy accepts Gmail's automatic forwarding confirmation email.

If the workspace's email delay is Never, Dinghy uses a 5-minute delay for replies to contacts who wrote to the support address.

### Sender address

A workspace can send its emails to visitors from its own domain, on a server with `SHIPMAIL_SENDER_API_KEY` and `SHIPMAIL_SENDER_WEBHOOK_SECRET` set. The routes are under `/v1/operator/workspaces/{workspaceId}/sender-address`, and all of them require an owner or admin session.

- `GET` returns `{ isAvailable, isRestricted, sender }`. `isAvailable` is false on a server without the settings. `isRestricted` is true while bounces or spam reports limit the workspace's emails. `sender` is null before the setup, and then `{ address, name, status, records }`. Each record has `type`, `host`, `value`, `priority` and `isFound`. The `status` is `waiting` until every record is found, then `ready`, or `broken` when a record is gone later.
- `POST` with `{ address, name }` starts the setup and returns the same body, with all the DNS records. It returns 409 `email_not_available`, `sender_address_exists`, `sender_domain_taken` when another workspace proved the domain, or `sender_domain_invalid`. A workspace can start 10 setups an hour.
- `POST /check` looks for the records now. Shipmail allows one check a minute for the whole server. Past that, the answer is what the last check found.
- `POST /test` emails the signed-in operator from the address. It returns 409 `sender_not_ready` unless the status is `ready`. A workspace can send 10 tests an hour.
- `DELETE` removes the address. A new setup needs new DNS records.

All of them but `GET` and `/test` answer 502 `sender_unavailable` when Shipmail does not answer, and nothing changes. `/test` answers the same when Shipmail refuses the email.

Shipmail's webhook posts bounces and spam reports to `POST /v1/sender-events/shipmail`, signed under `SHIPMAIL_SENDER_WEBHOOK_SECRET` as [below](#through-shipmail). The server reads `message.bounced` and `message.complained`, and answers 200 to any other event.

### Through Shipmail

On a server with `SHIPMAIL_API_KEY`, `SHIPMAIL_WEBHOOK_SECRET` and `SHIPMAIL_MAILBOX_ID` set, Shipmail's webhook posts its JSON events to `POST /v1/inbound-email/shipmail`, up to 256 KB. `X-Shipmail-Signature` is the hex HMAC-SHA256 of `v1=`, the time in `X-Shipmail-Timestamp`, a line break and the body's bytes, under `SHIPMAIL_WEBHOOK_SECRET`, and the time must be within 5 minutes of the server's. The server checks both before it parses the event, and answers 401 `bad_signature` when either is wrong. It answers 200 `{ "ok": true }` to any event but `message.received` for the mailbox `SHIPMAIL_MAILBOX_ID`, and does nothing else with it.

For that event, the server downloads the raw email with `GET /mailboxes/{id}/inbox/messages/{email_id}/raw`, up to 25 MB, and takes it as `POST /v1/inbound-email` does. It then moves the message to Trash, deletes it and answers 200 when it took the email, dropped it as an automatic answer, or refused it for good, such as for a blocked visitor (403 `blocked`), an unknown address (404) or an email over the limit (413). For an unpaid or suspended workspace, which the raw route answers with 402 or 403 `suspended`, it keeps the message and answers 200, so nothing is lost and Shipmail stops retrying. The email comes in by itself after the workspace opens again, within a minute or two once the worker's hourly sweep has seen it, and the worker deletes it from the mailbox after 90 days if it never does. It keeps the message when the intake answers 429 `too_many_requests` or 503 `busy`, and answers the same, so Shipmail retries. A download, a move or a delete that fails answers 500, and Shipmail retries the event. A retry adds nothing, as the `clientId` comes from the email's `Message-ID`, and a retry after the delete finds no message and answers 200. The worker also sweeps the mailbox with `GET /mailboxes/{id}/inbox/messages` when it starts and once an hour, so a reply whose webhook delivery failed comes in within about 70 minutes of its arrival.

## The widget's look

`GET /v1/operator/workspaces/{workspaceId}/widget` answers the widget's settings to any member and to a Full access key. Owners, admins and Full access keys replace them with `PUT` on the same address, with every field:

| Field | Value |
|---|---|
| `title`, `greeting`, `away` | The widget's own words, at most 40, 200 and 200 characters on one line, or null for Dinghy's |
| `primary`, `accent` | A full hex color, such as `#0b2239`, or null for Dinghy's |
| `position` | `left` or `right` |
| `theme` | `light`, `dark` or `auto`, which follows the visitor's device |
| `launcher` | `bubble`, `label`, `square`, `boat` or `hidden` |
| `radius` | The corners in pixels, a whole number from 0 to 24 |
| `mascot` | Whether an empty chat shows the gull |
| `emailAsk` | `off`, `after_first` or `before_first`: when a signed-out visitor is asked for an email |
| `transcript` | Whether a visitor with an email gets the conversation by email 5 minutes after it closes, when someone on the team replied since the last transcript. A reopen within the 5 minutes cancels it, and a later close sends only the messages since the last transcript the visitor got |
| `rating` | Whether the widget asks a visitor for a [rating](#ratings) when a conversation closes after a reply |
| `sound` | Whether the widget plays a short sound for a reply that arrives while the chat is closed or its tab is hidden |
| `language` | `en`, `fr`, `es`, `de` or `pt` for the widget's own words, or `visitor` for the first of the browser's languages that it speaks. The tag's `data-locale` wins over it |

Both answer the settings with `logoUrl` and `team`: up to 3 members who sent the latest replies, each with an `id` that matches the `authorId` on their replies, a first name and a picture's address. `PUT .../widget/logo` sets the logo from the raw body, a PNG, JPEG or WebP of at most 2 MB, and `DELETE .../widget/logo` removes it. No API key can reach the logo routes.

`GET /v1/widget/{key}/appearance` answers the same, with no `Origin` check, because the widget shows all of it. Any site may read it. It caches for 5 minutes, so a saved change reaches sites within 5 minutes, and it answers 304 to a matching `If-None-Match`. A workspace whose widget is off, or an unknown key, answers 404. `GET /v1/widget/{key}/presence` answers only `online`, `members`, `canEmail`, `emailReplies` and `replySeconds`. `canEmail` says whether the server sends email, and `emailReplies` is also false when the workspace never emails unread replies. `members` lists the members online now, who are not away, by the same hash as `authorId` on their replies, so the widget can mark their faces. `replySeconds` is the 30-day median first reply time while `headerStatus` is `reply_time` and someone is online, and null otherwise. Only an open chat asks for presence, every 30 seconds, so a page view never computes it. The appearance's `faces` are the header's candidates: every member for `headerFaces` `online`, latest repliers first, which the widget cuts to those online, the latest repliers for `repliers`, and the chosen members for `chosen`.

### Business hours

`GET /v1/operator/workspaces/{workspaceId}/business-hours` answers the team's business hours, to any member and to a Full access key, or null when nobody saved them, which means off. Owners, admins and Full access keys replace them with `PUT` on the same address and `{ "enabled", "timeZone", "week" }`. `timeZone` is an IANA name, such as `Europe/Paris`. `week` has a key for each day, `mon` to `sun`, each with up to 3 ranges such as `["09:00", "18:00"]`, in order and apart. A range may end at `24:00`, and a day with none is closed. The appearance answers `hours` with `timeZone` and `week` while they are on, and null while they are off. Outside them the widget shows the away message and when the team is back, in place of the presence or reply-time line, and asks for an email: before the first message, or after it for a visitor who has chatted. A time zone that the visitor's browser does not know turns the hours off there. It needs no other request.

A message in the widget API has `fromBot`, true for a reply sent with an API key, `authorId`, a hash that tells authors apart and names none, `authorName`, the operator's first name or the key's name, and `authorPictureUrl`. A deleted account's replies keep the name "Former team member" and have no picture. These fields are null for the visitor's own messages. On a reply that an outbound message became, they name who the visitor sees: the member, or the workspace's name and logo for `sender: "team"`. `outboundId` is the outbound message it came from, so the widget drops its own copy, and `button` is the `{ value, label }` a visitor's answer chose. Both are null on other messages.

An operator sets their picture with `PUT /v1/operator/me/picture` and the raw body, a PNG, JPEG or WebP of at most 2 MB, and removes it with `DELETE`. The server cuts it to a 128-pixel square. `GET /v1/operator/me` and the members list answer `pictureUrl`, and `GET /v1/pictures/{operatorId}` serves it to anyone.

## Live updates

A client receives with server-sent events. `GET /v1/widget/{key}/stream` and `GET /v1/operator/workspaces/{workspaceId}/stream` send:

- `message` (widget) or `change` (operator) events, whose `id` is the new cursor. A `change` for a new message has `fromVisitor`, true when the visitor wrote it. An edited or deleted message comes again as a widget `message`, and as a `message.updated` or `message.deleted` operator `change`,
- `ready` once the stream has caught up,
- `resync` when the client must load everything again, such as after a restore, or when an operator stream opens more than 100 changes behind,
- `close`, with a reason, before the server ends the stream,
- on the operator stream, a `campaign.updated` `change` when a [campaign](#campaigns) is created, saved, paused, resumed or ended,
- on the operator stream, `notice` events with no `id`: `{ "kind": "typing", conversationId, visitorId, draft }` while a visitor types, with an empty `draft` when they stop, `{ "kind": "bot_typing", conversationId, name, typing }` while an API key's bot writes, and `{ "kind": "receipts", visitorId }` when a visitor read replies or a reply email went out. A notice can be lost, so treat it as a hint to load again,
- on the widget stream, `notice` events with no `id`: `{ "kind": "typing", name, typing }` while an API key's bot writes a reply, and with `typing: false` when it stops, and `{ "kind": "outbound" }` when the visitor's [outbound messages](#outbound-messages-and-contacts) change.

Pass the last cursor when you reconnect, and the stream replays what you missed or sends `resync`. A stream lasts at most 15 minutes, and it sends a heartbeat every 25 seconds. The widget reads it with `fetch`, because `EventSource` cannot send a bearer token. [Architecture](architecture.md#messages-events-and-cursors) explains cursors.

## API keys

An API key lets a script or an AI agent work in one workspace without a person's session. An owner or admin creates one in **Settings > API & webhooks**, and gives it a name, such as "Support bot", a level and a reply mode. The token, which starts with `dk_`, shows once. Store it like a password. Dinghy keeps only its hash. An MCP client can instead get a token in the browser, with [OAuth](mcp.md#oauth). Such a connected app is a key too, and everything in this section applies to it.

Send it as a bearer token. It needs no `Origin`, because a browser never sends this header on its own:

```sh
curl https://chat.example.com/v1/operator/workspaces/WORKSPACE_ID/conversations \
  -H "Authorization: Bearer dk_..."
```

A key works in its own workspace only, at the access level chosen when it was made. There are two, which the operator app calls **Chats** and **Full access**, and the API calls `conversations` and `setup`, in `level`, in OAuth scopes and in the OpenAPI enums. **Chats**, the default, has a member's permissions. It can:

- list, search and read conversations, with the visitor and the page journey (`?assignee=none` lists the unassigned ones; a key is assigned nothing, so `assignee=me` answers 400),
- reply with text or an image, as its reply mode says, write notes, hand a conversation to people and show that it types (see [Bots](mcp.md#bots-reply-modes-drafts-notes-and-handoff)),
- close, reopen, snooze, assign and label a conversation,
- send [outbound messages](#outbound-messages-and-contacts) and create or update contacts by user ID,
- read [campaigns](#campaigns) and their results, send a live campaign to one person, and track server events,
- read contacts and the visitors on the site now, through [MCP](mcp.md#mcp), and the analytics, the [saved replies](#saved-replies), the published [help articles](#help-articles) and the [labels](#labels), and stream events from [`GET /v1/events`](webhooks.md#events-for-api-keys).

**Full access** can do all of that, and set the workspace up: the [campaigns](#campaigns) and their settings, the [webhooks](webhooks.md#webhooks) (list, add, change, delete, replace a secret, send a test, read and replay the deliveries), the widget's look, and the [install routes and test visitors](#install-and-test-visitors). It lets an agent, such as a coding agent working on your site, connect Dinghy by itself. To let an agent set up Dinghy, create a Full access key.

A route that every key can call lists `apiKey` in its OpenAPI `security`, and a route that only a Full access key can call lists `setupKey`. Both also list `oauth`, with the scope that an [OAuth token](mcp.md#oauth) needs. A Chats key on such a route answers 403 `forbidden`. Every other route, such as members, keys, billing, export, deleting the workspace, sending or discarding a draft, giving a conversation back, pausing bots or `/v1/operator/me`, answers 403 `forbidden` to any key: no key can create, list or revoke keys, and no key reads the signing secret. MCP lets every key read some of what those routes answer: `list_drafts`, `list_members` (names, roles and who is online, never emails), `get_contact`, `list_contacts`, `search_contacts` and `get_live_visitors`. Another workspace's routes answer 404. An unknown, expired or revoked key answers 401. Each key may send 300 requests a minute, across the API, MCP and the event stream, and over that it gets 429 with `Retry-After`. An address that sends more than 120 invalid tokens in a minute gets 429 for the rest of it. On Dinghy Cloud, a key holds up to 10 event streams and `wait_for_events` calls at once.

`POST .../api-keys` takes `name`, `level` (`conversations` or `setup`), `replyMode` (`send` or `draft`, by default `draft`), `rewritesDrafts` (whether its bot answers [Ask to change](mcp.md#ask-to-change), by default false) and `permissions`, a list, empty by default. The permissions are `send_as_member`, which the operator app calls **May send as a member**: the key may send outbound messages with a member's name and picture, and `send_email`, called **May email visitors**: the key may send outbound messages with `sendEmail: true`, which the reply email to the contact's address carries. `PATCH .../api-keys/{keyId}` changes `name`, `level`, `replyMode`, `rewritesDrafts` or `permissions`, and `DELETE` revokes the key or disconnects the app. Only owners and admins call them, with a session. The key list answers each key's `level`, `replyMode`, `rewritesDrafts`, `source` (`static` for a key made in Settings, `oauth` for a connected app), `client` (null for a key, else a connected app's `kind`, `host` and `local`: `cimd` names the host that published the app, `dcr` the host or scheme it returns to, and `local` is true when that is the user's own computer), `createdByName` (who made the key or approved the app), `permissions` and `lastUsedAt`.

A reply sent with a key has `authorApiKeyId` set and `authorOperatorId` null, and `authorName` is the key's name. Visitors see the key's name on it, with a bot icon. Revoking a key in Settings stops it at once, and its old replies keep its name. Settings shows when each key was last used.

A token names its workspace: it is `dk_`, the workspace's ID, a dot, and a random part.

## OAuth

<a id="discovery"></a><a id="clients"></a><a id="scopes-and-levels"></a><a id="consent"></a><a id="tokens"></a><a id="where-a-token-works"></a>[OAuth](mcp.md#oauth) has the discovery addresses, how a client registers, the scopes, the consent page and the tokens.

## Bots: reply modes, drafts, notes and handoff

<a id="reply-modes-and-drafts"></a><a id="ask-to-change"></a><a id="human-handling"></a><a id="handoff"></a><a id="notes-from-bots"></a><a id="pause-all-bots"></a><a id="typing"></a>[Bots](mcp.md#bots-reply-modes-drafts-notes-and-handoff) has the routes that let an API key's bot answer chats while people stay in control.

## Events for API keys

[Events for API keys](webhooks.md#events-for-api-keys) has the event stream at `GET /v1/events`, for a bot with no public address.

## Outbound messages and contacts

An outbound message is a message from the team to one visitor, which may exist before any conversation. [Outbound messages](outbound-messages.md) explains when one shows, when it becomes a conversation and every status, with recipes. These routes are under `/v1/operator/workspaces/{workspaceId}`, for any API key and for members with a session.

| Route | What it does |
|---|---|
| `POST /outbound-messages` | Sends one to one visitor. It answers 201 with `{ outboundMessage }`, and 200 with the first one for a retry with the same `clientId` or a `dedupeKey` the visitor already has |
| `GET /outbound-messages` | Lists them, newest first, by `visitorId`, `userId`, `dedupeKey`, `status`, `apiKeyId` and `campaignId`, with `limit` (1 to 100, 50 by default). It answers `{ outboundMessages, next }`, and `next` goes in `cursor` |
| `GET /outbound-messages/{id}` | Reads one |
| `POST /outbound-messages/{id}/cancel` | Cancels one that the visitor has not read, and answers it as it is now |
| `POST /outbound-messages/cancel` | `{ "visitor": { "userId" } or { "id" }, "dedupeKey" }` cancels the one that the visitor's `dedupeKey` names. `outboundMessage` is null when there is none |
| `GET /contact-fields` | The attributes and events of the 1,000 contacts seen last, A to Z, as `{ attributes, events }`. Each is `{ name, contacts }`, with `lastSeenAt` for an attribute and `lastAt` for an event. Every member and key reads it |
| `PUT /pinned-details` | `{ "name", "pinned" }` pins the contact detail with that name, so the whole team sees it first, or unpins it. It answers `{ pinnedDetails }`, the names in the order they show. `GET /v1/operator/me` has the same list for each workspace. Any member can with a session, and API keys cannot. A workspace pins up to 20, and the next answers 409 `pin_limit` |
| `PUT /contacts/by-user/{userId}` | Creates or updates a contact by your user ID, with `name`, `email` and `attributes`. It answers 201 with a new contact, 200 otherwise, as `GET /contacts/{visitorId}` does |

A send's body has `clientId`, `visitor` (`{ userId, name?, email?, attributes? }`, which creates or updates the contact, or `{ id }`), `body`, and the optional `buttons`, `sender`, `assignOnReply`, `startConversation` (`on_reply` by default), `show` (`badge` by default), `ifConversationOpen` (`hold` by default), `dedupeKey`, `metadata`, `sendAt` or `delay`, `unless`, `expiresAt` or `expiresIn`, and `sendEmail` (`false` by default). A `clientId` is unique per author and never expires: a retry with it answers the first result. `metadata` is up to 20 keys of your own with text values, which come back on the message, its webhooks and the event stream, and never reach the visitor. [Send one](outbound-messages.md#send-one) describes each field and the answer.

`status` is `scheduled`, `sent`, `delivered`, `read`, `replied`, `dismissed`, `cancelled` or `expired`. `statusReason` says why a message waits or was cancelled, and is null otherwise: `open_conversation`, `open_conversation_skipped`, `human_handling`, `bots_paused`, `blocked`, `permission_revoked`, `workspace_inactive`, `unless_matched`, `cancelled_by_request` and `conversation_deleted`, and for a [campaign](#campaigns)'s message also `audience_unmatched`, `frequency_capped`, `goal_reached`, `outside_business_hours`, `outside_send_window`, `campaign_paused`, `campaign_ended` and `control_group`. [Status reasons](campaigns.md#status-reasons) says what each campaign value means.

A send answers 403 `send_mode_required` for a key in draft mode, 403 `send_as_member_required` for a member `sender` from a key without the `send_as_member` permission, 403 `send_email_required` for `sendEmail: true` from a key without the `send_email` permission, 403 `blocked`, 404 `not_found` for an unknown visitor `id`, 409 `bots_paused` for a key's send with no later send time while bots are paused, and 429 `too_many_waiting` when the visitor already has 5 that wait in no conversation. Each key may send 60 a minute, through the API and MCP together and with its campaign sends, on top of its 300 requests a minute, and over that it gets 429 `too_many_requests` with `Retry-After`.

The contact upsert sets `name` and `email`, and merges `attributes` key by key, up to 2 KB of JSON a write: a `null` value removes a key, and a key you leave out stays. A contact holds up to 200 attributes and 16 KB of them, and a write that would pass either answers 400 `attributes_full` and changes nothing. Each write carries its time, and the later write wins for each field and each attribute, whether it came from this route or from a host token, whose time is its `iat`. A change cancels the contact's `scheduled` outbound messages whose `unless` now matches, and checks the contact against the live campaigns that read a changed field.

### The widget's part

The widget reads and answers outbound messages with these routes, with the visitor's token:

| Route | What it does |
|---|---|
| `GET /v1/widget/{key}/outbound-messages` | The messages that wait to show to this visitor, oldest first: `{ outboundMessages: [{ id, body, buttons, show, read, fromBot, authorName, authorPictureUrl, authorId, createdAt }] }`. Each is checked again: one that may join the open conversation goes in it and comes on the stream instead, and a fetch makes `sent` ones `delivered` |
| `POST /v1/widget/{key}/outbound-messages/{id}/read` | The visitor saw it in the open chat. A repeat changes nothing. 404 when it is not theirs or it ended |
| `POST /v1/widget/{key}/outbound-messages/{id}/dismiss` | `{ "button": 0 }`: the visitor chose the dismiss button at that place, from 0. It records the read, and the message ends as `dismissed` |
| `POST /v1/widget/{key}/outbound-messages/{id}/click` | `{ "button": 0 }`: the visitor chose the button at that place that opens a page. It records the read and the button, and sends `outbound_message.clicked` |
| `POST /v1/widget/{key}/campaigns/{id}/show` | A [page campaign](campaigns.md#page)'s message showed on the page. It counts in the campaign's results and stores nothing about the visitor |
| `POST /v1/widget/{key}/campaigns/{id}/read` | The visitor read a page campaign's message |
| `POST /v1/widget/{key}/campaigns/{id}/press` | `{ "button": 0 }`: the visitor chose a page campaign's button at that place |

The widget's [send](#sending-without-duplicates) takes `outboundIds`, `button` and `pageCampaign` for the answer, and the [beat](#visitors) answers `waiting` and `pages`. The widget stream sends a `notice`, `{ "kind": "outbound" }`, when the visitor's outbound messages change, and the widget fetches them. A notice can be lost, so the widget fetches on its beat too.

## Campaigns

A campaign is a saved rule that sends outbound messages: who gets one, when, what it says and how often. Its definition is one JSON object. [Campaigns](campaigns.md) describes every field, the triggers, the rules and the results, with recipes. These routes are under `/v1/operator/workspaces/{workspaceId}`. A route on one campaign takes its ID, `/campaigns/{ref}`, or its key, `/campaigns/by-key/{ref}`. Every member and every API key reads them. Owners, admins and Full access keys change them, and anyone else gets 403 `forbidden`.

| Route | What it does |
|---|---|
| `GET /campaigns` | Lists them, oldest first, as `{ campaigns }`. `status` keeps one status: `draft`, `live`, `paused` or `ended` |
| `POST /campaigns` | Creates a draft from the whole definition, and answers 201 with `{ campaign }`. A key that another campaign has answers 409 `campaign_key_taken` |
| `PUT /campaigns/by-key/{ref}` | Creates a draft with this key, 201, or replaces the definition of the campaign that has it, 200. It never changes the status. Omit the body key or make it match the key in the path |
| `GET /campaigns/{ref}` | Reads one, as `{ campaign }` |
| `PATCH /campaigns/{ref}` | Replaces the parts the body gives, such as `message` or `rules`, each one whole, and checks the whole definition again |
| `POST /campaigns/{ref}/resume` | Starts a draft, or resumes a paused campaign |
| `POST /campaigns/{ref}/pause` | Pauses a live campaign: it makes no new messages, and those not sent yet wait |
| `POST /campaigns/{ref}/end` | Ends it for good. Its messages that wait are cancelled with `campaign_ended` |
| `DELETE /campaigns/{ref}` | Deletes a campaign that never sent a message, with its test messages. A live one answers 409 `campaign_live`, and one that sent 409 `campaign_sent` |
| `GET /campaigns/{ref}/results` | Its results per day in UTC and per variant, as `{ days, variants }`, from `from` to `to`, such as `2026-12-01` |
| `POST /campaigns/{ref}/send` | `{ clientId, visitor, data? }` runs a live campaign for one person |
| `POST /campaigns/{ref}/test` | With a session only: shows the message to a test visitor named after the member, and answers `{ outboundMessage, blockedBy }` |
| `POST /campaigns/estimate` | `{ audience?, trigger? }`: how many contacts the editor's choices reach |
| `GET /campaign-settings` | `{ paused, gapHours, pausedBy, pausedAt }`, the rules for every campaign, and who paused them and when |
| `PUT /campaign-settings` | Changes both. Owners, admins and Full access keys only |
| `POST /track` | Tracks a server event about a contact. API keys only |

A campaign is `{ id, status, version, definition, totals, createdAt, updatedAt, liveAt, endedAt }`. `version` goes up by one on each save. `totals` adds up its results since it started. `liveAt` is when it last went live, and `endedAt` when it ended.

To avoid overwriting a teammate’s changes, include the last `version` and `status` you read as `expectedVersion` and `expectedStatus` in a PATCH. If either supplied value differs, the server returns 409 `campaign_changed`. Read the campaign again before you retry. Omit `audience` or `variants` to keep it. Send null to clear it.

A save checks the definition, and answers 400 `invalid_request` with one line for each problem, such as an unknown variable or a `page` campaign with `show: "chat"`. A campaign's messages come from the member or key that saved it last, so a save answers 403 `send_mode_required` from a key in draft mode, `send_as_member_required` for a member `sender` from a key without the `send_as_member` permission, and `send_email_required` for `sendEmail` or `emailIfUnread` from a key without `send_email`. An ended campaign answers 409 `campaign_ended` to a save or an action. An action from a status it does not start from changes nothing, and answers the campaign as it is.

`send` skips the audience and the trigger, and keeps the frequency and the other rules. `data` fills `{{ data.<key> }}` in the text, with up to 20 keys. It answers 201 with `{ outboundMessage }`, and 200 with the message that is there for a retry with the same `clientId` or when the frequency keeps the person out. It answers 409 `campaign_not_live` for a campaign that is not live, 403 `blocked`, 404 `not_found` for an unknown visitor `id` or campaign, and 429 `too_many_waiting`. Sends count in the key's 60 outbound messages a minute.

`test` sends the message to a new test visitor, in a conversation the member can open, whatever the rules say, with no variants. `blockedBy` names what would hold a real message now, `campaign_ended`, `campaign_paused`, `outside_business_hours` or `outside_send_window`, or is null.

`estimate` answers `matching`, the contacts who match `audience` now, and `lastWeek`, those a `match` or `event` trigger would have reached in the last 7 days, or null for another trigger. Each is `{ count, more }`, and a count stops at 10,000 with `more: true`. Test visitors are left out.

`PUT /campaign-settings` answers as the `GET` does, and takes `paused`, which holds every campaign's messages with `campaign_paused` until it is false, apart from the bots' pause, and `gapHours`, from 0 to 720, 24 by default: the fewest hours between two campaign messages to one visitor, checked when a message is about to be sent. One that comes sooner is cancelled with `frequency_capped`. 0 turns it off.

`POST /track` takes `{ visitor, name, properties?, occurredAt?, id? }`. `visitor` creates or updates the contact as a send's does. `name` is up to 64 letters, digits, `_`, `.`, `:` and `-`. `properties`, up to 4 KB of JSON, fill an `event` campaign's text and are never stored. `id`, up to 100 characters, counts a repeat once. It answers `{ visitorId, counted }`, with `counted` false for a repeat. Each contact keeps one row per name with its count and its first and last time, which conditions read as `events.<name>.count` and `events.<name>.lastAt`. A member's session answers 403 `forbidden`, an unknown visitor `id` answers 404, and each key may track 600 events a minute, apart from its 300 requests.

## Imports from another chat tool

An owner or admin brings contacts, past conversations, saved replies, labels, business hours and a help center from another chat tool into a workspace. These routes are under `/v1/operator/workspaces/{workspaceId}`, for owners and admins with a session. API keys cannot call them.

| Route | What it does |
|---|---|
| `GET /imports` | The workspace's 20 newest imports, as `{ imports }` |
| `POST /imports/check` | `{ "source", "credential" }` reads a sample from the tool and answers `{ counts, sampleAppUserIds, teammates }`. `counts` are estimates, and null means unknown until the import runs. Each teammate has the `operatorId` of the member with the same email, or null. A workspace may check 60 times an hour, starts included |
| `POST /imports` | `{ "source", "credential", "bring", "appUserIdsConfirmed" }` starts an import, which runs in the worker. It answers 201 with the import, and 409 `import_running` while another one runs |
| `GET /imports/{importId}` | One import: `status` (`running`, `done`, `failed` or `cancelled`), `counts` of what it added, `skipped` (up to 200 `{ name, reason }`), `error`, and `retryAt` while the tool asked it to wait |
| `POST /imports/{importId}/cancel` | Stops a running import. What it already wrote stays |
| `GET /contacts/{visitorId}/imported` | The imported contacts that match a contact, by the same email or by a confirmed user ID, with their conversations, newest first, as `{ contacts, conversations }` |
| `GET /imported-contacts` | The imported contacts that match no contact yet, newest first, with `q`, `before` and `limit`, as `{ contacts, next }` |
| `GET /imported-contacts/{importedContactId}` | One imported contact with its conversations |
| `DELETE /imported-contacts/{importedContactId}` | Deletes an imported contact with its conversations and files |
| `GET /imported-conversations/{importedConversationId}` | One imported conversation with its messages, oldest first, notes included. It is read-only |

`source` is `csv`, `crisp`, `intercom`, `help-scout`, `front`, `drift`, `zendesk`, `freshdesk`, `freshchat`, `gorgias`, `livechat`, `chatwoot`, `papercups`, `tidio`, `tawkto` or `olark`. A `csv` credential is `{ contacts?, savedReplies? }`, the text of each file, up to 5,000,000 characters each. A contacts file has `email`, `name` and `user_id` columns, and every other column becomes an attribute. A saved replies file has `shortcut` and `text` columns. A `crisp` credential is `{ websiteId, identifier, key }`, a website token from Crisp. An `intercom` credential is `{ workspaceId, token }`, and Check refuses a token from another workspace. A `help-scout` credential is `{ appId, appSecret }`, which Dinghy trades for a token on each read. A `front` and a `drift` credential are `{ token }`. A `zendesk` credential is `{ subdomain, email, token }`, an admin's email and a Support API token. A `freshdesk` credential is `{ domain, apiKey }`. A `freshchat` credential is `{ apiUrl, token }`, the https API URL that Freshchat shows with the token. A `gorgias` credential is `{ domain, email, apiKey }`. A `subdomain` or `domain` may be the name, such as `acme`, or the tool's address. A `livechat` credential is `{ accountId, token }`, a personal access token from the Text Developer Console. A `chatwoot` credential is `{ instanceUrl, accountId, token }`, and a `papercups` credential is `{ instanceUrl, apiKey }`. Their instance URL must start with `https://`. A `tidio` credential is `{ clientId, clientSecret }`, from Tidio's OpenAPI settings. A `tawkto` credential is `{ exports }`, each Inbox export ZIP or JSON file in base64, one per line. An `olark` credential is `{ transcripts }`, the text of the CSV from Reporting > Export Transcripts. `bring` lists what to import: `contacts`, `conversations`, `savedReplies`, `labels`, `businessHours` and `helpCenter` (Crisp, Intercom and Zendesk). A check or a start that the tool refuses answers 422 `source_refused`, with the tool's own words in its message.

Dinghy encrypts the credential while the import runs, and deletes it when the import ends, whatever the outcome. No route returns it. Starting the same tool again with its key adds only what is new, because each imported row keeps its ID from the tool. An import never writes visitors, messages or events: the history stays apart from the live inbox, and sends no alert, webhook or event.

A user ID from the tool is kept only when `appUserIdsConfirmed` is true, which says that the tool's user IDs are the ones your app signs in [host tokens](add-to-your-site.md#show-who-is-chatting). Imported contacts then also match contacts by that user ID. Import again writes the user ID the tool has now, so one the tool cleared is cleared here too. A record that does not report it, such as a Freshdesk ticket's requester, keeps the stored one. An import with `appUserIdsConfirmed` false clears the user IDs of the contacts it brings again. Imported history is for your team: no widget route reads it. `GET /imported-conversations/{importedConversationId}` answers up to 200 messages and a `next` cursor, and `?after=` with `next` reads the rest. A cursor that is not one answers 400. Deleting a contact also deletes the imported contacts that match it.

An imported file's `url` is signed, as an attachment's is, under `/v1/imported-files/`. On Dinghy Cloud, imported files count toward the workspace's storage, and go 12 months after their import. A file that does not fit is left out with the reason `storage_full`.

## Install and test visitors

These routes help a person or a Full access key put the widget on a site. They are under `/v1/operator/workspaces/{workspaceId}`, and owners, admins and Full access keys can call them.

| Route | What it does |
|---|---|
| `GET /install/snippet?framework=` | The code that adds the widget, for `html`, `nextjs`, `react`, `vue`, `rails`, `laravel` or `wordpress`: `code`, the `file` it goes in, the `placement` in that file, `notes`, and the public key and server address it holds |
| `GET /install/check?origin=` | Whether the widget is installed: `allowed` (whether `origin` is an allowed site, null without one), `widgetSeenAt`, `sites` (allowed sites and sites that loaded the widget, with `firstSeenAt` and `lastSeenAt`, written at most once an hour), `refused` (origins whose widget calls were refused in the last 24 hours, a hint only), `liveTabs` and `nextStep` |
| `GET /install/identity?language=` | Server code that signs the token for `Dinghy.identify()`, for `typescript`, `python`, `ruby`, `php` or `go`. It reads the secret from `DINGHY_SIGNING_SECRET`, and never contains it: `secretNote` says where a person puts it |
| `GET /sites` | The allowed sites, as `{ sites }` |
| `POST /sites` | `{ "origin" }` allows one more origin. A workspace has at most 20: 409 `site_limit` past that, and 400 `bad_origin` for anything that is not an `http` or `https` origin without a path |
| `DELETE /sites?origin=` | Stops the widget on an origin. Its open chats end at their next check |
| `POST /test-visitors/messages` | `{ "body", "name", "conversationId" }`, the last two optional, sends a message as a test visitor through the widget's own path, and answers `{ visitorId, conversationId, message }`. Without `conversationId`, a new test visitor starts a conversation. A workspace may send 10 a minute |
| `DELETE /test-visitors` | Deletes every test visitor, with their conversations, messages and images, and answers `{ deleted }` |

A test visitor has `isTest: true`, and the inbox shows a **Test** label. Webhooks, `/v1/events` and `wait_for_events` see test visitors, so a bot can be tested from end to end. Analytics, contacts, live counts, push and email alerts and transcripts leave them out.

## Webhooks

[Webhooks](webhooks.md#webhooks) has the events, their payloads, the signature and the retries.

## Audit history

`GET /v1/operator/workspaces/{workspaceId}/audit` requires an owner session. It returns `{ entries, next }` with up to 50 workspace changes, newest first. Pass `next` as `before` to get the next page. The last page returns null for the cursor.

Each entry has `id`, `event`, `createdAt`, `actor`, `target` and `detail`. `actor` is `{ kind, name }`. The `kind` is `operator` or `key`, and the name is the current one. If the account or key is gone, the whole field is null. The events are `member.joined`, `member.role_changed`, `member.removed`, `two_factor.reset_by_member`, `invite.created`, `invite.revoked`, `workspace.renamed`, `workspace.exported`, `origins.changed`, `signing_secret.rotated`, `email_inbox.created`, `email_inbox.deleted`, `api_key.created`, `api_key.updated`, `api_key.revoked`, `webhook.created`, `webhook.changed`, `webhook.secret_rotated` and `webhook.deleted`. An export leaves the history out.

## Self-hosted usage reports

An owner session can read `GET /v1/operator/workspaces/{workspaceId}/telemetry`. The first workspace returns `{ enabled, locked, preview }`. Other workspaces return null. Add `?preview=true` to get the [current report](self-hosting.md#usage-reports) without sending it. Otherwise `preview` is null.

Send `POST` to the same path with `{ "enabled": false }` or `{ "enabled": true }` to change the choice. A server override locks it and returns 403 on writes. Dinghy Cloud has neither settings route.

## Check for updates

`GET /v1/operator/workspaces/{workspaceId}/update` requires an owner session and returns `{ current, latest, isNewer, url }`. `url` links to the release notes. The server checks GitHub only on request and caches the result for an hour. If it can't get a valid release, it returns 502 `update_check_failed`. This route is unavailable on Dinghy Cloud.

## MCP

[The MCP server](mcp.md#mcp) has its address, protocol versions, tools and prompts.
