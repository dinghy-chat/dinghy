# Webhooks and events

Dinghy sends each chat and campaign event to your server as a signed webhook. A bot with no public address reads the same events from a stream, with an [API key](api.md#api-keys).

## Webhooks

A webhook sends a signed `POST` to your server when something changes in a workspace. An owner or admin adds one in **Settings > API & webhooks**, with its address and the events it wants, or a [Full access key](api.md#api-keys) adds one with the same routes. Each webhook answers `createdBy`: `{ "kind": "operator" | "key", "name" }`, or null for one from an older release, and Settings shows it. A workspace has at most 5. The signing secret shows once, and **Replace secret** makes a new one. **Send test** sends a `webhook.test` event at once and shows the answer.

| Event | When |
|---|---|
| `conversation.created` | A visitor starts a conversation, or an outbound message starts one. Its first message also sends `message.created` |
| `message.created` | A visitor, an operator or an API key writes a message or a note |
| `message.updated` | An operator edits a reply or a note |
| `message.deleted` | An operator deletes a message. `data.message` has `deleted: true` and no body |
| `conversation.closed` | A conversation is closed |
| `conversation.reopened` | A conversation is reopened |
| `conversation.assigned` | A conversation's assignee changes, or is cleared |
| `conversation.handoff` | An API key's bot handed the conversation to people |
| `conversation.given_back` | An operator gave the conversation back to the bots |
| `conversation.labeled` | A label was put on a conversation or taken off. `data` also has `label`, `{ id, name, color }`, and `action`, `added` or `removed`. If the label is deleted before the send, Dinghy sends nothing. |
| `draft.change_requested` | An operator asked a key to rewrite its draft. `data` is `{ changeRequest, draft }`, with no conversation. See [Ask to change](mcp.md#ask-to-change) |
| `outbound_message.sent` | An [outbound message](api.md#outbound-messages-and-contacts) reached its send time and waits for the widget |
| `outbound_message.delivered` | The widget fetched an outbound message |
| `outbound_message.read` | The visitor read an outbound message |
| `outbound_message.clicked` | The visitor opened a page with an outbound message's `url` button. Its `button` says which |
| `outbound_message.replied` | The visitor answered an outbound message |
| `outbound_message.dismissed` | The visitor chose an outbound message's dismiss button |
| `outbound_message.cancelled` | An outbound message was cancelled, by a cancel or a check |
| `outbound_message.expired` | An outbound message's `expiresAt` passed before the visitor read it |
| `campaign.updated` | A [campaign](api.md#campaigns) was created, saved, paused, resumed or ended |

Drafts send no webhook, except `draft.change_requested`. The body is JSON:

```json
{
  "id": "6a0f3f1e-3c1b-4f6e-9d5a-2b7c8e9f0a1b",
  "type": "message.created",
  "createdAt": "2026-11-10T09:31:00.000Z",
  "workspaceId": "0b6f1c6e-2f4a-4c1e-9a57-3f1b8f0e6d21",
  "data": {
    "conversation": { "id": "...", "status": "open", "visitor": { "...": "..." }, "pageContext": null },
    "message": { "id": "...", "body": "Do you ship to Canada?", "fromVisitor": true, "authorName": null }
  }
}
```

`data.conversation` and `data.message` have the same shape as the operator API's `Conversation` and `InboxMessage`. Only the `message.*` events have `data.message`, and only `conversation.labeled` has `data.label`. The `outbound_message.*` events have only `data.outboundMessage`, the same shape as the `OutboundMessage` of the outbound routes, because the message may be in no conversation. `campaign.updated` has only `data.campaign`, the same shape as the `Campaign` of the campaign routes. They hold the state when the request is sent, which can be later than the change, such as after a retry. A test visitor's conversation has `visitor.isTest: true`.

Each request has these headers:

- `Dinghy-Event-Id`: the same as `id`. It stays the same on every retry and replay, and for every webhook, so drop an ID you have seen.
- `Dinghy-Signature`: `t=<unix seconds>,v1=<hex>`, where the hex is the HMAC-SHA256 of `<t>.<body>` with the webhook's secret.

Check the signature on the raw body before you parse it, compare in constant time, and refuse a `t` older than 5 minutes. Keep the secret in your server's environment. The MCP tool `get_webhook_verification` gives the same code.

In TypeScript, with Node or Bun:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 300;

/** True when the request came from Dinghy. Pass the raw body, before any JSON parsing. */
export function isFromDinghy(rawBody: string, header: string | null, secret: string): boolean {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (match === null) return false;
  const [, timestamp = "", received = ""] = match;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(timestamp + ".").update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(received, "hex"));
}
```

In Python:

```python
import hashlib
import hmac
import re
import time

TOLERANCE_SECONDS = 300


def is_from_dinghy(raw_body: bytes, header: str, secret: str) -> bool:
    """True when the request came from Dinghy. Pass the raw body, before any JSON parsing."""
    match = re.fullmatch(r"t=(\d+),v1=([0-9a-f]{64})", header or "")
    if match is None:
        return False
    timestamp, received = match.group(1), match.group(2)
    if abs(time.time() - int(timestamp)) > TOLERANCE_SECONDS:
        return False
    signed = timestamp.encode() + b"." + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, received)
```

In Go:

```go
package dinghy

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strconv"
	"time"
)

const toleranceSeconds = 300

var signaturePattern = regexp.MustCompile("^t=(\\d+),v1=([0-9a-f]{64})$")

// IsFromDinghy reports whether a request came from Dinghy. Pass the raw body, before any parsing.
func IsFromDinghy(rawBody []byte, header, secret string) bool {
	match := signaturePattern.FindStringSubmatch(header)
	if match == nil {
		return false
	}
	timestamp, err := strconv.ParseInt(match[1], 10, 64)
	age := time.Now().Unix() - timestamp
	if err != nil || age > toleranceSeconds || age < -toleranceSeconds {
		return false
	}
	received, err := hex.DecodeString(match[2])
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(match[1] + "."))
	mac.Write(rawBody)
	return hmac.Equal(mac.Sum(nil), received)
}
```

Answer with any 2xx status within 10 seconds. Dinghy follows no redirect. Any other answer, or none, is tried again after 30 seconds, then after twice as long each time, up to an hour apart, for about a day. Delivery is at least once, so the same event can come twice, and events can come out of order.

**Deliveries** in Settings, and `GET .../webhooks/{webhookId}/deliveries`, show each webhook's last 20, with their `status` (`pending`, `sent` or `failed`), attempts, the last HTTP status and error, and `responseExcerpt`: the first 2 KB of the receiver's last refusing answer, as UTF-8 with control characters removed. **Replay**, or `POST .../webhooks/{webhookId}/deliveries/{deliveryId}/replay`, sends the delivery's event again now, as a new delivery with the same `Dinghy-Event-Id`, `replayOf` set to the first one and `replayedAt` set to now. Its body keeps the event's own `createdAt`, so a receiver sees when the change happened. It answers 201 with the new delivery, which is retried for a day from the replay, like any other delivery.

A webhook goes only to an `https` address on the public internet. Dinghy checks every address the name resolves to each time it sends, not only when you save it, and refuses this host, private networks and link-local addresses such as cloud metadata. A self-hosted install that sends to its own network can allow `http` and private addresses with [`WEBHOOK_ALLOW_PRIVATE`](self-hosting.md#settings).

## Events for API keys

`GET /v1/events` streams the workspace's events to an API key, as server-sent events, for a bot with no public address. Each event's name is its webhook type, its `id` is its position, and its data is `{ type, workspaceId, data }`, with the same `data` as a [webhook body](#webhooks). `?types=message.created,conversation.handoff` keeps only those types.

```sh
curl -N "https://chat.example.com/v1/events?types=message.created" \
  -H "Authorization: Bearer dk_..."
```

With no position, it starts from now. Reconnect with `Last-Event-ID`, or `?after=` and the last `id`, and it sends what you missed. One change can make two events: a conversation's first message sends `conversation.created`, then `message.created`. The first has the position `generation.seq.0`, and the last has the change's cursor, `generation.seq`, so a stream that drops between them sends the second when it resumes. `ready` comes when it has caught up, and `resync` when the cursor is too old: read the open conversations again. It sends a heartbeat every 25 seconds, ends after 15 minutes with a `close` event, and takes a slot in the workspace's stream limit, so too many streams answer 429 `too_many_streams`. A revoked key's stream ends within 25 seconds. A `notice` has no `id` and may be lost: `{ "kind": "typing", conversationId, draft }` carries a visitor's unsent words, only while the workspace's typing preview is on. Messages from test visitors come with `conversation.visitor.isTest: true`. A key gets `draft.change_requested` only for its own drafts.
