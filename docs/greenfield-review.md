# Dinghy design review · 12 December 2026

**Decision.** Build around a conversation, a pending send and a recoverable view of the conversation. Keep one deployable application. Give each of those three things a single owner. The costliest failures found in this review happened when the owner changed or no longer existed.

This review started at `fbb4219`. It follows a visitor message through storage, replay, the web inbox, the phone and alert delivery. It also covers sending from Contacts. It does not certify every integration, migration or billing path. The code and tests cannot establish author intent.

## What failed

Each row has a regression test that failed before its fix. Severity reflects the effect on a conversation. We reproduced these cases locally. Their production frequency is unknown.

| Priority | What someone experienced | Cause and change | Regression test |
| --- | --- | --- | --- |
| High | A second inbox tab still showed text after the operator deleted it in the first tab. | The test changed the feed generation as a restore would. The web inbox asked only for newer positions. The newest page now gives a change cursor. On a generation change, replace the confirmed history. | [Two open inboxes](../tests/e2e/replies.spec.ts), [a deletion outside the newest page](../apps/server/src/inbox.test.ts) |
| High | A failed reply and its Retry button vanished when the operator switched conversations. | Closing the thread destroyed its only copy. The inbox now keeps pending text, files, failure reasons and original client IDs by conversation. A “Not sent” marker leads back to retry or discard. | [Switch and retry](../tests/e2e/operator.spec.ts), [a file rejected after switching](../tests/e2e/files.spec.ts) |
| High | Contacts confirmed a correction that it never sent. | When the first response was lost, the dialog reused the first ID for edited text. The same submitted text now keeps its ID within the dialog. Different text gets a separate ID. | [Two lost responses and a correction](../tests/e2e/visitors.spec.ts) |
| High | The operator waited for a push while storage was deleting an unrelated file. | Alert creation awaited maintenance. A separate loop now creates delivery rows. The push must arrive while the test still holds the deletion open. | [Stalled storage](../apps/server/src/worker-wake.test.ts) |
| Medium | The inbox stayed on a loading screen or showed an old list with no warning. | A list failure other than a 401 went unnoticed. Keep the last good rows for the current filter and offer Retry inbox. | [Failed initial load, refresh and recovery](../tests/e2e/operator.spec.ts) |
| Medium | When the visitor reopened the widget after a restore, it sent the old read position. The open inbox skipped a read receipt when a position was reused. | Both clients remembered positions from the previous history. Clear them on replay and measure the visible messages again. | [Reopen after a restore](../tests/e2e/widget.spec.ts), [open inbox](../tests/e2e/replies.spec.ts) |
| Medium | A host page received old replies as new after a restore. | A live stream could start another replay and never mark its end. Each replay now ends with `ready`. The widget suppresses notifications for restored history. | [Widget replay](../tests/e2e/widget.spec.ts) |

## The design from first principles

The product must let a small team run support on one server. It must keep a reply through ambiguous network failures, show the same history on every device and keep background work out of a live conversation's way.

```text
Widget, web inbox, phone, email and API
             |
             | send with a stable client ID
             v
     Conversation commands
             |
             | one transaction per accepted change
             v
  Postgres · messages and events --------> create deliveries ----> send with retry
             |                                  ^
             | read by change position          | idle poll or wake
             v                                  |
   Conversation history <----- Valkey signals after commit
             |
             v
   Replace by ID, display by seq

  Independent work in the same image
  File cleanup, scheduled work, imports and cloud billing
```

