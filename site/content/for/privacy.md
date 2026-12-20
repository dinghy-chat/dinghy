---
title: Privacy-friendly live chat you can self-host | Dinghy
nav: Privacy
description: Compare the data stored by the chat widget, Dinghy Cloud, the Dinghy website and a self-hosted server.
date: 2026-11-09
updated: 2026-12-20
order: 6
card: Check where chat data goes and how long each copy stays.
---

# Privacy-friendly live chat

| Where | What gets stored | How long |
|---|---|---|
| [Embedded widget](#what-the-widget-stores-in-the-browser) | A browser token lets a visitor return to a conversation. The widget sets no cookies. | After a year without a visit, the browser starts a new chat. [Site totals](#what-site-analytics-counts) stay on the server for 182 days. |
| [Dinghy Cloud](#dinghy-cloud) | We store conversations and attachments for the workspace. | Messages stay during the subscription. Files stay for 12 months. See [retention after cancellation](/privacy#retention). |
| [Dinghy website and web app](/privacy#site-analytics) | PostHog uses a cookie and browser ID for analytics and session replay. The embedded widget does not include PostHog. | Our policy gives no fixed replay period. [Ask about your data](/privacy#rights). |
| [Dinghy Cloud on iOS and Android](/privacy#mobile-analytics) | If you allow session replay, PostHog receives masked snapshots, taps, screen names, the platform and your operator ID. | Our policy gives no fixed period for screen views or replays. [Ask about your data](/privacy#rights). |
| [Self-hosted server](#self-hosting-keeps-the-data-with-you) | You choose where to store [messages, contacts and files](#what-the-server-keeps). | Local backups keep the newest 7 copies. Set a separate [retention rule for off-site backups](/docs/self-hosting#backups). |

## What the widget loads

The tag loads `loader.js` from your Dinghy address. When a visitor opens the chat, the rest of the chat loads from the same address. It talks only to that address, plus a separate address for images and files if you set one up. No fonts, scripts or pixels from anyone else.

The operator app has a live list of visitors. For that, each open tab sends a small beat to your Dinghy address when the page loads, and once a minute while it's visible. A beat holds a random ID that lives only in the page's memory, the page's address without the query string, its title, the referring site on the first beat, and the browser's time zone. Your server looks up the country of the request's address in a database inside the server, then drops the address. A tab leaves the live list 90 seconds after its last beat. A beat does not create a contact. Your server can create one by identifying a user, upserting a contact or sending an outbound message.

Under a Content Security Policy, the widget needs only your Dinghy address in `script-src`, `connect-src` and `img-src`. [The CSP section](/docs/add-to-your-site#if-your-site-has-a-content-security-policy) has the lines.

## What site analytics counts

Dinghy saves hourly totals for visits and page views, with breakdowns for pages and referring sites. Analytics combines those totals with counts from conversations visitors started. It keeps these totals for 182 days, without cookies or a stored visitor ID in the totals. See [live chat analytics without cookies](/blog/live-chat-analytics-without-cookies).

## What the widget stores in the browser

No cookies. A visitor who never uses the chat gets nothing in `localStorage` or `sessionStorage`. Once they send a message, the widget keeps a token in local storage, under a key that starts with `dinghy:`. That's how their chat is still there after a refresh. It also notes in `sessionStorage` that the chat is open, so a reload in the same tab opens it again. If the browser blocks storage, the chat still works for that page view. `Dinghy.reset()` also writes a short marker there, so other open tabs of your site start over.

If a browser doesn't come back for a year, it starts a new chat. For signed-in users of your app, the widget doesn't store your token at all. Your page passes it again on each load. Call `Dinghy.reset()` at sign-out and the chat ends in that browser.

## What the server keeps

For each visitor, the server keeps:

- The messages, images and files they send.
- The pages they visit once they've started a chat, with each page's title, so your team sees what they were looking at. Only the address and path, never the query string or the part after `#`. A visitor who never chats leaves no page history. The server keeps the newest 100 pages per visitor and deletes them after 90 days.
- A short device line, like "Chrome on macOS", and when they were last seen. Not the full User-Agent.
- Country and time zone for contacts stored by Dinghy. Not the IP address it used to find the country.
- An email, only if they type one in, or if your site sends it for a signed-in user.
- Your user ID, name, email and any attributes your server signs, for signed-in users.
- A hash of their browser token, never the token itself.
- The address an email reply came from, if they answer one of your replies from their mail app.
- For signed-out visitors, a keyed hash of their latest IP address, so a block still works after they clear their browser.

While a visitor with an open conversation types, the widget passes their unsent words to your team's open inbox. The server stores none of them. An owner or admin can turn this off in Settings > Workspace, and then the widget stops sending unsent text.

Owners and admins can delete a conversation and its images and files for good, or a contact with all their conversations. An owner can delete the whole workspace. The worker then deletes its conversations, visitors, settings, images and files within minutes. But if you self-host, your nightly backups still hold that data until newer backups replace them.

## Self-hosting keeps the data with you

A self-hosted Dinghy needs no third-party account and no API key, and sends no telemetry. You pick the server and the country it's in.

Dinghy has no AI of its own and sends nothing to an AI service. If you connect your own bot through MCP or the API, it reads conversations with the access you gave it, so the messages go wherever that bot sends them. Run a self-hosted model and they stay on your machines. See [Live chat for AI agents](/for/ai-agents).

Two parts are optional, and both go to services you choose. Email needs a mail server, for sign-in links, reply emails and [transcripts](/blog/live-chat-transcripts). S3 storage is for images, files and backups. Leave both off and Dinghy still works, all on one server.

Browser alerts for your team use web push, which goes through the push service of the operator's browser, like Apple's or Google's. The standard encrypts the payload, so the push service can't read it.

The [self-hosting guide](/docs/self-hosting) has the install. The [architecture page](/docs/architecture) explains how workspaces are kept apart in the database.

## Dinghy Cloud

On Dinghy Cloud, we run the server, so your chats are stored with us. The widget is the same: no cookies or ad tracking. If you later want the data on your own machine, an owner downloads an export from Settings > Workspace. It has the conversations, contacts, outbound messages, team, settings and chat attachments, and it imports into a self-hosted Dinghy. [Moving a workspace](/docs/self-hosting#moving-a-workspace) has the steps.

## When Dinghy isn't the right fit

- You need a vendor to sign specific legal paperwork or certifications for you. Check what you need with your own advisor before you pick any chat tool. If you self-host, that job is yours.
- You can't run a server and need the data in a specific country. [Ask us](mailto:hello@dinghy.chat) where the cloud runs before you sign up.
- You want end-to-end encrypted chat. Dinghy doesn't do that. The server stores messages as they are, so your team can read them in the inbox.

## Get started

[Run Dinghy on your own server](/docs/self-hosting) or [start on Dinghy Cloud](https://app.dinghy.chat/signup?plan=cloud) for $9 a month.
