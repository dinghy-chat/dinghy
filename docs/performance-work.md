# Performance work: status

This file tracks the performance plan from the investigation of 2026-12-08. Each item has a
status, and each phase has measured numbers from `apps/server/load/bench.sh`.

## How to measure

```sh
apps/server/load/bench.sh <label> [repository directory]
node apps/server/load/bench-report.ts baseline <label>
```

The script runs Postgres, Valkey and the web role on CPUs 0 and 1 from
`apps/server/load/compose.yaml`, and the load on the other CPUs. It records:

- the transfer size of the widget and operator files, and the size of a revalidation,
- Valkey commands per second while 2,000 streams stay open with no traffic,
- SQL statements per message at 50 messages per second, from `pg_stat_statements`,
- delivery p50 and p99 at 50 messages per second,
- messages per second reached when 400 per second are sent to one workspace.

`apps/server/load/reads.sh <label> [repository directory] [conversations]` times the inbox,
search and analytics reads of one large workspace, into `.dev/bench/reads.jsonl`.
`apps/server/load/alerts.sh <label> [repository directory] [backlog]` times the worker's push
alerts, into `.dev/bench/alerts.jsonl`. `node apps/server/load/browser.ts [runs]` measures the
operator app and the widget in Chromium, and prints its results.

Results go to `.dev/bench/results.jsonl`, which git ignores. The numbers come from one shared
developer machine. Other work on it changed the baseline from 141 to 73 sends/s within an hour, so
compare only runs made back to back, with the older code run again through the second argument.
Use `docs/measurements.md` for capacity on a real CX23.

## Baseline (commit f8c8834)

| Metric | Value |
|---|---|
| Idle Valkey commands/s, 2,000 streams | 1,001 |
| SQL statements per message | 46 |
| Delivery p50 / p99 at 50 msg/s | 14 ms / 100 ms |
| Sends/s reached at 400 requested | 141, with 3,021 refused (503) |
| `widget.js` transfer | 75,347 B, revalidated in full every 5 min |
| `app.js` transfer | 1,315,782 B, revalidated in full every 5 min |
| `app.css` transfer | 197,925 B |

## Decisions on the open questions of the plan

- Workspace write lock (3.3): not decided. Phase 3 starts with the single statement path, then
  measures again before it picks the MVCC cursor or the group commit.
- Operator composer (5.1): keep Tiptap, mounted once. Not built yet: see phase 5.
- Valkey stays required (6.1 is dropped). One code path for one server and many is fewer moving
  parts than an in-process copy of Valkey.
- Bun runtime (6.2): Node stays. A trial in phase 6 could not tell the runtimes apart, and a decision needs a quiet server.

## Status

Legend: done, in progress, todo, dropped (with the reason).

### Phase 0: measurement

| Item | Status | Notes |
|---|---|---|
| 0.1 bench.sh, bench-report.ts, `--idle` in run.ts | done | |
| 0.1 operator fan-out | done | `bench.sh` signs 50 operators in and opens the operator stream for each, with 200 visitors sending 50 messages a second. Two runs: each operator heard of a message after 42 and 39 ms at p50, 88 and 74 ms at p99, and none was lost: each run sent 997 messages, and the 50 streams heard of all 49,850. Visitor delivery in the same step took 73 and 67 ms at p50, against 12 and 11 ms in the steady step without operators. |
| 0.1 noisy neighbour | done | One workspace offers 400 sends a second to 1,000 streams and takes 111 and 125. A second workspace sends 50 a second to 200 streams in the same window. Two runs: the quiet workspace's delivery took 33 and 26 ms at p50 and 127 and 147 ms at p99, against 12 and 11 ms at p50 alone, and all 995 of its messages arrived. The turns hold: the noisy workspace gets 503 busy, the quiet one does not. Earlier runs while other jobs loaded the machine to 15 on 16 cores showed 0.9 to 3 s at p50, so run this step on an idle machine. |
| 0.1 search scenario | done | `reads.ts` seeds as many imported conversations as live ones, and times a search by a visitor's email, and imported searches by a rare word, a common one and a contact's email. |

### Phase 1: low-risk fixes

| Item | Status | Notes |
|---|---|---|
| 1.1 compressed static files in memory, ETag, 304 | done | `app.js` and `app.css` carry `?v=<hash>` and are immutable. Caddy `encode` skipped: it can buffer SSE. |
| 1.1 font preload | done | |
| 1.2 cache the reply-time median | done | 5 minutes per workspace, one shared query. |
| 1.2 cache `widgetWorkspace` and `/appearance` | done | A process keeps a key's lookup 5 s and a workspace's appearance 60 s. Postgres `NOTIFY` is ruled out (see `docs/architecture.md`), so no signal reaches every process: a change of origins, signing secret, billing, appearance or a workspace's deletion forgets the cache in the process that made it, and the others follow within the expiry. On a server with several web instances, a removed site or a rotated secret still works on the others for up to 5 s. The appearance's `max-age` counts its time in the cache, so a browser shows a change within 5 minutes as before. `chat suspend` and `chat free` run in their own process, so the widget follows them within 5 s, and a send is refused at once because it checks access in its own transaction. Four `bench.sh` runs, `main` and this change in turns, under a machine load of 7 to 23: 36 SQL statements per message before, 33 after. The delivery times moved less between versions than between runs. |
| 1.3 one presence lease per process, EVALSHA | done | One set per process, renewed every 10 s. `minutePeaks` reads only minute fields. |
| 1.4 campaign runs, `track` and page views off the workspace lock | done | Runs commit 5 contacts per transaction, or 25 when the messages start `on_reply`, which go in with one insert (`enterBatch`). A visitor's send during a run waits less with 25 in one insert than with 5 one by one. With 50 it waits longer again. `track` locks only when a campaign enters. `last_seen_at` writes at most once a minute per page report. Page-view trim and the `endDueCampaigns` index skipped. |
| 1.5 widget fixes | done | `/beat` is text/plain with no preflight. Quadratic Markdown fixed. Lazy hydration moved to phase 5. |
| 1.5 operator app fixes | done | Draft saves after 250 ms of no typing. One Markdown serialization per key. Get started and campaigns stop reloading on chat messages. Sonar scope drawn once. |

