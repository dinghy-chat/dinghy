# Architecture

A message takes this path from the visitor to the team.

```text
Visitor widget
  | POST with a client ID
  v
Web process
  | Save message + event in Postgres
  | Signal via Valkey
  v
Web process serving the inbox
  | Read new events from Postgres
  | Send events over SSE
  v
Operator inbox
```

1. The [web process](#processes) accepts the [widget request](api.md#sending-without-duplicates) in the visitor's [workspace](#tenant-isolation).
2. Postgres commits the [message and event](#messages-events-and-cursors) together. The same client ID makes a retry safe.
3. [Valkey signals](#live-signals) that new events exist. The process serving the inbox reads them from Postgres. If a signal is lost, the inbox catches up from its cursor.
4. The [worker](#the-workers-jobs) handles alerts separately. [Capacity measurements](measurements.md#2026-11-06-the-full-install-on-a-real-cx23) show delivery times with the worker running.

See [the code layout](../CONTRIBUTING.md) and [HTTP API](api.md).

## Processes

```text
 visitors' browsers           operators' browsers
 (widget, Shadow DOM)         (React PWA)
        │  POST to send, SSE to receive  │
        └───────────────┬────────────────┘
                 [ caddy, optional ]
                        │
          [ app: web role + worker role ]──── Valkey: signals, presence, rate limits
                        │
                    Postgres: every saved thing, and the job queue
```

One Docker image runs every process. Its first word picks the role:

- `web` serves the API, the operator app, the widget files and the live streams.
- `worker` runs the background jobs.
- `all` runs both in one Node process. A single server uses this.
- `chat ...` runs a command, such as `chat migrate` or `chat backup`.

Compose adds two one-shot services from the same image: `init` writes the secrets on the first start, and `migrate` creates the database roles and runs the migrations before the app starts. Clients send with `POST` and receive with server-sent events (SSE). There are no WebSockets.

## Tenant isolation

A workspace is a tenant. `operator`, its picture, its two-step sign-in and its session tables are global and hold no workspace data. An export leaves the two-step sign-in out, because it belongs to the account. Its TOTP secret is encrypted with AES-256-GCM, with a key derived from `AUTH_SECRET` by HKDF, and its recovery codes are stored as keyed hashes. The operator's `two_factor_on` column says whether it is on, so BetterAuth's one session query also gives the second step's state. A request to remove two-step sign-in is global as well: `two_factor_removal`, with one waiting request per account. Global tables also hold server settings, the worker heartbeat and incoming usage reports. Tenant tables have a `workspace_id` or use the workspace ID as their key.

Two layers keep workspaces apart:

1. Every query on a tenant table runs inside `withWorkspace` (`apps/server/src/db/tenant.ts`). It opens a transaction, sets `app.workspace_id`, and the query also filters by `workspace_id`.
2. Row-level security, on every tenant table since the first migration, allows only rows whose `workspace_id` matches `app.workspace_id`.

Table owners and superusers bypass row-level security, so the app never connects as either. `chat migrate` creates four roles (`apps/server/src/db/roles.ts`): `dinghy_migrator` owns the tables and runs migrations, `dinghy_app` and `dinghy_worker` are the `web` and `worker` logins, with `NOBYPASSRLS`, and `dinghy_backup` is the only role that bypasses row-level security, to dump the whole database. `apps/server/src/isolation.test.ts` attacks every route from another workspace.

A workspace API key (`dk_...`) names its workspace in the token, so its lookup runs under that workspace's policy too. So does an OAuth access token (`dko_...`): an approved OAuth grant is a row in `api_key`, so it works as a key of its level. The member check (`apps/server/src/member.ts`) gives a key a member's role in its own workspace and nothing anywhere else, and lets it call only the routes whose OpenAPI `security` lists `apiKey`. MCP at `/v1/mcp` calls the same functions as the API, and gives a key a few reads whose routes need a session: the drafts, the members' names and roles, the contacts and the visitors on the site now ([the list](mcp.md#mcp)).

## Messages, events and cursors

A message and its row in the `event` table commit in one Postgres transaction. The first statement takes the workspace row's lock and increments its event sequence, so the order of the sequence matches the order of commits. A client that holds cursor N can never miss an event below N that commits later.

While the lock is held, the visitor message insert also checks for drafts, outbound messages and campaign triggers. When none apply, the server can commit without separate queries for those features. When a check finds a row, the feature still applies its own rules in the same transaction.

`conversation.waiting_since` holds when the visitor's first message since the team's latest one, or since the visitor last reopened the conversation, was sent. It is null when the team wrote last. The inbox counts and sorts the conversations that wait through its partial index, `conversation_waiting_idx`. Two triggers on `message` keep the column right, one on an insert and one on a delete, so every writer is covered: imports, code yet to come, and a server of the release before that still runs during an upgrade. A send sets it in the update it already makes, so its trigger finds nothing to write. A close, a reopen by the team and a snooze do not touch the column. A query for who waits checks the status and the snooze beside it.

An edit or a delete keeps the message's row and its `seq`, and writes its own event in the same transaction. The message keeps that event's sequence as its change position, and the widget's stream reads messages by change position, so a visitor's cursor also catches every later edit or delete. The widget reads at most one page plus one extra change per conversation, excluding private notes. It combines these results in change order in the same query, so a merged visitor sees one page across conversations. The operator app and phone also read by change position. A reply that quotes an edited or deleted message gets its own change position, so its quote updates too.

The web inbox and the phone load the newest page first. The server reads the workspace sequence before it reads that page, so a concurrent write can appear twice but cannot fall between the page and its cursor. Older pages use the first message's `seq`. Refreshes use the [change cursor](api.md#read-message-history). Both replace confirmed messages by ID. An edit of a message above the loaded pages waits for its page. The phone keeps the newest 200 messages with their cursor, so the next start loads only what changed. Older servers send no newest page, and the phone then reads the whole history.

The widget opens a chat the same way, with `newest=true` on its stream: the newest page, then `ready` with the cursor and whether older messages exist. It holds the page until `ready`, so a connection that drops first reads the page again. The widget knows the first position it holds, and ignores a change of a message below it. When a change arrives while an older page loads, the widget reads that page again, as the change can be newer. A stream without `newest=true` sends the whole history in change order.

Before the web inbox posts a send, it saves the batch, including files and client IDs, in one IndexedDB transaction. A history page or a successful response confirms the send. Confirmation and discard remove the saved copy and notify other open tabs by ID. The inbox restores only the current operator’s sends in this workspace. The operator decides whether to retry each one.

When the inbox opens, it skips and deletes entries at least 24 hours old. A successful sign-out or a 401 from the session check clears all saved sends in this browser. A network error leaves them in place. If storage is unavailable, the inbox keeps the send in memory and warns the operator on failure.

A cursor is `generation.seq`. A restore or an import gives the workspace a new random generation. A client sends its cursor when it reconnects, and the server replays the events after it. When the cursor's generation is old, or its events were pruned, the server answers `resync`, and the client reloads the affected data. An operator stream that opens more than 100 events behind gets `resync` too, with the present cursor, because the inbox loads everything at `ready` anyway. Once open, it sends every event. The stream sends `ready` at the end of each replay, including one that starts while the stream is open.

Each send carries an ID that the client made. A retry with the same ID returns the first message, so it cannot create a duplicate.

A visitor's reply by email comes the same way. A mail forwarder posts the raw email to the web side, signed, and `apps/server/src/inbound-email.ts` writes it as the visitor's messages with `appendMessage`, under the same lock. The reply address names its workspace, as a chat link's token does, so the lookup runs in that workspace's transaction, and its stored conversation is the only one the message can go to. The email's `Message-ID` gives the client ID, so a forwarder's retry finds the first messages. No queue holds the email: the forwarder keeps it until Dinghy answers. Shipmail is the other way in: its webhook names a message in a mailbox, and `apps/server/src/shipmail-inbound.ts` downloads it, takes it through the same intake, and deletes it only once it went in or was refused for good, so the mailbox is the queue. An email for an unpaid or suspended workspace stays there, and so does one whose webhook delivery failed, so the mailbox holds only what still has to come in.

For mail to a workspace's support address, `emailWriter` finds or creates a contact using a hash of the sender's address. The hash has a separate prefix because `From` doesn't verify identity. This keeps the sender's messages separate from those of a visitor or signed-in user with the same address.

## How Dinghy assigns and labels new conversations

The `automation` table holds one row per workspace. In `apps/server/src/automations.ts`, assignment and page labels run in the first message's transaction. The workspace lock keeps simultaneous assignments in order, and the first alerts use the new assignment. Each process caches the assignment setting for a minute. When it's on, the server checks who's online in Valkey before opening the transaction.

## The audit history

A change to the team, the sites, the keys or the webhooks writes a log line, and also a row in `audit_entry`, in the change's own transaction. The row holds IDs and public values, never an email, a token or a secret, and the page looks up the names when it reads them. An export leaves it out.

## The widget's settings

How a workspace's widget looks and behaves lives in `widget_settings`, one row per workspace, made in the same transaction as the workspace. Typed columns let the database check each value and hold the defaults. The row is apart from `workspace`, because every message takes the workspace row's lock for its sequence, and a save must not wait for that lock or hold it.

The loader asks for them on each page view at `GET /v1/widget/{key}/appearance`, which any site may read and a browser keeps for 5 minutes, then draws the launcher. The chat bundle uses the same answer. The snippet's attributes and `Dinghy.configure()` win over it. The answer also names up to 3 members who replied last, by first name and picture, so its ETag hashes the whole answer rather than the row's change time.

A logo and an operator's picture are small WebP files in Postgres, in `workspace_logo` and `operator_picture`, and do not count as file storage. Their addresses carry the upload's time, so they cache for good.

A picture sent in a chat has up to 2 objects in the store: the full one under its key, at most 2560 pixels on its longest side, and a WebP at most 900 pixels wide under `<key>-small`. The chats draw the small one, through the same signed link with `size=small`, and the viewer opens the full one. Only a picture whose copy is at most half its size gets one, and `hasSmall` in the message says so. The server writes the copy first and the full picture second, and a store's `delete(key)` removes both, so no other code has to know about the copy. When the copy cannot be read, the link serves the full picture. Exports leave the copies out, and an import makes new ones. The storage limit counts the full picture only. Pictures from another chat tool's history, and those from before 0.93, have no copy.

## The help center

Every request with a host that is not the server's own can be for a help center. `help_center_at()` finds the workspace by the domain it proved or by the name in the default address, and a process keeps the answer for 10 seconds. The pages are plain HTML from the server with 1 small script, and they work without JavaScript. A page can be cached for a minute.

An article gets its path when it first becomes public, and the path never changes after that. An imported article keeps the path it had. The path ends with a code, so an old title still finds the article and forwards to its path. `help_redirect` holds the old tool's own redirects. `help_deleted` holds the imported articles and categories that the team deleted here, so the next import leaves them out.

Every write to the articles, the categories and the settings of a help center first takes `lockHelpCenter`, 1 lock for each workspace, before any other lock. A publish then never misses its path when the help center goes public at the same moment.

An image goes 7 days after it came or left its last article, so one in an editor that stays open for days is safe. The photo of the header stays while the design has it.

`help_center.design` holds what a team changed in its design, as JSON. The server draws the 3 templates from the same data, and turns the team's color into CSS variables with enough contrast for text. The **Design** tab frames `GET .../help-center/preview`, the same pages with the unsaved changes and no script.

A domain needs a proof before it shows anything: a TXT record with the workspace's token, or a CNAME to the server. Until then the default address keeps the pages out of search engines, because the old help center may still show the same articles. It does the same while an imported help center waits for its folder. Caddy asks `/v1/help/tls-check` before it gets a certificate.

After an import, the worker opens every address of the old help center, 10 per workspace at a time, and compares it with the page here. `help_old_page` holds the result.

## Live signals

Valkey carries only signals: "workspace W has new events". An instance that holds a stream for W reads the new events from Postgres and sends them. Losing a signal never loses data: the next signal, a reconnect or the stream's end makes the client catch up from its cursor. Presence (which operators are online) and rate-limit counts live only in Valkey, and losing them loses nothing that matters.

Dinghy does not use Postgres `LISTEN/NOTIFY`, because `NOTIFY` takes a global lock at commit. It does not use SQLite, because several instances must share one database.

## Removing two-step sign-in without a code

An operator who lost their authenticator app and their recovery codes can ask, on the code screen, to remove two-step sign-in after 72 hours. Whoever reads the mailbox can ask too, because the email link is the first step. The wait alone stops nobody who holds the mailbox, since they get the same emails. What stops them is a warning to someone else, so a request starts only when someone besides the mailbox can cancel it: another owner or admin of one of the account's workspaces, or a session of the account that passed the check and has not expired. A push subscription does not count, because nothing proves that it still reaches a device. An invite's email link alone adds no membership to an account with two-step sign-in, because its owner or admin would then count: the account joins after its check.

Only a session that an email link made in the last 15 minutes can ask. An old session left at the code screen is not proof that its holder reads the mailbox now. The request reads the session and the account again under the account's row lock, so a teammate's reset or a code that passed meanwhile wins.

The worker sends the first warning: an email with a cancel link to the account, a push to its devices, and an email to the owners and admins. The request is marked warned only after the account's email went out and, when the account has owners or admins to warn, at least one of theirs. A failed send is tried again with the alerts' backoff, and the 72 hours count from the warning. A request never completes before its warning, so with a mail server that never answers it waits. The reminder 24 hours before the end goes the same way.

A cancel, by the link, the banner or a correct code, means that someone else likely reads the mailbox. It signs out every session that never passed the check, and blocks new requests for 7 days. The cancel link's token is an HMAC of the request's ID with a key from `AUTH_SECRET`, and the table holds only its hash. Only the button's POST cancels, because mail scanners open links.

A signed-out solo owner whose mailbox is stolen has nobody to warn, so the wait would only delay the attacker. That case goes to manual review: Dinghy Cloud's support, or `chat two-factor-reset` on a self-hosted server.

## The worker's jobs

Background work lives in Postgres tables, and the worker claims rows with `FOR UPDATE SKIP LOCKED` and a claim that expires. So several workers can run at once, and a crashed worker's rows come back after the claim ends. The loops in `apps/server/src/worker.ts` share the same database pools. A Valkey signal wakes the loop that creates delivery rows. It also checks for work every two seconds when idle.

1. For up to eight consecutive visitor messages in one workspace, look up eligible operators once. Create a push for each message and operator with a device or Telegram chat. Keep the email limit per operator and conversation, including emails created in this batch. The worker never waits to fill a batch.
2. Fan out webhooks: turn each event that a workspace's webhooks asked for into one delivery per webhook. An event is flagged for this only when its workspace had an enabled webhook when it committed.

One loop sends alerts by web push, native push and Telegram, another sends emails, and a third sends webhooks. Each queue wakes its own senders when new rows commit. Retries that become due while a sender is idle can wait for the next two-second poll. Each worker sends up to 20 push and Telegram alerts at once. Emails have six slots of their own, for three connections to the mail server, so a mail server that hangs never holds a push back. If one workspace occupies all but one slot of a kind, the worker keeps the last one for a different workspace. This also limits a single-workspace install to 19 concurrent push and Telegram alerts per worker. Webhooks have their own slots.

Each worker sends up to 40 webhook requests at once. A webhook holds one request until it answers. If it answers within two seconds, it may hold up to 20. A slower one stays slow for five minutes after its last slow answer, and all slow webhooks divide 20 requests, at least one each. So webhooks that hang until the 10-second timeout cannot hold back the others. The last slot stays free for a second workspace, as with alerts. Each worker counts and times only its own requests, so two workers send a webhook up to twice as many. Retries and attempts do not depend on any of this.

Maintenance runs in a loop of its own, so it never delays an alert. The steps that wait on another service run beside that loop, at most one run of each at a time: file deletions, two-step sign-in removals, self-hosted usage reports, the check of sender addresses and the Cloud subscription lifecycle. So a file store, a mail server or a billing provider that hangs does not delay scheduled messages, campaigns or wait alerts.

1. Delete stored images and files that are queued for deletion.
2. Send the warnings of requests to remove two-step sign-in, and complete the requests whose wait ended.
3. Send scheduled outbound messages and run campaigns.
4. Check for long waits in workspaces that enabled alerts. `workspaces_with_wait_alerts()` returns their IDs. The first unanswered message and the member identify each alert, so workers don't queue the same alert twice.
5. At start and once an hour, sweep the Shipmail mailbox. Each minute it also checks in the database whether a workspace whose emails the last sweep left has opened again, and sweeps at once if one has, so Shipmail gets about 24 calls a day. The sweep lists its messages older than 10 minutes, as a younger one is still in its webhook delivery, and takes each one as the webhook does: an email kept for a workspace that opened again, or one whose webhook delivery failed. It skips an email whose workspace is still closed without downloading it, and deletes one older than 90 days, whose reply address has expired. It runs beside the loop, as its Shipmail calls can take minutes, one instance at a time under a Postgres advisory lock, and it writes the messages through the app's database role, so the worker's role writes none.
6. Prune old events and finished rows, expired chat links and reply addresses unused for 90 days. Events go only from the start of a workspace's feed, so a client can tell a gap from its cursor.
7. Purge workspaces that an owner deleted, up to 1,000 rows on each pass of the loop, so the jobs above run between two batches. On Dinghy Cloud it waits while the subscription lifecycle runs.
8. Every 5 minutes, compare every row of `sender_address` with the domains in Shipmail, with one call for all of them. Shipmail checks the DNS records itself, and Dinghy only copies what it found. This step also deletes the domain of a deleted workspace at Shipmail, for which the purge waits up to 3 days.

A reply email, transcript or campaign goes through Shipmail when its workspace has a ready sender address, and through `SMTP_URL` otherwise. It carries a reference made of the workspace, the delivery and the last message in it. Shipmail sends one email for each reference, so a retry after a timeout sends nothing twice. Its bounce and spam events name the same reference, which leads to the `alert_delivery` row. An email that Shipmail refuses, and the last attempt of one that keeps failing, go through `SMTP_URL`. That last attempt can send an email twice, when Shipmail took an earlier one without an answer. While Shipmail answers 429, the worker puts the emails off without counting an attempt, and an email whose first try was over an hour ago goes through `SMTP_URL`.

Anyone can ask for a domain that nobody proved, and the last workspace that asks gets it. Shipmail then makes a new key, so the DNS records of the workspace before prove nothing. `claim_sender_domain()` decides under a lock, because a workspace cannot see the rows of another one.

Imports from another chat tool run in a loop of their own beside this one, so a slow tool never holds an alert back. A worker reads 2 imports at once, one page of each, and when more are due they take turns page by page. So an import that waits for its files holds up no other one. Each import holds its page's files in memory, which is why there are only 2, and the worker still decodes one imported image at a time. The worker's role finds the due jobs with `import_jobs_due()`, which returns only their IDs and workspaces, and writes each page through the app's role, as the Shipmail sweep does. A worker claims a job for 10 minutes and commits, fetches one page from the tool outside any transaction, stores the page's files, then writes the page in one short transaction. A page of an Intercom import reads 10 conversations side by side, and keeps those that fit in 100 messages, up to the second one with files, so a page brings no more files than one conversation did. When one fails, the page keeps those before it, and the next page starts with the one that failed. One page stores up to 200 files, 50 for one message and 200 MB in all, within 4 minutes, and reads the job again before each file, so a cancel stops the rest. The tawk.to export is a ZIP file that a worker thread with its own memory limit reads once and keeps for the import's pages, so live chat does not wait for it. The thread ends after the last page, or after a minute with no page, and the next page then reads the export again. It holds one export at a time, so a page of a second tawk.to import is due again 30 seconds later, until the thread is free. A check takes the thread at once for a reading of its own and keeps nothing, so an import that held it reads its export once more. That transaction takes the workspace row's lock, checks that the workspace takes writes, takes the job row with `SKIP LOCKED`, and writes only while the job still runs at the position the page came from. Otherwise the page goes and its files are queued for deletion. When a write fails, its commit may still have worked, so only the files that no row names are queued. Each file's key is recorded before its upload. A cancel leaves it to the upload, and a key that a stopped worker left is swept once it is 10 minutes old, by the job's next page or, once the job ended, by the worker through `import_staged_ended()`. An upload that finishes after its key was swept deletes its object itself. Three failures in a row on one page end the job, and a tool that asks to wait with a 429 or `Retry-After` sets when the job is due again.

The tool's key is encrypted with AES-256-GCM, with a key derived from `AUTH_SECRET` by HKDF and the job's ID as associated data, and is deleted when the job ends. Every request to a tool passes the same address checks as a link card, on every redirect, and its name must resolve to public addresses only. The key goes only to the tool's own API origin over https, so a file on another host never gets it.

Imported history lives in its own tables, `imported_contact`, `imported_conversation`, `imported_participant`, `imported_message` and `imported_file`, with no sequence and no events, so it never reaches the live feed, alerts or webhooks. It is for operators only: no widget route reads it. Each row keeps the tool's ID under a unique key with the tool and its account, which makes a second import add only what is new.

The purge is the Postgres function `purge_deleted_workspaces(max_rows)`. Each call removes up to that many rows in its own transaction and returns how many it removed. After a crash, the next call goes on with the rows that are left. The deleted workspace's row goes last, once none of its files is queued for deletion any more, so the workspace stays closed until then. The function names the tables in an order, children first, so that a delete takes no uncounted rows with it. A new table that a workspace owns declares its `workspace_id` with `ownedByWorkspace()` in `schema.ts`. That references `workspace` with `ON DELETE CASCADE`, so its rows go with the workspace row and a new feature does not rewrite the function. A table that can hold many rows, queues files for deletion or names members needs its place in the function's list all the same.

Each step runs on its own, so a step that fails is logged and the others still run. Every 30 seconds at most, a worker records that both maintenance and the loop that creates deliveries finished a pass, and `/readyz` reports `"worker":"stale"` when no worker did for 5 minutes. A step beside the maintenance loop that has run for 10 minutes counts as stuck, and that worker then records nothing until the step ends. On Dinghy Cloud, the subscription lifecycle has its own 10-minute claim, because one run can wait on Stripe and on email.

A webhook checks every address its host resolves to when it connects, so a name that later points at a private address cannot reach this server's network.

The worker picks an alert's recipients from each member's `alert_scope` and `alert_pause_away`. A teammate's mention skips both.

Delivery is at least once. A claim counts as an attempt, and a worker that stops after a send but before its commit sends that alert again. A push carries the event's ID as its tag, so the phone replaces the first notification. A Telegram message has no tag, so a repeat shows twice.

### Telegram alerts

With `TELEGRAM_ALERT_BOT_TOKEN` set, an operator's Telegram chat is one more push target, next to their browsers and phones. Two tables hold it, each with one row per operator and global like a push subscription. `telegram_pairing` holds an unused link's code. `telegram_chat` holds the connected chat.

Pairing works like this:

1. **Connect Telegram** asks the server for a code. The server keeps the code's SHA-256 hash in `telegram_pairing` for 10 minutes and answers a `t.me` link that opens the bot with the code.
2. The first such request in a process calls `setWebhook`, with `${PUBLIC_URL}/v1/telegram/webhook` and a secret: an HMAC of a fixed label with the bot's token. So the bot needs no second setting.
3. The operator presses **Start**, and Telegram posts `/start <code>` to the webhook. The route checks the secret header in constant time. In a private chat only, one transaction deletes the unexpired pairing row with that hash and saves the chat for its operator. So a code works once. Its answer carries the bot's reply.
4. The app asks for the chat every 2 seconds until it is connected or the code expires. **Cancel** deletes the pairing row, so the link stops working.

The worker sends an alert with `sendMessage` and `parse_mode: "HTML"`. The first line names the visitor, or the bot handoff or the teammate's mention, and the workspace. The words come next, as a quote, up to 1000 characters, because a phone's preview shows only the first lines. The last line says what is known of the visitor: email, country and page path. Push payloads carry these facts in `details`, which only Telegram reads. Web push and native push strip it. `telegram-message.ts` escapes every value that is not a fixed string, so a visitor's words never become a tag. Telegram still makes a bare address or email in them a link. A button opens the conversation. The button's link starts with `/open`, a path that only the Dinghy Chat app claims, through `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`. So other links to the root page, such as Stripe's way back, stay in the browser. On Dinghy Cloud, with the app installed, the link opens the conversation in the app. Without the app, or on another server, `/open` redirects to the same page of the web app. A 403, or a 400 that says the chat is gone, deletes that chat's row. A new link lives in the other table, so it stays. A 429, a 5xx or a timeout fails the send. The delivery retries with the usual backoff only when no browser, phone or chat of the operator got the alert, because a retry would alert the others again.

The Telegram row's test reaches only the chat, and the browser row's test reaches only devices, so each row reports what it reached. Both tests share one rate limit, registered once in `operator.ts`.

## Self-hosted usage reports

Only `chat setup` starts reporting by default. The migration gives the oldest remaining workspace an opt-in control. The worker can see only the ID of a workspace with a report due. It reads the [report fields](self-hosting.md#usage-reports) through the app role in that workspace and reserves the next 24 hours before sending. A racing worker or an opt-out stops the reservation. A failed request waits until the next day.

Only Cloud accepts reports. Its web role can insert a validated report but cannot read the table. The worker removes reports older than the last 180 UTC dates. To see the daily trend, run this query with read access to `installation_report` on Cloud.

```text
WITH reports AS (
  SELECT day, min(day) OVER (PARTITION BY installation_id) AS first_seen, usage
  FROM installation_report
)
SELECT day, count(*) AS reporting,
       count(*) FILTER (WHERE day = first_seen) AS first_seen,
       count(*) FILTER (WHERE usage->>'activated' = 'true') AS activated,
       count(*) FILTER (WHERE usage->>'conversationsLast7Days' <> '0') AS received_chats
FROM reports
GROUP BY day ORDER BY day DESC LIMIT 30;
```

These counts cover participating installations. The first report can follow an opt-in, a gap in reporting or the expiry of older data. The public endpoint accepts unverified reports. Use the counts for trends only.

## Core and `ee/`

Everything a self-hosted install uses is outside `ee/`. `ee/` holds what only Dinghy Cloud runs: Stripe billing, signup, the welcome chat, the plan's limits and the 12-month retention of images and files. Core reaches it only through `ee/server/index.ts` and the screens in `ee/operator/`, and only when a cloud setting is set (`STRIPE_*` or `CLOUD_SIGNUP`). [`LICENSE-NOTICE.md`](../LICENSE-NOTICE.md) has the licenses.

Cloud uses `STRIPE_PRICE_ID` for the $9 monthly price. Set `STRIPE_PLUS_PRICE_ID` ($19), `STRIPE_BUSINESS_PRICE_ID` ($39) and `STRIPE_PLAN_PORTAL_ID` together. Without these three settings, signup offers only the original plan. Change plan opens this dedicated portal configuration. Manage billing keeps the default portal. Use a separate product for each monthly USD price. In the [Stripe customer portal](https://docs.stripe.com/customer-management/configure-portal), enable plan switching between these products, keep quantity fixed at one and invoice prorated upgrades immediately. Schedule downgrades at renewal with `schedule_at_period_end.conditions` set to `decreasing_item_amount`. This keeps the paid capacity available for the rest of the billing period. Test all three checkouts and a portal change before launch.

Subscribe the Stripe webhook to `subscription_schedule.created` and `subscription_schedule.updated` as well as the checkout and subscription events. The worker checks the subscription, the next phase and the price again before it announces a scheduled downgrade.

Dinghy Cloud schedules one reminder 24 hours after a workspace is created on a paid plan. Each verified creator gets at most one across workspaces. The worker skips completed payments and waits for open Stripe sessions to expire. Owners can enable extra tips in **Settings > Notifications** for their workspace. The switch starts off. Unsubscribing stops all onboarding tips for that workspace. Optional messages have a two-day gap per person across workspaces. The worker skips tips more than a day late and checks billing, unsubscribe choices and support conversations before sending. To pause tips on an email reply, route support mail into the configured welcome workspace. Messages that stay outside Dinghy cannot pause a tip.

A new operator gets one free trial of 14 days. `operator.trial_workspace_id` holds the workspace whose Checkout can start it, and `trial_moved_from` the one it left, until that one's open Checkouts are closed. A Checkout made meanwhile finds the claim gone and closes itself. `operator.trial_closed_at` is set when it starts, or when a workspace that the operator owns first pays, and no trial can start after that. Stripe cancels a trial that ends with no payment method. 3 days before, the worker asks Stripe if there is one, and emails the owners if not. `subscription.paid_at` is when a workspace started, and `first_paid_at` is its first real payment, which ends the trial's limits. Stripe charges about an hour after a trial ends, and a coupon can settle an invoice for $0, so the worker checks with Stripe until an invoice collected money. The trial's emails of the day are counted on the `subscription` row, so the limit holds when Valkey is down or a conversation is deleted. In both portal configurations, set `trial_update_behavior` to `continue_trial`, so a plan change does not end the trial and charge at once.

A signed webhook makes Dinghy fetch the current subscription from Stripe. Its paid price selects the workspace's limits. Checkout requests and unpaid changes cannot grant more capacity. Existing workspaces start on Cloud with 5 GB. A smaller plan blocks new writes above its limits without removing members or deleting files.

The welcome chat needs two more cloud settings, and is off unless both are set. A self-hosted install leaves them unset.

- `CLOUD_WELCOME_WORKSPACE_ID`: Dinghy's own workspace on the same server.
- `CLOUD_WELCOME_OPERATOR_EMAIL`: the operator there who sends the welcome. The web role refuses to start when this operator is not an active member of that workspace.

Each new cloud workspace then starts with one open conversation from that operator, and Dinghy's workspace gets the other side, assigned to them. The two conversations are linked in `welcome_link`, which both workspaces' row-level security lets them read. An operator's reply, a draft that an operator sends, an API key's reply or the last message of its handoff on one side is copied, in the reply's own transaction, as a visitor message on the other side. Visitor messages are never copied, so a copy never makes another. A reply takes both workspace row locks in one order, so two replies that cross cannot deadlock. Nothing is copied when either side blocked its visitor or the other workspace is suspended or deleted, and the reply still goes. The welcome chat is the one exception to the payment states: it takes messages while its workspace waits for its first payment or is read-only, so a copy waits in that inbox, and an operator of a read-only workspace can still reply there in text. An image or a file is copied under the receiving workspace's own key, within its storage limit. Analytics leave welcome chats out, an export leaves the link out, and a deleted workspace's links go with its conversations.

### A customer's account in support chats

`CLOUD_SUPPORT_API_KEY_ID` is the ID of one API key of the welcome workspace. That key may call `GET /v1/operator/workspaces/{workspaceId}/conversations/{conversationId}/support-account` for a conversation of that workspace. It is off unless the welcome chat's settings are set too, and a self-hosted install leaves it unset.

The answer lists the customer's workspaces, each with its name, plan, billing state, trial end and the writer's role. For a welcome chat it is the one linked workspace, with a null role, because any of its team may write there. For a chat opened with **Chat with us** it is every workspace of the signed-in operator. Any other visitor gets an empty list. It has no amounts, cards or messages. Another key, a connected app or a session gets 404.

### Private Cloud dashboard

The dashboard code is public. Each server reads only its own database. A self-hosted installation has no dashboard route, and changing its settings cannot grant access to Dinghy Cloud.

Set `CLOUD_ADMIN_OPERATOR_ID` on the web and worker roles to the UUID of one Cloud operator. Verify the account from the signed-in operator's `id` in `GET /v1/operator/me`. Use a permanent account with two-step sign-in. Leave the setting unset to disable the dashboard and sampling. The setting alone cannot enable Cloud.

After the second step, **Admin** in the account menu opens the page inside the app, at `/cloud`. The server checks the account and session on every request to `/v1/operator/cloud-admin` and the routes below it. Workspace roles never grant access. The report has no customer messages or visitor details, and the page has no write controls. The web app skips PostHog for the configured account, even before the second step. A cookie keeps analytics and replay off on dinghy.chat in the same browser until another operator signs in. For other accounts, PostHog gets the operator's ID, and a link to `/cloud/<operator ID>` as the person's `admin_page`, but no name or email. That address looks up the name, email and workspaces of one person, to write to them after a problem in a replay. The search on **Customers** takes the same ID. Stripe and inbox links require their own access.

The database lookup returns workspace IDs only. The app enters each workspace separately for a read-only summary. The list excludes deleted workspaces, free accounts and the configured support workspace. A pending signup counts in conversion, and the payment grace period counts as subscribed. A free trial has its own count, and does not count as a customer until its first payment.

Monthly revenue comes from Stripe on each load: the invoices paid and refunds made in the last 150 days, and every subscription. The Stripe key needs read access to **Invoices**, **Subscriptions** and **Charges and Refunds**. An invoice counts at its month's price, after discounts and before tax, from its payment until the next one or the end of the subscription. A plan change in the middle of a month counts at the new plan's full price. A month refunded in full never counts. **Money received** is the invoices paid in the period less the refunds made in it, before tax and Stripe fees. When Stripe does not answer, the page says so and shows no amounts, and the rest of the report still loads.

The Cloud worker saves the last successful hourly totals for each UTC day. The rows have no workspace identifiers. In **Overview**, select 7, 30 or 90 days. A day without a measurement is left out of these charts. The saved totals and the Telegram reports have list prices, before discounts. The page does not show those amounts. Select a workspace under **Needs attention** to open its details. The live signup and retention counts cover workspaces still present. A signup link can carry a fixed source category through email, without a referring URL. The first time a Cloud operator creates a workspace, they must answer “How did you find Dinghy?” before continuing. This answer stays separate from the signup link. AI assistants, Reddit and ads have optional lists of details. Other allows a note of up to 200 characters. Only the first workspace stores the answer, even if the owner submits twice. Existing owners skip the question. The dashboard groups the answers and shows the share of first workspaces that paid at least once. Cancellation feedback is the fixed Stripe choice when supplied. We do not backfill sources or feedback.

For optional aggregate Telegram reports, set `CLOUD_ADMIN_DIGEST=weekly` on the worker with the admin bot below. The signup topic gets a summary on Monday UTC and a notice when the overdue chat or quiet widget count increases. Check who can read the group before enabling this. Delivery follows the same best-effort rules as the other admin notices.

### Cloud notices and review accounts

Dinghy Cloud's admins hear about signups and billing in a Telegram group with topics. Four more cloud settings turn this on, and it is off unless the first two are set. A self-hosted install leaves them unset, and setting them alone does not turn the cloud on.

- `TELEGRAM_BOT_TOKEN`: the bot that posts. It can come from a file in `DINGHY_SECRETS_DIR`.
- `TELEGRAM_CHAT_ID`: the group, such as `-1006098886410`.
- `TELEGRAM_TOPIC_SIGNUPS`: the topic for new workspaces, a widget's first site and new operators.
- `TELEGRAM_TOPIC_BILLING`: the topic for free trials, payments, cancellations, read-only workspaces and deletions. Each comes from a lifecycle email when the worker sends it. Delivery is best effort: a notice can be lost, and rarely posted twice.

A topic left unset, or set to `1`, posts to the group's General topic. A notice that Telegram refuses or that times out is logged and dropped, and never fails a request or the worker.

App store reviewers sign in to the Dinghy app with one account that has a fixed code, because they cannot read its mailbox. Two cloud settings turn this on. Set both or none, because the web role refuses to start with one alone. A self-hosted install leaves them unset.

- `APP_REVIEW_EMAIL`: the review account's email.
- `APP_REVIEW_CODE`: its six-digit code. A request for that account's code stores this one and sends no email. The code still expires after 10 minutes, works once and counts wrong guesses. Set both only while a store reviews the app, and use a new code each time, because anyone who knows it can sign in to that account.

The review account's delete answers that the account is deleted, with no email link and no rate limit, and `GET /v1/operator/me` gives it `deleteConfirmation: "typed"` so the app says the delete is immediate. It only ends the account's sessions and push devices, drops a code it was sent, and turns off two-step sign-in, which the next reviewer could not pass. For the next 10 minutes, a code request for it stores no code, as for an unknown email, so the reviewer sees that the account cannot sign in. The account and its workspace stay, so each new version of the app is reviewed with the same account.

## Scaling

Add `web` instances behind a load balancer, and one or more `worker` instances. They share Postgres and Valkey, and no instance holds state another needs. [Self-hosting](self-hosting.md#running-more-than-one-instance) has the settings.
