---
title: Proactive live chat examples and when to send them | Dinghy
nav: Proactive live chat
description: Try four proactive chat invitations for pricing, checkout and setup. See when to offer help, when to stay quiet and how to measure replies.
date: 2026-11-22
updated: 2026-12-28
topic: Run support
order: 1
card: Four invitations, when to send them and how to count replies
image: proactive-live-chat
share: Say hello on your pricing page
---

# Proactive live chat examples and when to send them

Proactive live chat means you offer help before a visitor opens the chat. On a pricing page, try asking about the part of the decision that usually slows people down.

```template
Switching from another chat tool? Ask us what you can bring over.
```

A visitor might reply, “Can I keep my old conversations?” Now your team knows where to start.

## Which chat invitation fits the page?

| Where the visitor is | When to try it | What to say |
|---|---|---|
| Pricing | After 20 seconds on the plan table | “How many people need access? I can work out the monthly cost.” |
| Checkout | When someone returns to the delivery options | “Which country are you shipping to? I can check the delivery dates.” |
| Installation guide | When the page has been open for a minute | “Is the button missing, or can you see it but can't send a message?” |
| Import screen | When your app reports a failed import | “Did the file fail to upload, or did some rows get skipped?” |

Treat these times as starting points. Someone reading a long guide might be following it perfectly. If you know the import failed, use that event instead of guessing from time on the page.

Skip the invitation when a visitor already has a conversation open. If nobody can answer, show [when you'll be back](/blog/after-hours-live-chat). Don't promise to check a delivery date while your shipping team is asleep.

## Set up the message

Install the [live chat widget](/live-chat-widget) first and add your site to **Allowed sites** under **Settings > Install**. Then open **Campaigns** as a workspace owner or admin.

![A visitor on the pricing page sees a small card above the chat button after 20 seconds and replies, and the inbox shows the campaign message followed by the reply.](/img/illustrations/proactive-live-chat-pricing-prompt.webp)

1. Create a draft. Name it **Help on the pricing page**.
2. Choose the page trigger. Enter `/pricing` for that exact path, or `/pricing*` if you also have pages below it. Set the wait to 20 seconds.
3. Leave the audience open to everyone and leave variants off. This allows the prompt to reach visitors who have never chatted.
4. Paste the message above or write your own question.
5. Choose a preview card and set the conversation to start on reply. Leave email off.
6. Select **Send me a test** to check the message. Then select **Go live** and confirm the trigger.

Open the published pricing page in a private window. Wait 20 seconds, then reply to the card. The inbox shows the campaign message followed by your reply. Repeat on a different page to check the path rule. The card can show again after a full page reload, so check that behavior on the site where you run it.

## Read the results

Open the campaign's **Results**. See how many people read, replied to or dismissed the card. If people ask about importing their old conversations, answer that question on the pricing page itself.

For example, suppose the card appeared 200 times and got eight replies. That's four replies per 100 appearances. A reload can show the card again, so this doesn't mean 4% of visitors replied.

Read the eight conversations. If six people asked about a fee, put the fee beside the price. A lower reply count after that change could mean the page now answers the question.

To stop the prompt, pause the campaign. You can change the text or timing and resume it. **Pause all campaigns** stops sends from every campaign in the workspace.

## When a page is the wrong trigger

If your app knows a customer's export just finished, have your server report an event such as `export.finished`. An event campaign can send a message to the matching contact. If your code already picks the person and the exact message, use the outbound messages API for a single send.

![There are three ways to start a message: a page trigger for anyone on a page, an event campaign when your server reports an event such as export.finished, and the outbound messages API for one send that your code chooses.](/img/illustrations/proactive-live-chat-three-triggers.webp)

- [Campaign triggers, audiences and results](/docs/campaigns)
- [Send one outbound message with the API or SDK](/docs/outbound-messages)
- [Set up chat for signed-in SaaS users](/for/saas)