Phase 1 against the baseline (`node apps/server/load/bench-report.ts baseline phase1`):

| Metric | Baseline | Phase 1 |
|---|---|---|
| Idle Valkey commands/s, 2,000 streams | 1,001 | 1 |
| SQL statements per message | 46 | 46 |
| Delivery p50 / p99 at 50 msg/s | 14 / 100 ms | 14 / 82 ms |
| Sends/s reached at 400 requested | 141 | 142 |
| `loader.js` / revalidation | 6,072 / 6,072 B | 2,738 / 0 B |
| `widget.js` / revalidation | 75,347 / 75,347 B | 26,243 / 0 B |
| `app.js` / revalidation | 1,315,782 / 1,315,782 B | 346,130 / 0 B |
| `app.css` / revalidation | 197,925 / 197,925 B | 35,146 / 0 B |

The chat path did not change in phase 1, so its numbers stay within noise. Phases 2 and 3 target it.

Review by Gemini 4 Neon (commit 5c103ff): satisfied with changes. What was done with each finding:

| Finding | Outcome |
|---|---|
| A send within 250 ms of typing left the text in the box | Fixed: the send empties the editor itself. No test: the operator app has no DOM test setup. |
| A reload within 250 ms lost the draft: `flushSync` does not run the effect that writes `sessionStorage` | Fixed: `setDraft` writes `sessionStorage` before it returns. |
| Presence rewrote the whole set every 10 s, and `SADD` with over about 125,000 members throws | Fixed: a renewal only extends the lease. The set is written whole, in chunks of 1,000 in one transaction, only after a lost write or when Valkey lost the key. Tested. |
| No test that a plain-text beat from a site that is not allowed gets refused | Added: it gets 403 and records no tab. |
| Stale draft spread in `thread.tsx` | Not changed: `setDraft` now updates from the latest drafts, which covers the case. |
| The first `ready` of the operator stream reloads every list | Declined: the lists load before the stream starts, so the reload picks up events between the two. Without it, a change in that gap is lost. |
| Unhashed `widget.js`, unminified `app.css`, widget keystroke state, `reading.ts`, `compose.ts` merge | `widget.js` and `app.css` done, keystrokes dropped, in the table further down. `reading.ts`: todo. The `compose.ts` merge: done, see newest-first widget chats in phase 5. |
| Noisy neighbour and operator fan-out benchmarks before phases 2 and 3 | Added to `bench.sh`. Numbers in the phase 0 table: fan-out holds, and a noisy workspace adds about 20 ms at p50 to the others. |

### Phase 2: the chat path

The plan's phase 2 (push payloads past Postgres, raw sockets) and 3.3 (PL/pgSQL, lock-free cursor)
were replaced after a profile of one message: 4 transactions and about 35 round trips per message,
with the workspace lock held across about 10 of them, and queued sends taking every pooled
connection. Pushing payloads past Postgres could lose a message, which AGENTS.md rules out.

