# Replies by email

- [Set up Cloudflare](#receive-replies-through-cloudflare) if your domain is on Cloudflare.
- [Set up Shipmail](#receive-replies-through-shipmail) to keep the emails in a mailbox.

The settings go in `.env` on your server, next to `compose.yaml`.

A visitor who left your site gets your team's replies and the transcript by email. [Live chat transcripts](https://dinghy.chat/blog/live-chat-transcripts) covers when to send one and how long to keep it. With replies by email on, they can answer that email, and their answer lands in the conversation as if they had written in the chat. It is off until you set `INBOUND_EMAIL_DOMAIN` and a receiver for its mail, and it needs a mail server for the emails that go out (`SMTP_URL`).

Each email to a visitor then has its own reply address, `reply+<workspace>.<token>@<INBOUND_EMAIL_DOMAIN>`, which leads to that one conversation. Mail apps show the workspace's name with it. The address works until 90 days after its last use. Mail to it reaches Dinghy in one of two ways, and both can be on at once:

- A forwarder posts the raw email to `/v1/inbound-email`, signed with `INBOUND_EMAIL_SECRET` (see [the API](api.md#replies-by-email)). Dinghy documents one forwarder, a Cloudflare Email Worker, below. It needs a domain on Cloudflare and no paid plan.
- [Shipmail](#receive-replies-through-shipmail) keeps the email in a mailbox and posts a webhook. Dinghy downloads the email, takes it and deletes it from the mailbox.

Other mail providers post their own formats, so they need an adapter that turns their post into the forwarder's.

The same receiver handles [support email](operator-guide.md#support-email). An owner or admin creates an address in **Settings > Workspace** and forwards the team's support email to it. Dinghy groups messages by sender. Forwarded email can still show the original mailbox in `To`. Include the Dinghy address in `Delivered-To`, `X-Forwarded-To`, `X-Original-To`, `Envelope-To` or `Received`. The Worker below uses the first one. To prevent loops, Dinghy ignores mail sent from `MAIL_FROM`, or from the team's own [sender address](operator-guide.md#sender-address), to the support address.

## Receive replies through Cloudflare

1. Pick a subdomain for the reply addresses, such as `reply.example.com`, on a domain that Cloudflare runs. It takes no other mail, so use a subdomain that nothing else uses.
2. In Cloudflare, open **Email > Email Routing** for the domain, and add the subdomain. Cloudflare adds its MX and TXT records.
3. Make a secret of at least 32 characters, such as with `openssl rand -hex 32`.
4. Create a Worker with the code below. In its settings, add the variable `DINGHY_URL` with your `PUBLIC_URL` as its value, and the secret `INBOUND_EMAIL_SECRET` with the value from step 3.
5. In **Email Routing > Routing rules** for the subdomain, set the catch-all address to **Send to a Worker**, and pick this Worker.
6. In `.env`, set `INBOUND_EMAIL_DOMAIN=reply.example.com` and `INBOUND_EMAIL_SECRET` to the same secret, then run `docker compose up -d --wait`.

```js
// Include the forwarding address before signing the email. The original To header
// can still show the team's mailbox.
export default {
  async email(message, env) {
    const raw = await new Response(message.raw).arrayBuffer();
    const body = await new Blob([`Delivered-To: ${message.to}\r\n`, raw]).arrayBuffer();
    const time = Math.floor(Date.now() / 1000);
    const signed = await new Blob([`${time}.`, body]).arrayBuffer();
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.INBOUND_EMAIL_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
    const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const answer = await fetch(new URL("/v1/inbound-email", env.DINGHY_URL), {
      method: "POST",
      headers: {
        "content-type": "message/rfc822",
        "dinghy-inbound-signature": `t=${time},v1=${hex}`,
      },
      body,
    });
    if (answer.ok) return;
    // A retry cannot fix these two, so the sender gets a permanent refusal.
    if (answer.status === 404) {
      message.setReject("This address takes no replies. Open the chat on the website to write.");
      return;
    }
    if (answer.status === 413) {
      message.setReject("This email is too large. Open the chat on the website to write.");
      return;
    }
    // Anything else, such as 401 from secrets that differ, or a busy or down server, throws instead
    // of rejecting the email for good, and shows in the Worker's logs.
    throw new Error(`Dinghy answered ${answer.status}`);
  },
};
```

To test it, answer a reply email from Dinghy. The answer shows in the conversation within seconds. If it does not, the Worker's logs in Cloudflare show what Dinghy answered: 401 means the two secrets differ or the server's clock is more than 5 minutes off, and 404 means the address is not a current one.

## Receive replies through Shipmail

1. In [Shipmail](https://shipmail.to), add a subdomain for the reply addresses, such as `reply.example.com`, and set the DNS records Shipmail lists, so that its mail comes to Shipmail. Use a subdomain that nothing else uses.
2. Create the mailbox `reply@reply.example.com`. Mail to every `reply+…` address of the subdomain lands in it. Its ID, which starts with `mbx_`, is `SHIPMAIL_MAILBOX_ID`.
3. Create an API key for that mailbox only, with the scopes `messages:read`, to download each email, and `messages:write`, to delete it. If the mailbox holds flagged mail for review, add `messages:review`, or Dinghy cannot download a held email. The key is `SHIPMAIL_API_KEY`.
4. Create a second API key with the scope `webhooks:write`, to create the webhook. Dinghy's key needs no access to webhooks, so keep this one out of `.env`, and delete it once the webhook exists. Then create a webhook for `message.received`, with `mailbox_ids` set to that mailbox only and no `domain_ids`, so that no other mail reaches Dinghy. In the command below, `SETUP_KEY` is that second key, `MAILBOX_ID` is `SHIPMAIL_MAILBOX_ID` and `PUBLIC_URL` is the address of your Dinghy server, as in `.env`:

```sh
SETUP_KEY=sm_live_...
MAILBOX_ID=mbx_...
PUBLIC_URL=https://chat.example.com
curl -X POST https://shipmail.to/api/v1/webhooks \
  -H "Authorization: Bearer $SETUP_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"$PUBLIC_URL/v1/inbound-email/shipmail\",\"events\":[\"message.received\"],\"mailbox_ids\":[\"$MAILBOX_ID\"]}"
```

5. Copy the `secret` from the answer into `SHIPMAIL_WEBHOOK_SECRET`. Shipmail shows it only this once.
6. In `.env`, set `INBOUND_EMAIL_DOMAIN=reply.example.com` and the three `SHIPMAIL_` settings, then run `docker compose up -d --wait`.

Dinghy deletes each email from the mailbox once it took it, dropped it as an automatic answer, or refused it for good, such as for an address that is not a current one or a blocked visitor. An email for an unpaid or suspended workspace stays in the mailbox, so nothing is lost while the workspace is closed. It comes in by itself after the workspace opens again, within a minute or two once the worker's hourly sweep has seen it, and Dinghy then deletes it from the mailbox. If the workspace never opens again, Dinghy deletes the email from the mailbox after 90 days. When the server is busy or Shipmail cannot be reached, Dinghy answers with an error, the email stays, and Shipmail retries. A retry never adds the email twice. The worker sweeps the mailbox when it starts and once an hour, so a reply whose webhook delivery failed for good still comes in, within about 70 minutes of its arrival. Shipmail's webhook deliveries show what Dinghy answered: 401 means the webhook secret differs or the server's clock is more than 5 minutes off, and 500 means Dinghy could not download or delete the email, so check the API key and its scopes.

## What Dinghy keeps

Dinghy takes the plain text of the answer, or its HTML made into text. Each email from Dinghy starts with "Write your reply above this line", and Dinghy keeps only what is above the quote of that line. Without the line, it keeps the whole text, and it never cuts a signature. Up to 5 attachments go in the conversation, with the same types and size limits as the chat. An email is at most 25 MB, so with the forwarder, a proxy of your own must accept 26 MB on `/v1/inbound-email` (see [Behind your own reverse proxy](self-hosting.md#behind-your-own-reverse-proxy)). The server holds at most 4 emails at a time, so a fifth waits for the forwarder's retry. Out-of-office answers and other automatic emails are dropped, and one address takes at most 20 emails an hour.
