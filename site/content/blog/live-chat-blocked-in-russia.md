---
title: Live chat widget not loading in Russia? A proxy fix | Dinghy
nav: Live chat widget blocked in Russia
description: A Dinghy chat widget stalled after 7 KB on a home connection in Russia. What researchers have measured about the block, and the nginx proxy that got the chat working.
date: 2026-12-03
updated: 2026-12-12
topic: Build and self-host
order: 7
card: A chat widget stalled after 7 KB. Here's the nginx setup that worked
image: live-chat-blocked-in-russia
share: Getting live chat to load in Russia
---

# How one customer got their chat widget working in Russia

On a customer's home connection in Russia, our widget script stopped downloading after about 7 KB of 70 KB. Then it hung, with no error. With a VPN on, it loaded.

We put the same files behind Amazon CloudFront, and they stalled the same way. From servers in Russian data centers, they downloaded in full. On the same home connection, files from large, well-known CDNs also loaded in full.

The customer then set up a small nginx proxy on their own subdomain and pointed the widget at it. The chat loaded on the same home connection. [Skip to the proxy setup](#the-proxy-setup) or [check its limits](#what-it-does-not-fix).

## What others measured

- [Cloudflare reported](https://blog.cloudflare.com/russian-internet-users-are-unable-to-access-the-open-internet/) on June 26, 2025 that since June 9, Russian providers had let through "only the first 16 KB of any web asset" for sites on its network. Cloudflare puts that at 10 to 14 packets. It names Rostelecom, Megafon, Vimpelcom, MTS and MGTS, and cites separate reports about Hetzner, DigitalOcean and OVH.
- [Contributors to net4people](https://github.com/net4people/bbs/issues/490), a forum that tracks internet censorship, reported in June 2025 that connections to foreign data centers froze after about 15 to 20 KB, with no reset. A later report put the cutoff at about 25 packets. Results varied by region, most of all on mobile networks.
- The same thread reported an allowlist. A connection goes through when the server name, which the browser sends in plain text when it opens a secure connection, is on a list. A later report described a second list that works by IP address range.
- [A Habr author](https://habr.com/ru/articles/1008164/) described the same filtering in Moscow and St. Petersburg on March 9, 2026, with a cutoff around 16 to 20 KB. In the author's test, about 1,000 of the top million domains passed.

None of these reports says how to get a domain on the allowlist.

An allowlist would explain what we saw. Big, well-known domains load in full. A small company's domain stalls, even on the same CDN.

## The proxy setup

The idea is a server that visitors in Russia can reach, which passes the widget's traffic on to Dinghy Cloud. In our tests, servers in Russian data centers reached Dinghy Cloud in full.

![The widget download stalled on the customer's direct connection. It finished through their nginx proxy.](/img/illustrations/live-chat-blocked-in-russia-proxy.webp)

1. Pick a server that the affected visitors can reach. If your site is hosted in Russia, its server works.
2. Point a subdomain, such as `chat.yoursite.ru`, at that server.
3. Add one of the configs below, for nginx or Caddy.

### With nginx

Install a TLS certificate for the subdomain, then add this to nginx. Change the certificate paths to yours. On Debian and Ubuntu, the CA bundle is at the path shown.

```nginx
server {
  listen 443 ssl;
  server_name chat.yoursite.ru;
  ssl_certificate /etc/letsencrypt/live/chat.yoursite.ru/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/chat.yoursite.ru/privkey.pem;

  location ~ ^/(widget/|v1/widget/) {
    proxy_pass https://app.dinghy.chat;
    proxy_set_header Host app.dinghy.chat;
    proxy_ssl_server_name on;
    proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 3;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Cookie "";
    proxy_buffering off;
    proxy_read_timeout 120s;
    client_max_body_size 11m;
  }

  location / {
    return 404;
  }
}
```

The proxy passes only the widget's paths. `client_max_body_size` lets visitors upload files up to Dinghy's 10 MB limit. The chat stays open on one long response, and Dinghy sends a ping on it every 25 seconds, so a 120-second `proxy_read_timeout` is enough. [How Dinghy keeps live chat open](/blog/sse-behind-cloudflare) explains the stream.

### With Caddy

Caddy gets the TLS certificate for the subdomain by itself:

```text
chat.yoursite.ru {
	@widget path /widget/* /v1/widget/*
	handle @widget {
		reverse_proxy https://app.dinghy.chat {
			header_up Host app.dinghy.chat
		}
	}
	respond 404
}
```

Caddy streams the chat without buffering and sets no upload size limit, so this is all it needs. We tested it with Caddy 2.10: the chat stayed open for over two minutes and the pings came through.

### With a CDN in Russia

If you have no server in Russia, a CDN with servers there can do the same job. Yandex Cloud CDN and Selectel CDN are two. Point it at `app.dinghy.chat` and turn caching off. We have not tested one, so check that the chat stays open for a few minutes and that replies arrive.

### Then change the widget tag

In your widget tag, change only the host in `src` to your subdomain. Keep `/widget/loader.js`, your `data-key` and the other attributes:

```html
<script src="https://chat.yoursite.ru/widget/loader.js" data-key="wk_your_public_key" async></script>
```

The widget sends its requests to the address it loaded `loader.js` from, so they go through your proxy. Keep your site's origin, such as `https://www.yoursite.ru`, under **Allowed sites** in **Settings > Install**. The browser still reports your site as the origin.

If your site has a Content Security Policy, allow `https://chat.yoursite.ru` in `script-src`, `connect-src` and `img-src`. Keep `https://img.dinghychat.com` in `img-src` and `connect-src`. [The policy guide](/docs/add-to-your-site#if-your-site-has-a-content-security-policy) has the full list.

Last, test on an affected connection with the VPN off. Open the chat, send a message, and check that a reply appears without a page refresh.

## What it does not fix

Dinghy Cloud sees your proxy's IP address for every visitor who uses it. In one workspace, those visitors share one set of limits: 20 new visitors an hour, 60 messages a minute and 50 open chats at once. If you block the proxy's address in Dinghy, everyone behind it is blocked. If you use the new tag for all your visitors, not only the ones in Russia, the limits apply to all of them. If those limits are too low for you, write to hello@dinghy.chat.

Visitors still load chat images and download files from `img.dinghychat.com`. Those downloads can still stall.

Your team still opens `app.dinghy.chat` directly, and chat links in emails still point there. If someone on your team cannot load it, a VPN worked for this customer.

## The other option: host it yourself

Dinghy is open source, so you can [host it yourself](/docs/self-hosting) on a server inside Russia. Then the widget, the images and the dashboard come from that server. Test them from an affected connection before you switch.