| Item | Status | Notes |
|---|---|---|
| Stream wake checks access in the read's own transaction | done | Widget stream and key events stream. |
| Widget send: token lookup inside the send transaction | done | One transaction instead of two. A host token's contact update now rolls back with a refused send. |
| Shorter workspace lock in `appendMessage` | done | Access, retry lookup and the visitor's conversation in one statement after the lock. Message, event and conversation update in one statement. |
| At most 3 transactions per workspace hold or wait for connections | done | `db/workspace-turns.ts`, inside `withWorkspace`. The rest wait in memory, then get 503 as before. |
| Slow operator reads take their own 2 turns | done | `readSlowly`: search, analytics, site stats, the contact export, imported contacts, campaign estimates and the workspace export. On 100,000 conversations, one operator who typed a common word filled the 3 turns that sends use. The web role's pool went from 10 to 12 connections, so the 11 turns of one workspace never take them all. Postgres cancels such a read when its request ends, except a campaign estimate, which stops after 2 s a count, and the workspace export. Before that, an abandoned list of 50,000 imported contacts ran for 20 minutes. |
| `keyStillValid` inside the caller's transaction | done | It ran a second transaction of the same workspace inside the first, which the turns could deadlock. |
| `widgetWorkspace` inside a transaction | dropped | The middleware runs it as one statement outside any transaction, so moving it in saves a pool checkout, not a round trip. |
| `markAnswered` and `recheckCampaigns` under the lock | dropped | Tried for `recheckCampaigns`: a reply read the live campaigns before the append took the workspace row lock. The review found that an edit of a campaign's message committed meanwhile would send the old text, so the read stays under the lock. `markAnswered`'s read needs the conversation the append picks, and a read by visitor would need a new index on `outbound_message`. |
| Cache `widgetWorkspace` and `/appearance` | done | See 1.2 in phase 1. |
| A held outbound message asks for no list | done | While a conversation is open, a message with `ifConversationOpen: "hold"` waits. Each beat of the widget counted it, so the widget asked for the list each time, under the workspace's lock, and got none. `shownCount` now applies the rule of `waiting`. A beat with 1 held message takes 20 SQL statements instead of 32, and 22 ms instead of 40. |
| One write for the visitors who leave together | done | Each stream that ended wrote `last_seen_at` in a transaction of its own, in the turns that sends use. `last-seen.ts` runs 1 write per workspace at a time, and the visitors who leave during it share the next. With 1,000 streams of one workspace closed at once and opened again within a second, 3 runs each in turns: another visitor's slowest send took 0.9 to 1.6 s instead of 4.0 to 5.4, and all streams were back after 5.1 to 7.7 s instead of 8.8 to 13.5. In 2 of the 3 old runs, 318 and 911 attempts to open a stream failed, and 943 and 699 visitors lost their time. The new code had neither. |
| Push past Postgres, raw sockets, timing wheel | dropped | Risk of lost messages; the profile shows the database round trips, not the stream, as the cost. |

Measured back to back on the same machine load (labels `baseline-again`, `phase2-noturns`,
`phase2`):

| Metric | Baseline code | Phase 2 without turns | Phase 2 |
|---|---|---|---|
| SQL statements per message | 46 | 36 | 36 |
| Sends/s reached at 400 requested | 73 | 91 | 111 |
| Delivery p50 / p99 at saturation | 12.2 / 21.2 s | 10.6 / 15.2 s | 6.0 / 10.1 s |
| Delivery p99 at 50 msg/s | 331 ms | 140 ms | 171 ms |

A probe with the turn limit set to 1 and a detector for nested calls found one real nested
transaction, `keyStillValid`, now fixed. In the full suite, `auth.test.ts` "prints usage" timed out
once under a machine load average of 20. It passes alone, and the CLI starts in 1.1 s before and
after, so it is load, not a regression.

Review by Gemini 4 Neon (commit 2aad4be): satisfied with changes. It found every guarantee of
`appendMessage` and every visitor check intact, and no nested `withWorkspace` call left.

| Finding | Outcome |
|---|---|
| A forged or expired host token, or a foreign chat link, opened a transaction and took a workspace turn before its in-memory check refused it | Fixed: `checkToken` runs before the transaction. Tested: a forged token takes no connection. |
| Reads take the same 3 turns as writes, so a send burst delays stream reads; the worst wait is 5 s for a turn plus 5 s for a connection | Fixed: the three streams read in a read-only transaction with its own 3 turns (`readWorkspace`). Tested: a read in a workspace whose sends queue on its row lock answers at once. The turn's wait still does not count against the pool's: pg takes no shorter timeout per call, and a connect it gives up on still takes a connection later. |
| No test that a host token's contact update rolls back with a refused send, that a rotated signing secret ends a stream, or that a turn timeout answers 503 | Added: each test fails when the code it covers is broken. |

### Phase 3: database reads

`apps/server/load/reads.sh <label> [repository] [conversations]` seeds one workspace with the given
number of conversations (30% open, a third of those waiting), 10 messages each, and times each read
20 times. A profile of each slow read with `auto_explain` decided the items below, in place of the
plan's list.

