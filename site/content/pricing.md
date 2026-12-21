---
title: Dinghy pricing: Cloud from $9 a month, or free on your own server | Dinghy
nav: Pricing
description: Compare three flat Cloud plans from $9 to $39 per workspace per month, or self-host for free. Every plan includes all features and unlimited conversations.
date: 2026-12-11
updated: 2026-12-21
order: 0
card: From $9 a month, or free on your server
stat: From $9
---

# Dinghy pricing

All plans include every feature and unlimited conversations.

<section id="the-two-ways-to-run-it" aria-labelledby="plans">
  <h2 class="visually-hidden" id="plans">Hosting plans</h2>
  <div class="price-cards">
    <div class="hosting-plan tile-yellow" id="how-much-does-dinghy-cost">
      <h3>Dinghy Cloud</h3>
      <svg class="plan-icon" viewBox="0 0 112 88" aria-hidden="true">
        <circle cx="76" cy="33" r="20" fill="var(--yellow)"/>
        <path d="M76 4v3m29 26h-3M96 13l-2 2M56 13l2 2"/>
        <path fill="white" d="M26 70a16 16 0 0 1-2-32 24 24 0 0 1 46-2 17 17 0 0 1 22 15 10 10 0 0 1-2 19Z"/>
        <path d="M24 38q6-1 10 2m36-4 2 6m20 9q-4-1-7 1"/>
        <path stroke="var(--blue)" d="M26 79h18m8 0h32"/>
      </svg>
      <p class="plan-price"><small>From</small> $9 <span>per workspace per month</span></p>
      <ul id="do-you-charge-per-seat-or-per-conversation">
        <li>Plans for 5, 15 or 50 teammates</li>
        <li>5, 25 or 100 GB of file storage</li>
        <li>We run updates and backups</li>
      </ul>
      <details class="cloud-plans">
        <summary class="btn btn-navy">Choose a Cloud plan</summary>
        <p>Choose a plan to sign up. Prices are in USD per workspace per month.</p>
        <a href="https://app.dinghy.chat/signup?plan=cloud">
          <strong>Cloud</strong><b>$9</b>
          <span>5 teammates · 5 GB</span>
        </a>
        <a href="https://app.dinghy.chat/signup?plan=plus">
          <strong>Cloud Plus</strong><b>$19</b>
          <span>15 teammates · 25 GB</span>
        </a>
        <a href="https://app.dinghy.chat/signup?plan=business">
          <strong>Cloud Business</strong><b>$39</b>
          <span>50 teammates · 100 GB</span>
        </a>
      </details>
    </div>
    <div class="hosting-plan tile-blue" id="is-there-a-free-plan">
      <h3>Self-hosted</h3>
      <svg class="plan-icon" viewBox="0 0 112 88" aria-hidden="true">
        <path d="M71 29V5"/>
        <path d="M71 6l23 6-23 7Z" fill="var(--red)"/>
        <rect x="19" y="23" width="74" height="23" rx="6" fill="white"/>
        <rect x="19" y="47" width="74" height="23" rx="6" fill="white"/>
        <path d="M31 35h17m-17 24h17"/>
        <path stroke-width="5" stroke="var(--blue)" d="M72 35h.1m9 0h.1M72 59h.1m9 0h.1"/>
        <path stroke="var(--blue)" d="M26 79h32m8 0h18"/>
      </svg>
      <p class="plan-price">Free <span>on your own server</span></p>
      <ul>
        <li>Unlimited teammates</li>
        <li>Storage limited by your disk</li>
        <li>You run updates and backups</li>
      </ul>
      <a class="btn btn-white" href="/docs/self-hosting">Host it yourself <span aria-hidden="true">→</span></a>
    </div>
  </div>
  <p class="cloud-contact">Need more than 50 teammates or 100 GB of storage? <a href="mailto:hello@dinghy.chat">Contact us</a>.</p>
</section>

<section class="plan-questions" aria-labelledby="questions">
<div>

## Questions

<a id="what-a-team-pays-elsewhere" href="/compare/">Compare live chat prices <span aria-hidden="true">→</span></a>
</div>
<div>
<details id="how-does-cloud-billing-work">
<summary>How does Cloud billing work?</summary>

The workspace owner chooses a plan at signup and pays through Stripe. Each workspace has a flat monthly price, plus VAT or sales tax where applicable. To change plans, the owner opens **Billing** and selects a new plan in Stripe. When you upgrade, Stripe charges the difference for the rest of the billing period. A smaller plan starts at the next renewal. There’s no free trial. Cancel anytime.

</details>
<details id="what-happens-at-the-cloud-limits">
<summary><span id="what-if-my-team-has-more-than-5-people">What happens if I reach a Cloud limit?</span></summary>

Dinghy never upgrades your plan automatically. There are no overage charges. Text chat keeps working. If you need more room, an owner can select **Change plan** in **Settings > Billing**. If you already use Cloud Business, [contact us](mailto:hello@dinghy.chat).

**Team.** The owner and pending invitations count toward your plan’s teammate limit. To invite someone else, remove a teammate or cancel an invitation in **Settings > Team**.

**Files.** Dinghy blocks uploads that would exceed your plan’s storage limit, including images and imports. Chat attachments expire after 12 months. An owner or admin can [free up space sooner](/docs/operator-guide#plan-and-usage).

</details>
<details id="whats-included">
<summary>What’s included in every plan?</summary>

Every plan includes the widget, shared inbox, saved replies, notes, labels, files, business hours, campaigns, outbound messages, analytics, API, webhooks and MCP server. There are no paid add-ons. The widget shows “Live chat by Dinghy” on every plan.

Get [phone alerts](/docs/operator-guide#phone-notifications) in the web app or in Dinghy Chat for [iPhone](https://apps.apple.com/app/id6836451908) or [Android](https://play.google.com/store/apps/details?id=chat.dinghy.operator). Cloud includes push notifications for both apps. On your own server, native alerts require Apple Push Notification service for iPhone or Firebase for Android.

</details>
<details id="self-hosting">
<summary>What do I need to host Dinghy?</summary>

You pay for one Linux server with 2 vCPUs and 4 GB of memory. Dinghy is open source and runs without a Cloud account or license check. See [what a small server can handle](/docs/measurements).

</details>
<details id="does-dinghy-charge-for-ai">
<summary>Does Dinghy charge for AI?</summary>

No. Dinghy has no built-in AI. You can [connect your own agent](/blog/bring-your-own-ai-agent) through MCP or the API and pay your model provider directly. A person reviews and sends each draft.

</details>
</div>
</section>