- **Send.** The client owns a pending send until confirmation. A draft can change. A submitted send has one author, destination, client ID and payload. The server deduplicates by workspace, author and client ID. A retry must reuse that ID. A changed send must get another ID. A failed response alone cannot establish that the server rejected the write.
- **Commit.** The [write path](../apps/server/src/messages.ts) owns conversation state and the event. Keep access, assignment, quote checks and the message in the transaction. Preserve the workspace lock until another ordering scheme proves that a transaction committing late cannot fall behind an acknowledged cursor. A sequence allocated outside commit order cannot give that guarantee.
- **Read.** The workspace event cursor tells the inbox which views need work. The conversation cursor tells it which messages changed. A line's `seq` tells it where to draw the line. Never substitute one for another. Keep the widget's visitor-only view separate from operator history. Use the same [replay rules](api.md#read-message-history) across clients.
- **Notify.** Postgres holds the jobs. Valkey shortens the wait. Keep a bounded number of sends in progress and let expired claims run again. A push can repeat after a crash. Never make a visitor's send wait on a provider. The [worker](../apps/server/src/worker.ts) now creates, sends and maintains jobs in separate loops.
- **Operate.** Keep self-hosted features outside `ee/`. Make the web server and worker independently runnable from one image. Share the same database schema, deployment and restore procedure. Changes to live state stay under `withWorkspace` and an explicit workspace filter.

### Why this architecture

- A single application can commit the message and event together. Separate services would still need an ordering and retry contract across processes. There is no measured need for another queue or database.
- One embedded database and in-process signals would simplify a single-process install. They would also require a second design for shared workers, multiple web processes and cloud operation. Postgres and Valkey already serve both deployments.
- The [published capacity test](measurements.md) held 5,000 streams with 20 messages and one upload per second at 539 MB peak. At 1,000 streams and 100 requested messages per second, p99 delivery reached 14.7 seconds. These were different loads on one workspace, without TLS or real push. They justify testing queue delay before buying more memory. They do not measure this patch.
- [Earlier performance work](performance-work.md) left maintenance separation untested. Blocking storage while a new message arrives changes that decision. A faster idle benchmark would not have exposed the wait.

## Follow-up work

The first follow-up, [recovery after closing a tab](operator-guide.md#recover-an-interrupted-send), now covers text, internal notes and files. [Browser tests](../tests/e2e/outbox.spec.ts) cover lost responses, interrupted requests, multiple tabs, sign-out, expiry, switching workspaces and storage limits.

The second follow-up limits the [phone](../apps/mobile/src/use-inbox.ts) and [web](../apps/operator/src/inbox-data.ts) inboxes to pages the operator requested. [Both clients](../apps/operator/src/inbox-pages.ts) merge the first page by ID when it covers all changes. They recheck loaded pages after a change outside the first page, a gap in history or a timed snooze. A refresh after two minutes also rechecks them for read marks from other devices. The browser test moves a conversation from the second page to the top and checks the selected row’s position.

### Local inbox measurement

I timed the database work until the phone could show rows. The old phone waited for every page. The new one waits for the first 100 rows. Each call included the list, waiting count, open counts and snooze time, using the app role against local Postgres. Each open conversation had one visitor message. These are medians of three runs after a warm-up. They exclude HTTP, account loading and rendering.

| Open conversations | Previous list requests | New list requests | Previous database time | New database time |
| --- | --- | --- | --- | --- |
| 100 | 1 | 1 | 13.3 ms | 15.0 ms |
| 1,000 | 10 | 1 | 104.1 ms | 12.4 ms |
| 10,000 | 100 | 1 | 4,513.4 ms | 37.9 ms |

The count still examines the whole workspace. The first page carries one extra cursor read. The small run shows no improvement at 100 conversations.

### Conversation history

The [history query](../apps/server/src/message-history.ts) now owns paging in both directions and the change cursor. The [web and phone reader](../apps/operator/src/message-history.ts) replaces messages by ID and orders them by their original position. The web inbox shows each page as it arrives. The phone keeps the previous conversation until all pages arrive.

The [shared test](../apps/server/test/message-history.ts) starts from each client's first request. It interrupts the load between an edit and the updated quote, resumes, deletes the original and checks a stale generation. The [browser test](../tests/e2e/images.spec.ts) also checks a restore during an image refresh. The [phone tests](../apps/mobile/src/inbox-api.test.ts) cover a restore or a switch to an older server during a load.

### Time to the first alert

The [worker](../apps/server/src/worker.ts) used to let one workspace occupy all 20 alert slots. It now reserves the last slot for another workspace when a single workspace holds the other 19. This costs one concurrent send on a single-workspace server. Two busy workspaces can still occupy all 20 slots. The slot change left fan-out unchanged. The later [capacity work](measurements.md#local-chat-and-alert-queues) batches visitor alerts and keeps webhook sends independent.

In the [two-workspace test](../apps/server/src/alert-latency.test.ts), I queued 24 pushes for one workspace on local Postgres. For the timing runs, I held those sends for one second after the other workspace started writing its message. The median time from that write to the push stub was 1,020 ms before the scheduling change and 16 ms after it, over three runs each. The regression test keeps the first workspace blocked until the second reaches the stub.

The [alert gauges](self-hosting.md#alert-metrics) show queue age, retries, failures and the time to the first claim and successful send. Device receipt remains outside the measurement.

### Inbox queries

The [inbox page](../apps/server/src/inbox-page.ts) still reads the change cursor before the list. [Inbox queries](../apps/server/src/inbox-queries.ts) own pagination, filters, search, unread checks, counts and snooze timing. The inbox, bulk actions and webhooks use the same [conversation fields](../apps/server/src/conversation-rows.ts). Message writes and read marks stay in [messages.ts](../apps/server/src/messages.ts).

The [query plan tests](../apps/server/src/inbox.test.ts) check that Postgres can read a later page in index order and limit the page before it looks up the newest messages.

## Rollout and limits

Deploy the server before new clients when mixing versions. The extra cursor on `before=end` is additive. A previous server with `changesAfter` can start at zero. Existing clients can ignore the new field. The inbox changes need no migration. Before starting the updated worker, run migrations 0140 and 0141 for the nullable first claim time and the metrics function. Existing deliveries keep their data. The worker does not infer a past claim time for a retry. The changes need no extra service or new setting.

The generation tests change the feed generation in a real test database. They do not perform a full backup restore. The alert test uses a controlled store and push recipient. The tests establish ordering and recovery. They do not measure production throughput. Run the existing [capacity checks](measurements.md) before changing published limits.
