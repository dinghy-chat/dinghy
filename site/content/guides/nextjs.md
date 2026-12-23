---
title: How to add a live chat widget to a Next.js app | Dinghy
nav: Next.js
description: Add the Dinghy live chat to a Next.js app with next/script in the root layout. And how to show which signed-in user is chatting.
date: 2026-11-08
updated: 2026-12-12
order: 9
card: Use next/script in app/layout.tsx or pages/_app.tsx.
logo: nextdotjs
share: Add live chat to Next.js
---

# Add a live chat widget to Next.js

[Get your tag](#get-your-tag), then follow the path for your router. Add the script once in the file that wraps every page.

- [App Router](#app-router) uses `app/layout.tsx`.
- [Pages Router](#pages-router) uses `pages/_app.tsx`.

After the test, you can [identify signed-in visitors](#show-who-is-chatting).

## Get your tag

It's in the Dinghy operator app, under Settings > Install. You need two values from it, the script address and the `data-key`:

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

Add your site under Allowed sites in Settings > Install, like `https://www.example.com`. For local work, add `http://localhost:3000` too.

Replace the example `src` and `data-key` in your chosen file with the values from your tag.

## App Router

In `app/layout.tsx`:

```tsx
import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script
          src="https://chat.example.com/widget/loader.js"
          data-key="wk_your_public_key"
          strategy="lazyOnload"
        />
      </body>
    </html>
  );
}
```

`lazyOnload` loads the script when the browser is idle. That's what the Next.js docs suggest for chat widgets. The `data-key` attribute goes straight through to the script tag.

**Test the layout.** Open a page under the root layout. Send a chat and reply from your Dinghy inbox. Follow a link within that layout and check that the chat stays open. Skip to [signed-in users](#show-who-is-chatting) if you need them.

## Pages Router

Same component, in `pages/_app.tsx`:

```tsx
import type { AppProps } from "next/app";
import Script from "next/script";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <Component {...pageProps} />
      <Script
        src="https://chat.example.com/widget/loader.js"
        data-key="wk_your_public_key"
        strategy="lazyOnload"
      />
    </>
  );
}
```

**Test the app.** Send a message from a page under `pages/`. Follow a Next.js link to another page while the chat is open. Reply from the inbox and check that the answer appears on the second page.

## Show who is chatting

If your app has accounts, your server can tell Dinghy who the user is. Then their chat follows them across devices, and your team sees their name and email. You can add `attributes` too, like their plan. The [add to your site](/docs/add-to-your-site#show-who-is-chatting) page shows how.

Your server signs a short token with the workspace's signing secret. It's in Settings > Install, under Identify signed-in users. Keep that secret on the server. This example uses an App Router route handler and the `jose` package. With the Pages Router, use an API route for the same POST request.

```tsx
// app/api/dinghy-token/route.ts
import { SignJWT } from "jose";
import { getUser } from "@/lib/auth"; // your own auth

const secret = new TextEncoder().encode(process.env.DINGHY_SIGNING_SECRET);

export async function POST() {
  const user = await getUser();
  if (!user) return new Response("Not signed in", { status: 401 });
  const token = await new SignJWT({ name: user.name, email: user.email })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("wk_your_public_key")
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(secret);
  return new Response(token);
}
```

Then, in a client component that renders for signed-in users:

```tsx
"use client";
import { useEffect } from "react";

declare global {
  interface Window {
    Dinghy?: { q?: unknown[][]; identify?: (token: () => Promise<string>) => void };
  }
}

export function DinghyIdentify() {
  useEffect(() => {
    const getToken = async () => {
      const response = await fetch("/api/dinghy-token", { method: "POST" });
      if (!response.ok) throw new Error("Could not get a Dinghy token");
      return response.text();
    };
    if (window.Dinghy?.identify) window.Dinghy.identify(getToken);
    else (window.Dinghy ??= { q: [] }).q?.push(["identify", getToken]);
  }, []);
  return null;
}
```

If the component runs before the chat script loads, the call waits in the queue. When the user signs out, call `Dinghy.reset()`, so the next person on that computer can't read the chat. The full token rules are in [Show who is chatting](/docs/add-to-your-site#show-who-is-chatting).

## If you use a Content Security Policy

Allow your Dinghy address in `script-src`, `connect-src` and `img-src`. Dinghy doesn't need `unsafe-inline`.