| Item | Status | Notes |
|---|---|---|
| Inbox list picks its page before it reads previews | done | One query joined the newest message of every conversation with the status, then sorted them all. The page now comes from an index first. No migration. Under row-level security that index did not serve the status, which the next row fixes. |
| Inbox list and contact panel use their indexes | done | Postgres uses a condition in an index scan under row-level security only when its function is leakproof. An enum's equality and `lower()` are not, so each list page read every conversation of the workspace, and each opened contact read every visitor. The plan tests ran as the table owner and did not see it. Migration 0153 gives each status its own partial indexes in place of `conversation_list_idx` and `conversation_assignee_list_idx`, and 0154 adds `visitor_ids_with_email`, which runs as its owner like `visitor_search_ids`. At 100,000 conversations, finding a page of the open list reads 4 buffers instead of 2,084, and the contact panel reads 47 instead of 4,200. The assignee foreign key has no index now: only the purge of a workspace deletes members, and it took 8 ms more for each. |
| Message search uses the trigram index | done | Under row-level security Postgres does not use ILIKE in an index scan, so search read every message. Migration 0137 adds `message_search_conversations`, which runs as its owner and filters by the caller's workspace. |
| 3.2 summary columns on `conversation` | waiting count done, analytics deferred | The first answer was that every message write, edit, delete and merge must keep the columns right. For the waiting count, `conversation.waiting_since` leaves that to two triggers on `message` (migrations 0151 and 0152), and `waiting-since.test.ts` compares it with the messages after random writes of every kind. A waiting count over 15,000 open conversations, 5,000 of them waiting, reads 47 buffers instead of 49,610. A send's triggers take 0.2 ms more. Analytics still cost 640 ms for 90 days at 50,000 conversations. |
| Visitor name, email and user ID search | done | Migrations 0138 and 0139: `visitor_search_trgm_idx` and `visitor_search_ids`, which runs as its owner like `message_search_conversations`. At 50,000 visitors, p50: a search by a visitor's email took 12 ms instead of 74, a rare word 15 ms instead of 74. A visitor update writes the index too: 30,000 single-row updates of `last_seen_at` took 2.0 to 2.1 s instead of 1.5 to 1.6 s, about 18 µs each, and the app writes it at most once a minute per visitor. |
| Imported history search | done | `imported_search_conversations` reads the message index and the new `imported_contact_search_trgm_idx`. At 50,000 imported conversations, p50: a rare word took 9 ms instead of 356, a contact's email 7 ms instead of 349. A common word, which 37,470 of the 50,000 conversations hold, took 446 ms instead of 484: the function finds them in 140 ms, then each one's row and shown-message check take the rest, as in the live search's 161 ms. |
| Just-in-time compilation off | done | `ensureRoles` sets `jit = off` on the app and worker roles. Postgres 18 compiles a query again for every run once its estimated cost passes 100,000. With 100,000 contacts, the **Everyone** list in Contacts spent about 0.6 s of its 0.8 s there. On the roles, the setting reaches installs that exist and a Postgres of your own, and works through PgBouncer, which refuses it as a connection option. A role keeps it after a downgrade, until `ALTER ROLE dinghy_app RESET jit`. |
| 3.1 read pool, prepared statements, session cache | dropped | Phase 2's turns already cap a workspace's connections, and slow reads wait in their own lane of the same pool. A session cache must be invalidated on every sign-out, role change and removal, for 2 short queries per request. |
| Search for a common word | done | `conversation_search_page` and `imported_search_page` pick the page. The trigram index finds every match before the page can be sorted, so a word in all of 1,200,000 messages read 57,603 buffers in 3.6 s. Now the search samples the newest 400 conversations, and when enough of them match, reads them newest first up to a full page: 305 buffers and 5 ms. A word that fails the sample takes the index as before, and `EXECUTE` plans the last step with the number of matches, so a rare word no longer reads every conversation of the workspace: 10 ms instead of 17. Below 100,000 events, or 1,000 imported conversations, there is no sample. A word in 5 to 25% of the conversations costs about what it did. |
| Site statistics find a page's title by its newest hour | done | For each of the 8 top pages, the query sorted every hour of the period to find the newest one with a title. It now reads `site_hour` by its key, newest first, and stops at the first title. On a workspace with 200 pages in each hour, 90 days take 234 ms instead of 1,056 and 30 days 75 ms instead of 329. The rows are the same. |
| Compressed API answers | inbox list only | No shipped proxy compresses, because Caddy's `encode` can buffer SSE. A full page of the inbox list goes from 61 KB to 9 KB for 0.5 ms of CPU, and the first row comes after 0.68 s instead of 0.96 s on fast 3G. The size of a compressed answer can give away a secret next to text that an attacker chose (BREACH). So `gzipJson` is set on one route, whose answer holds no key, token or signed link. The session cookie is `SameSite=Lax`, so another site can open the address with it, and the server then sends the answer plain because of `Sec-Fetch-Site`. What remains is someone who writes to the chat, watches the operator's network, and tests a guess about another conversation in the list at each full load. A live event loads only the changed rows, which stay under 4 KB and plain. Threads hold signed file links and settings hold secrets, so both stay plain. The live visitors stay plain too: a page address there can hold a reset or invitation token from the site, next to titles that any visitor chooses, and the page asks again every 15 seconds, so an attacker could test a guess again and again. |
| 3.3 PL/pgSQL send, lock-free cursor, group commit | dropped | See phase 2. |
| 3.4 event partitioning, queue tables, autovacuum settings | dropped | No measurement shows a cost: `pruneOnce` is already linear. Partitions add a maintenance job. |

Measured back to back, 50,000 conversations and 500,000 messages (labels `phase2-50k`,
`phase3-50k`, p50 in ms):

| Read | Phase 2 | Phase 3 |
|---|---|---|
| Open list, first page | 98 | 16 |
| Closed list, first page | 239 | 18 |
| One operator's open list | 53 | 13 |
| Search, rare word | 579 | 120 |
| Search, word in 15% of messages | 573 | 256 |
| Waiting count | 95 | 77 |
| Analytics, 90 days | 637 | 668 |

At 10,000 conversations every read already took under 125 ms (label `phase2-reads`). To time an
older commit, copy `reads.ts` and `reads.sh` into its checkout first: they arrived in phase 3.

Review by Gemini 4 Neon (commit 6e2b358): satisfied with the code, the migration and the results.
It found the list rows, order and paging unchanged for every filter, and the search function as
safe as the existing definer functions.

| Finding | Outcome |
|---|---|
| The search function's test gave both workspaces the same conversation ID, so a leak could hide behind `DISTINCT` | Fixed: distinct IDs, a search for the other workspace's text, one pooled connection for the search without a context, and a test that the worker role cannot run it. |
| The plan tests passed on the old list query too | Fixed: they now require the limit right on the index scan. They fail on the old query. |
| Imported history search has the same index problem | Fixed, in the table above. |
| `reads.sh` cannot time a commit from before phase 3 | Noted above. |

