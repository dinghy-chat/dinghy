---
title: How to test a live chat widget before launch | Dinghy
nav: Test a live chat widget
description: Use two browsers and a phone to test chat delivery, replies, page changes and missed messages. Find the first step that breaks.
date: 2026-12-31
topic: Build and self-host
order: 52
card: A launch checklist for two browsers and a phone
image: test-live-chat-widget
share: Test your chat widget
related: /live-chat-widget, /blog/sse-behind-cloudflare, /docs/troubleshooting
---

# How to test a live chat widget before launch

A chat button can open on a site that can't send a message. The quickest way to catch this is to send a question from a private window and answer it from the inbox. Keep both windows open. The answer should arrive without a reload.

Run the test on the address customers use. A preview at `staging.example.com` can work while `www.example.com` fails.

## Get three things ready

- Open the support inbox in your usual browser. Tell anyone else on duty which messages are yours.
- Open the published site in a private window. If the chat asks for an email, enter a test address you can read.
- Take a phone off Wi-Fi. Open the same site on mobile data so you can test a different connection and a smaller screen.

Use a different short code for each visitor. When a teammate replies “yes” to the wrong conversation, it can look like both tests passed.

![The private window shows Blue 41 and the reply Blue 42. A separate chat on the phone shows only Green 11.](/img/illustrations/test-live-chat-widget-codes.webp)

## Run these checks in order

| Check | What to do | What you should see |
|---|---|---|
| First message | Send “Blue 41” in the private window. | A single new message in the right workspace. |
| Live reply | Answer “Blue 42” from the inbox. | The private window shows the answer without a refresh. |
| Page change | In the same tab, follow a link from `/pricing` to `/help`, for example. Use two pages with the same widget, scheme, host and port. | Both Blue messages are still in the chat. |
| Second visitor | On the phone, stay signed out and send “Green 11”. | A separate conversation. The phone has no Blue messages. |
| Small screen | Type a long question on the phone and send it. Reply “Green 12” from the inbox. | You can reach Send with the keyboard open, read “Green 12” and close the chat to use the page. |
| Missed reply | If the Blue chat has your test email and reminders are on, close the private window. Reply “Blue 43” from the inbox. Leave the conversation open. | An email with “Blue 43” arrives after the reminder delay. |

If your site supports sign-in, send a message as one test account. Sign out and sign in as a second account in the same browser. Stop the launch if the second account can see the first account's message. Check that your app calls [`Dinghy.reset()` at sign-out](/docs/add-to-your-site#show-who-is-chatting).

## Find the first failed check

**No button.** Open the network panel in the browser's developer tools and reload. Look for `loader.js`. If there's no request, check that the published page includes the tag. If the browser blocks it, compare your [content security policy](/docs/add-to-your-site#if-your-site-has-a-content-security-policy) with the addresses in your tag. A custom launcher can also hide the default button.

**The button opens but sending fails.** In Dinghy, open **Settings > Install**. Compare **Allowed sites** with the address after the browser finishes any redirects. Use the scheme, host and port if present. Leave out the path. For example, allowing `https://example.com` doesn't cover `https://www.example.com`.

**The answer appears only after a reload.** The reply made it to the server. Check the live connection next. If you host Dinghy behind a proxy, check whether it holds small updates until a buffer fills. Here's [how Dinghy keeps the stream open](/blog/sse-behind-cloudflare).

![A failed live update leaves only the first message visible. The reply appears after the visitor reloads the page.](/img/illustrations/test-live-chat-widget-reload.webp)

**The email never comes.** Look under “Blue 43” in the inbox. **Read in chat** means the visitor saw the answer, so Dinghy can skip the reminder. **Email failed** means Dinghy couldn't send it. Check the [visitor email delay](/docs/operator-guide#visitor-emails) before you retry. The default is five minutes, and Dinghy waits at least 15 minutes between reminders to the same visitor.

If the chat never asked for an email, check **Settings > Appearance** and make sure your server can send mail. To test what happens outside business hours, run the [closed-tab test](/blog/after-hours-live-chat#run-the-closed-tab-test).

## Keep a record for the next release

Copy this into the launch checklist. Record the first failure before changing any settings. Leave customer messages out of the report.

```template
Date and time zone:
Published page after redirects:
Browser and phone:
Test message code:
First failed check:
What I expected:
What I saw:
Result after the fix:
```

Repeat the first two checks whenever you change the domain, the page template or the proxy. A new hostname is easy to miss when the button still looks exactly the same.
