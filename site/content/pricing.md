---
title: Dinghy pricing: $9 a month flat, or free on your own server | Dinghy
nav: Pricing
description: Dinghy Cloud is $9 a month per workspace for up to 5 teammates, with no per-seat or per-conversation fees. Self-hosted Dinghy is free, with every feature.
date: 2026-12-11
updated: 2026-12-12
order: 0
card: $9 a month for the team, or free on your server
stat: $9 flat
---

# Dinghy pricing

Both plans include every feature and unlimited conversations.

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
      <p class="plan-price">$9 <span>a month for the team</span></p>
      <ul id="do-you-charge-per-seat-or-per-conversation">
        <li>Up to 5 teammates</li>
        <li>1 GB of file storage</li>
        <li>We run updates and backups</li>
      </ul>
      <a class="btn btn-navy" href="https://app.dinghy.chat/signup">Get Dinghy Cloud <span aria-hidden="true">→</span></a>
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
</section>

<section class="plan-questions" aria-labelledby="questions">
<div>

## Questions

<a id="what-a-team-pays-elsewhere" href="/compare/">Compare live chat prices <span aria-hidden="true">→</span></a>
</div>
<div>
<details id="how-does-cloud-billing-work">
<summary>How does Cloud billing work?</summary>

Each workspace costs $9 a month, plus VAT or sales tax where applicable. There are no fees per seat or conversation. You pay through Stripe when you create the workspace. There’s no free trial. Cancel anytime.

</details>
<details id="what-happens-at-the-cloud-limits">
<summary><span id="what-if-my-team-has-more-than-5-people">What happens if I reach a Cloud limit?</span></summary>

There are no overage charges. Text chat keeps working.

**Team.** The owner and pending invitations count toward the five spots. To invite someone else, remove a teammate or cancel an invitation in **Settings > Team**.

**Files.** Dinghy blocks uploads that would exceed 1 GB, including images and imports. Chat attachments expire after 12 months. An owner or admin can [free up space sooner](/docs/operator-guide#plan-and-usage).

</details>
<details id="whats-included">
<summary>What’s included in both plans?</summary>

Both include the widget, shared inbox, saved replies, notes, labels, files, business hours, campaigns, outbound messages, analytics, API, webhooks and MCP server. There are no paid add-ons. The widget shows “Live chat by Dinghy” on both plans.

[Phone alerts](/docs/operator-guide#phone-notifications) work through the web app. The [Android app](https://play.google.com/store/apps/details?id=chat.dinghy.operator) gets alerts automatically on Cloud. Self-hosting requires Firebase for native Android alerts.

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