### Phase 4: the worker and images

`apps/server/load/alerts.sh <label> [repository] [backlog]` runs the real worker in process with the
pool sizes of `main.ts`. A local HTTP server stands in for the push service, so each alert is
encrypted and sent. It writes a backlog of visitor messages to 3 operators with a device each, times
the drain, then times 30 single messages sent at random moments while the worker is idle.

A profile showed the worker idle for most of a drain: Postgres ran its statements in 2.5 s of the
13 s. The cost was the order of the work. Each pass made the rows for up to 50 events one by one,
and only then started sends, so during a burst sends ran at 50 a second while rows came at 400.

| Item | Status | Notes |
|---|---|---|
| Wake an idle worker | done | Each operator wake also publishes on `dinghy:worker`, which `main.ts` turns into `worker.wake()`. A lost wake only waits for the 2 s poll. |
| Sends in their own loop | done | Each event's rows wake the sends at once. A wake during a pass is kept, so the loop looks once more. |
| Chat images at most 2560 pixels | done | The plan said 2048. 2560 keeps text in a screenshot of a large screen readable. |
| A small copy of each chat image | done | The chats draw about 300 pixels wide, and downloaded the full image for it. They now load a WebP at most 900 pixels wide, quality 75: a phone photo went from 727 to 104 KB and a desktop screenshot from 444 to 20 KB. 720 pixels made 76 and 14 KB, but text looked soft on a screen with 3 pixels to a point. An image whose copy would be over half its size gets none. |
| Set-based fan-out | partial | Up to eight visitor messages share the same recipient lookup. Email limits still take a workspace lock. Mentions, handoffs, transcripts and operator replies keep their own rules and run individually. See the [local capacity check](measurements.md#local-chat-and-alert-queues). |
| One query to plan a delivery | dropped | Tried: one query read the workspace, the message, the handoff note, the member and the visitor, which took 5. Statements per alert went from 18.9 to 15.1, but a drain of 3,000 push alerts got slower. In four runs of `alerts.sh` each, taken in turns, it took 22.4 to 24.4 s against 19.8 to 21.9 s for `main`. The round trips to a local Postgres cost less than the wider query. |
| Resize in the browser before upload | done | In the widget and the web inbox, a JPEG of 1 MB or more goes at 2560 pixels on its longest side, as JPEG at quality 0.85, with its EXIF orientation. A PNG keeps its transparency and goes as it is. Any failure, or a result that is not smaller, sends the original. It added 170 bytes to `widget.js`, gzipped. The 5 MB limit applies to the resized photo, and a JPEG of up to 20 MB may be picked: one of 10.7 MB and 48 megapixels goes as 785 KB. |
| Purge a deleted workspace in batches | done | Migration 0156. The purge was one transaction, and the maintenance loop waited for it. A workspace with 1,200,000 messages took 375 s, and another workspace's scheduled messages waited 186 s at p50 and 364 s at most. Each pass now removes up to 1,000 rows: the same messages waited 0.3 s at p50, 2.3 s at p95 and 6.0 s at most, and the purge took 669 s. Both ran under a machine load of 30 to 60. A long transaction elsewhere on the same Postgres, such as a backup, keeps the removed rows from being cleaned up and makes batches slower: 1 of them took 49 s. |
| Slow steps beside the maintenance loop | done | File deletions, two-step sign-in removals and the cloud's lifecycle run beside the loop, one run of each at a time. While a file store hung, a scheduled message went out 11.2 s late at p50, now 1.2 s. While a mail server hung with 20 billing emails due, 0 of 14 scheduled messages went out in 42 s, now all 14, 1.2 s late at p50, as with no fault. |
| The MCP tool `get_conversation` uses the cached reply time | done | `usualReplySeconds` in `widget-settings.ts`, which the widget's header already used. Every call computed the median of 30 days of first replies: p50 60 ms to 9 with 100,000 conversations, 11 to 9 with 1,000. The value can be 5 minutes old. |
| Read Intercom threads side by side | done | 10 at once, against a stand-in that answers in 400 ms and enforces Intercom's limit: 440 ms per conversation before, 65 after, with the same rows. It made 970 requests a minute of the 10,000 that Intercom gives a workspace's own apps together. |
| Read Zendesk tickets side by side | dropped | Zendesk answers 100 Conversation Logs a minute for an account, or 300 with its High Volume add-on. Only a ticket's audits and its log now come together: 73 tickets a minute before, 98 after. The add-on's accounts reach 143. |
| Two images at a time, `worker_threads`, webhook keep-alive | dropped | Unmeasured. One image at a time keeps chat clean on 2 vCPUs, which `docs/measurements.md` shows. |

Measured back to back with 1,000 messages to 3 operators (labels `old-alerts`, `phase4-alerts`):

| Metric | Before | After |
|---|---|---|
| New alert while idle, p50 | 954 and 1,116 ms | 22 and 39 ms |
| New alert while idle, p95 | 1,857 and 1,988 ms | 29 and 70 ms |
| Drain of 3,000 alerts | 12.8 and 16.5 s | 9.3 and 12.2 s |

For a 12-megapixel JPEG on one core: the old full-size encode took 145 ms and stored 2.3 MB, and
the capped encode takes about 90 ms and stores 380 KB.

To time an older commit, copy `alerts.ts` and `alerts.sh` into its checkout first.

Review by Gemini 4 Neon (commit 7987c68): satisfied with the results and the design. It found no
lost delivery or wake, no race on the in-flight sets, and the 2560 cap right for every caller of
`processImage`.

| Finding | Outcome |
|---|---|
| A subscribe that failed at startup was never retried, so the worker fell back to polling for good | Fixed: it subscribes on every `ready`, and looks once, as wakes sent while it was away are gone. |
| The wake test checked fan-out only, not that the alert went out | Fixed: it counts pushes. It fails when fan-out no longer wakes the sends. |
| The send loop could claim webhooks after `stop()` began | Fixed: it checks the stop between the two claims. |
| The worker stopped before its wakes disconnected | Fixed: wakes disconnect first. |
| Each alert wake also runs an empty webhook claim | Declined: one indexed query on an empty partial index, during a burst only. |
| Comments on the store timeout and the wake channel overstated | Fixed. |

### Phase 5: the operator app and the widget in a browser

`node apps/server/load/browser.ts [runs]` starts the e2e server with 40 conversations and drives a
real Chromium. It times the inbox to its first row with a warm cache, with 50 ms of latency on each
request, and with an empty cache on a CPU slowed 4 times. It times a thread switch inside the page,
counts its requests, and reads Chrome's script time for it. On a host page, it counts the widget's
requests for a new visitor and for a returning one.

The server runs on the same machine, so outside the latency run a request costs no round trip. A
real network adds one round trip to each request that waits for another.

Measured on the code of phase 4:

| Metric | Value |
|---|---|
| Inbox, first row, warm cache | 195 ms, 22 requests, 16 to the API |
| Inbox, first row, warm cache, 50 ms latency | 353 ms |
| Inbox, first row, empty cache, slow CPU | 671 to 690 ms, 510 KB transferred, all compressed |
| Thread switch | 30 ms, of which the messages request is 15 ms. 95 ms on a slow CPU. 6 requests |
| Switch back to the last thread | 30 ms: nothing is kept |
| Widget for a new visitor | 3 requests, 3.3 KB, launcher in 40 ms |
| Widget for a returning visitor with an open conversation | 10 requests per page view, one of them a held stream, with the chat closed |

A first version of the script timed Playwright's click, which waits for the row to hold still,
and kept the sign-in tab open beside the measured one. It reported 75 ms switches. The review
caught it, and the numbers above come from the corrected script.

The browser profile of a switch put a third of its script time in one function: `clockTime` made a
new `Intl.DateTimeFormat` for each time it showed, and the switch renders the inbox list again, a
time for each row.

| Item | Status | Notes |
|---|---|---|
| One date formatter per set of options | done | `format.ts`. The same text, tested against the browser's own methods. A bad date still reads "Invalid Date", where a formatter throws. The cache reads the time zone's name once a minute and empties when it changes, so a tab follows a move of the computer's zone. Keys made of offsets could not tell some zones apart, such as Athens and Cairo. |
| Code splitting | dropped | Tried and measured: `app.js` fell from 413 to 230 KB gzipped, but 11 shared chunks load with it. The cold transfer fell only from 510 to 466 KB, the cold first row from 690 to 636 ms, and a warm one did not change. A tab open across a release would fail to load a chunk. React, Tiptap and the text table, which the inbox needs, are over half of the bundle. The patch is not kept. |
| One bootstrap request | done, without a new endpoint | The app remembers the last workspace on this device, so at `/` with no filter it asks for that workspace's first inbox page beside `/me`. The inbox's first load takes that answer if it asks for the same page within 10 seconds. A reload with a conversation open, and a notification's link, name only the workspace and the conversation, so they ask early too, for the workspace in the address. A workspace the account cannot open answers 404, and a signed-out person's request 401, and nothing takes either. |
| Reloads on a stream's `ready` | dropped | A stream that resumes from its cursor replays the events since, or skips them when there are more than 100, but a read in another tab, a visitor's receipts, a page card's shows and a member's new name or picture record none. So each `ready` must load the list, the open thread, the campaigns and the team, as it does. Recording events for those writes would let a resumed stream skip them. |
| Contact loads wait for the messages | done | The thread takes the visitor from the list row, so `/contacts/:id` and `/imported` start beside `/messages`. A conversation opened from a link still waits. |
| Inbox rows render again on each switch | done | Rows are memoized. The list passes them a selection object and a select function that stay the same and read its latest render, so a switch draws the two rows whose selection changed. Each row also gets today's date and the time zone, so its times follow midnight and a move. A switch's script fell from 16 to 12 ms. |
| Patched SSE deltas and a client store, optimistic writes | dropped | Too many moving parts: a second copy of the server's state in the client, kept right by hand for each event kind. The stream already reads events from Postgres, so this is not a Valkey question. The next row does a smaller thing, without that copy's rules. |
| An event refreshes only the changed inbox rows | done | Each event made every open inbox download its whole first page: 61 KB for 50 rows on the web and 121 KB for 100 rows on the phone. Now the client sends its cursor with `changedOnly=true`, and the server answers the changed rows that belong in the list, the IDs that changed and the counts: 1.4 KB for one change. This is not the dropped item above. The server still decides which rows belong and what each holds, with the same query and filters, and the client has no rule for any event kind: it removes the named rows, adds the ones it got and sorts by the server's own keys. The server answers a whole page when it cannot name every change, and the client asks for one every 2 minutes, on `ready`, when a snooze ends and when closes empty a fifth of a page. A test on Postgres compares 11 filters, queues and sorts with a fresh read after random changes. |
| Analytics draws again on each inbox event | done | The page is memoized. It gets today's date and the time zone, as an inbox row does, so its days follow midnight and a move. A calendar day is written in UTC with the shared formatters of `format.ts`, where each day of a chart and each of 168 hour cells made its own. |
| Persistent composer | done | The inbox makes one Tiptap editor, and each thread's composer shows it. Measured first with the composer removed: it was 6 of a switch's 18 ms of script, and 32 of 84 ms on a slow CPU. A key's draft save that still waits goes to the thread it was typed in. A switch starts a new editor state, so Cmd+Z cannot bring another thread's text into this one: the review found it could, and a test covers it. The editor's options are made once, as Tiptap sets new options again on each render of the inbox. Editing a sent reply keeps an editor of its own. |
| Visitors makes 3 formatters for each row on each draw | done | `place.ts` keeps one per time zone. With 200 people on the site and a CPU 4 times slower, a chat event on the open page costs 0.12 to 0.22 s of main-thread work instead of 0.28 to 0.36. A refresh costs 0.15 to 0.30 s instead of 0.39 to 0.54. |
| Memoize the rows, tiles and list of Visitors | dropped | It saved about 10% more of that work for a chat event, and 12% for the pointer on a row. Most of what is left is style and paint. The page would have needed stable copies of the functions the inbox passes it. |
| Keep the last answer of Contacts, Campaigns, Analytics and Visitors | dropped | It showed a page again in 20 ms instead of 340 on a 300 ms round trip. The page then held old data until the new answer came. A loading state is better than data that can be wrong. |
| Keep the last threads in memory | dropped | On this machine it would save the 15 ms request on a return to a thread only. On a real network it saves one round trip. It needs care for expired image URLs, edits made meanwhile and a sign-out. |
| Newest-first thread pages | done | `GET .../messages?before=end` answers the newest page, and `before=<seq>` the page before it. The thread shows the newest page, then loads the older ones above it. The log keeps the operator's place itself, with `overflow-anchor: none`, as Safari has no scroll anchoring. |
| Newest-first widget chats | done | The stream sent a visitor's whole history on each page load with the chat open, and the widget drew the panel again for each message. With `newest=true` it sends the newest 50, and the widget draws a replay once. `GET .../messages/older?before=<seq>` answers the page before a message. On a 400 kbps line with 400 ms of latency, a chat of 1,012 messages was ready in 1.2 s instead of 13.9 s, with 33 KB instead of about 800 KB. |
| Lazy chat for returning visitors | dropped | A returning visitor's page view loads the chat. It holds a stream only while the visitor has an open conversation, where the chat must load anyway: the measured visitor had just chatted. With only closed conversations, skipping the chat would save `/me` and `/outbound-messages` and the bundle's run on the host page, and would lose the page journey and `setContext()` values that the chat reports for operators. Moving those reports into the loader costs most of its 452 bytes of headroom. |
| Per-key widget loader with the look inlined | dropped | The launcher waits for `loader.js` then `/appearance`: two round trips. It would save one, only for sites that change their snippet. |
| Service worker asset cache, `content-visibility` | dropped | The bundles are immutable in the HTTP cache already, and the lists hold 50 rows. |
| Unhashed `widget.js`, unminified `app.css`, widget keystroke state, from phase 1 | done, keystrokes dropped | The build hashes the chat and writes the hash into the loader's link, and the server keeps that URL a year. A loader cached from before a release gets the short cache. `app.css` is minified: 35.2 KB brotli before, 23.7 KB after. Each widget line already keeps its parsed Markdown with `useMemo`, so a key parses no message again. Moving the draft out of the chat's root would need a store, for no measured cost. |
| Campaign settings and totals go stale in an open Campaigns page | done | A settings save records `workspace.changed`, which an open Campaigns page counts as a campaign change. A page card's shows and reads and a reached goal record no event, as one comes with each page view, so an open list reads its totals again each minute. |

Measured back to back, 7 runs each, two rounds:

| Metric | Before | After |
|---|---|---|
| Thread switch | 34 and 29 ms | 26 and 25 ms |
| Script time of a thread switch | 26 and 24 ms | 19 and 18 ms |
| Thread switch, slow CPU | 99 and 93 ms | 84 and 81 ms |

Measured again after the branch review, with the mouse click and the zone check, 7 runs each:

| Metric | Before | After |
|---|---|---|
| Thread switch | 30 and 29 ms | 28 and 26 ms |
| Script time of a thread switch | 26 and 24 ms | 20 and 18 ms |
| Thread switch, slow CPU | 105 and 98 ms | 82 and 76 ms |

Review by Gemini 4 Neon (commit 51b208d): not satisfied. It agreed with dropping code splitting,
the asset cache, the per-key loader and the thread cache, and with the open product decision.

| Finding | Outcome |
|---|---|
| The switch timing counted Playwright's click checks, and the script time its injected code | Fixed: the page clicks the row itself and watches for the text. Switches are 30 ms, not 75. |
| The sign-in tab stayed open, and the slow switch overlapped the loads of the switch before it | Fixed: the tab closes, and the slow switch waits for quiet. |
| A bad date made the formatter throw, where the Date methods said "Invalid Date" | Fixed and tested. The test fails on 51b208d. |
| Measured with no round trip, so waits behind other requests did not show | Fixed: a run with 50 ms latency, and the drops that rested on it are now todos with numbers. |
| The reasons for dropping the bootstrap request and the deltas were wrong | Fixed: the first row needs two round trips, the stream reads Postgres, and the composer remounts. Recorded as todos above. |
| Cold bytes counted the loads after the first row, and a missing timing could count as -1 | Fixed. |
| The tracker lacked the returning visitor's measurement, the row renders and the phase 1 todos | Fixed: `browser.ts` measures a returning visitor, and the table lists both. |

Re-check by Gemini 4 Neon (commit e7680cf): satisfied with the code, the results and the tracker.

| Finding | Outcome |
|---|---|
| The page's `click()` has no click count, so the app took it for a key and did not focus the reply | Fixed: a mouse event with a click count. The back-to-back table above used the old click. With focus, a switch is 29 ms and 19 ms of script. |
| A missing row or empty text would hang or answer at once | Fixed: the switch fails with an error instead. |
| Bytes at the first row can miss a response whose size is still being read | Not changed: the large files finish long before the row, so it misses a few KB at most. |
| "10 requests and a held stream" read as 11 | Fixed: the stream is one of the 10. |

Measured back to back with `browser.ts`, 5 runs each, two rounds, 50 ms of latency unless noted.
The harness now seeds a thread of 450 messages, and times the contact load of a switch:

| Metric | Before | After |
|---|---|---|
| Contact load of a thread switch | 132 and 133 ms | 56 and 55 ms |
| A thread of 450 messages, to its newest message | 297 and 293 ms | 82 and 80 ms |
| The same, with no latency | 127 and 120 ms | 44 and 38 ms |
| Thread switch, to its text | 83 and 84 ms | 84 and 80 ms |
| Inbox, first row | 341 and 339 ms | 356 and 354 ms |

The first row was 15 ms slower in both rounds. No change of this branch runs before the first row, and the gap is under the 50 ms of one round trip, so it is left as noise until a quiet server measures it.

Measured back to back with `browser.ts`, 5 runs each, two rounds, after the composer, the rows, the
early inbox page and the minified stylesheet:

| Metric | Before | After |
|---|---|---|
| First row, 50 ms latency | 346 and 335 ms | 236 and 240 ms |
| First row, empty cache, slow CPU | 644 and 564 ms | 543 and 535 ms |
| Bytes before the first row, empty cache | 512,064 | 471,271 |
| Thread switch | 27 and 28 ms | 23 and 26 ms |
| Thread switch, slow CPU | 84 and 76 ms | 63 and 59 ms |
| Script time of a thread switch | 18 and 18 ms | 11 and 12 ms |
| Thread switch, 50 ms latency | 83 and 80 ms | 69 and 69 ms |

### Phase 6: runtime

| Item | Status | Notes |
|---|---|---|
| 6.1 a mode with no Valkey | dropped | Decided above: one code path for one server and many. |
| 6.2 Bun as the runtime | todo, needs a quiet server | Bun 1.4.4 runs the web role's `main.ts` with no change, through `@hono/node-server`. Two rounds of `bench.sh`, with `oven/bun:1.4.4-slim` in place of `node:24-slim`, disagreed more between rounds than between runtimes: the second Node round delivered at 3.6 s p50, so other work loaded the machine. Node stays. |

Measured back to back (labels `phase6-node`, `phase6-bun`, `phase6-node2`, `phase6-bun2`):

| Metric | Node | Bun | Node again | Bun again |
|---|---|---|---|---|
| Steady delivery p50 | 15 ms | 38 ms | 3,620 ms | 16 ms |
| Steady delivery p99 | 91 ms | 581 ms | 5,354 ms | 57 ms |
| Sends/s at saturation | 116 | 71 | 77 | 148 |
| SQL statements per message | 36 | 36 | 35.3 | 36 |

The second Node round delivered 908 of 984 messages before the run ended, so 35.3 counts reads
that had not happened yet, not fewer statements. Under saturation the first Bun round also lost 3
connections ("socket hang up"). No Node run in `.dev/bench/results.jsonl` has done that.

What a decision on Bun needs:

- `Bun.serve({ fetch: app.fetch, idleTimeout: 0 })` in place of `@hono/node-server`, which is what
  the plan asked to measure. Bun's default idle timeout would close a stream before its heartbeat.
- Every role of the one image: `web`, `worker`, `all`, `chat` and `cli.ts`, as the image cannot
  run one role on Node and another on Bun.
- A check of `sharp`, `pg`, `iovalkey`, `better-auth`, `web-push` and `nodemailer`. No load script
  signs in an operator, so `better-auth` needs its own test.
- Memory per open stream over a long run. `bench.sh` records no memory, so this comes from the
  CX23 runs of `docs/measurements.md` and `scripts/capacity-check.sh`, which runs `node` in the
  container and needs that changed too.
