// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { link, type Paragraph } from "../../apps/server/src/letter.ts";
import { PLANS, type Plan, TRIAL_DAYS } from "../plans.ts";

type Details =
  | { topic: "checkout"; plan: Plan; canTry: boolean }
  | { topic: "inviteexpiry"; address: string }
  | { topic: "storage"; used: string; limit: number }
  | { topic: "seats"; limit: number }
  | { topic: "up"; plan: Plan; price: string }
  | { topic: "down"; plan: Plan; price: string; current: Plan; starts: Date }
  | { topic: "undo" | "overlap"; end: Date }
  | { topic: "gracefirst"; end: Date; deadline: Date }
  | { topic: "updates"; firstName: string }
  | { topic: Tip };

export type Tip =
  | "stuck"
  | "alerts"
  | "testchat"
  | "quietsetup"
  | "saved"
  | "campaigns"
  | "analytics"
  | "pages"
  | "results"
  | "hours"
  | "notes"
  | "assign"
  | "wait"
  | "labels"
  | "articles"
  | "ratings"
  | "support"
  | "visitors"
  | "mobiletip"
  | "snooze"
  | "quiet"
  | "lost"
  | "backtip";

const planName = (plan: Plan) => plan[0]?.toUpperCase() + plan.slice(1);
const day = (date: Date, year = false) =>
  date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    ...(year && { year: "numeric" }),
  });

export function followUp(
  details: Details,
  name: string,
  url: (page: string) => string,
): { subject: string; body: Paragraph[] } {
  switch (details.topic) {
    case "checkout":
      return {
        subject: "Any questions about Dinghy?",
        body: [
          details.canTry
            ? `You set up ${name} yesterday but didn’t start your free trial. Was there anything you wanted to ask me first?`
            : `You set up ${name} yesterday but didn’t finish the payment. Was there anything you wanted to ask me first?`,
          ...(details.canTry
            ? [`The trial is free for ${TRIAL_DAYS} days, and you don’t need a card to start it.`]
            : []),
          "Just hit reply. It comes straight to me.",
          [
            "You can ",
            link(`finish setting up ${name} here`, `${url("")}&plan=${details.plan}`),
            ". If you’ve changed your mind, no worries. I won’t send another reminder.",
          ],
        ],
      };
    case "stuck":
      return {
        subject: "Need a hand getting the chat on your site?",
        body: [
          "If you’ve added the code and the chat still isn’t showing up, send me a link to the page. I’ll have a look.",
          "If you’re unsure where to put the code, just tell me what you built the site with.",
        ],
      };
    case "alerts":
      return {
        subject: "Get an email when someone writes",
        body: [
          [
            "You don’t have to keep the inbox open all day. You can ",
            link(`get an email when someone writes to ${name}`, url("settings/notifications")),
            ".",
          ],
          "We group messages from the same chat, so if someone sends a few in a row you’ll get one email.",
        ],
      };
    case "testchat":
      return {
        subject: "Try the chat on your phone",
        body: [
          "One easy way to try the chat is to open your site on your phone and send yourself a message.",
          [
            "You can answer from ",
            link(`${name}`, url("")),
            " on your computer and see both sides of the chat at once.",
          ],
        ],
      };
    case "quietsetup":
      return {
        subject: "How did the setup go?",
        body: [
          `It’s been a week since you started setting up ${name}. Did you get everything working the way you wanted?`,
          "If you got stuck somewhere, just tell me where. I’ll help you with the rest.",
        ],
      };
    case "saved":
      return {
        subject: "For questions you get a lot",
        body: [
          [
            "You can save an answer you’ve already sent. Open ",
            link("the chat", url("")),
            ", click the little menu on your message and choose “Save as reply”.",
          ],
          "Take out any personal details first, as your team can use it too.",
          "Next time the question comes up, type / and pick your answer. You can still change it before you send it.",
        ],
      };
    case "campaigns":
      return {
        subject: "You can say hi first",
        body: [
          "If there’s a page on your site where people often need a hand, you can have Dinghy say hi there.",
          [
            "There’s a template in ",
            link("Campaigns", url("campaigns")),
            " called “Help on your pricing page”. It waits 20 seconds before asking if someone needs help picking a plan.",
          ],
          "You can change both the page and the message.",
        ],
      };
    case "analytics":
      return {
        subject: "Did everyone get a reply?",
        body: [
          `Now that you’ve had a few chats in ${name}, there’s a quick way to check if you missed anyone.`,
          [
            "Look for “No first reply” in ",
            link("Analytics", url("analytics")),
            ". If there’s a number there, click it to see the chats. It even includes the ones you closed without replying.",
          ],
        ],
      };
    case "pages":
      return {
        subject: "Which pages do people visit most?",
        body: [
          "You can see which pages people visit most, even if they never open the chat.",
          [
            "In ",
            link("Analytics", url("analytics")),
            ", choose Your site and look for Top pages. You’ll also see which sites people came from.",
          ],
        ],
      };
    case "results":
      return {
        subject: "See who replied to your campaign",
        body: [
          "You can read the replies to your campaign together, without having to find each chat in the inbox.",
          [
            "Open ",
            link("Campaigns", url("campaigns")),
            " and choose Results for the one you sent. As soon as someone answers, you’ll see “View conversations with replies” there.",
          ],
        ],
      };
    case "hours":
      return {
        subject: "Let people know when you’ll be back",
        body: [
          [
            "You can ",
            link("set your usual hours", url("settings/business-hours")),
            " once and leave the rest to Dinghy.",
          ],
          "When you’re closed, the chat tells people when you’ll be back, in their own time zone. It also asks for their email so your reply can reach them.",
        ],
      };
    case "notes":
      return {
        subject: "Leave a note for a teammate",
        body: [
          [
            "You can bring a teammate into ",
            link("a chat", url("")),
            " without having to send them a link or explain what’s going on.",
          ],
          "Switch from Reply to Note and type @ to pick their name. They’ll get an alert and can read the whole conversation.",
          "Only your team can see the note.",
        ],
      };
    case "assign":
      return {
        subject: "Take turns answering chats",
        body: [
          [
            `If a few of you look after ${name}, Dinghy can `,
            link("give each of you a turn", url("settings/automations")),
            " when a new chat comes in.",
          ],
          "It only picks someone who’s online. If everyone’s out, the chat stays in the inbox for anyone to take.",
          "Happy choosing your own chats? You can leave things as they are.",
        ],
      };
    case "wait":
      return {
        subject: "A reminder when someone’s waiting",
        body: [
          [
            "You can ",
            link("ask Dinghy to let you know", url("settings/automations")),
            " if someone’s still waiting for a reply after 10 minutes.",
          ],
          "You can pick a shorter or longer wait, too. If you’ve set your business hours, only the time you’re open counts.",
        ],
      };
    case "labels":
      return {
        subject: "Find chats that started on the same page",
        body: [
          [
            "You can ",
            link("give chats a label", url("settings/automations")),
            " based on the page where they start.",
          ],
          "For example, you could label chats from /pricing with “pricing”. Then you can read all the questions people asked there by picking that label in the inbox.",
        ],
      };
    case "articles":
      return {
        subject: "Add help articles to your chat",
        body: [
          [
            "If you’ve got a saved reply you use a lot, you’re most of the way to your first ",
            link("help article", url("settings/articles")),
            ".",
          ],
          "Use the question as the title and paste in your answer. Once you publish it, visitors can find it right inside the chat.",
          "They can still write to you if they need a hand.",
        ],
      };
    case "ratings":
      return {
        subject: "Let people rate your chats",
        body: [
          [
            "There’s an option in ",
            link("Appearance", url("settings/appearance")),
            " called “Ask how the conversation went”.",
          ],
          "Turn it on and visitors can pick Good or Bad after you’ve replied and closed the chat. You’ll see their answer in the conversation and the totals in Analytics.",
        ],
      };
    case "support":
      return {
        subject: `Answer support emails in ${name}`,
        body: [
          `If you have a support email address, you can keep it and answer those emails alongside your chats in ${name}.`,
          [
            "Here’s ",
            link("how to set up forwarding", url("settings/workspace")),
            ". If you’d like a hand, tell me who you use for email and I’ll help.",
          ],
        ],
      };
    case "visitors":
      return {
        subject: "See who’s still on your site",
        body: [
          [
            "Open ",
            link("Visitors", url("visitors")),
            " and choose Waiting to see who’s still on your site waiting for an answer.",
          ],
          "You’ll see how long each person’s been waiting, too. Handy when you come back to a busy inbox.",
        ],
      };
    case "mobiletip":
      return {
        subject: "Dinghy on your phone",
        body: [
          [
            "In case you missed them, here are the links to Dinghy for ",
            link("iPhone", "https://apps.apple.com/app/id6836451908"),
            " and ",
            link("Android", "https://play.google.com/store/apps/details?id=chat.dinghy.operator"),
            ".",
          ],
          `Sign in with the email you use for ${name} and you can carry on a chat you started at your desk.`,
        ],
      };
    case "snooze":
      return {
        subject: "Need more time to answer a chat?",
        body: [
          [
            "If a question can wait until tomorrow, you can snooze it in ",
            link("your inbox", url("")),
            ".",
          ],
          "Before you reply, open the chat’s menu and choose Snooze, then Until tomorrow. It’ll come back to your waiting list at 9 in the morning, or sooner if they write again.",
        ],
      };
    case "updates":
      return {
        subject: "Use first names in saved replies",
        body: [
          [
            "If you’d like to greet people by name, you can paste this into a ",
            link("saved reply", url("settings/saved-replies")),
            ".",
          ],
          'Hi {{ firstName | default: "there" }},',
          `For you, that would say “Hi ${details.firstName}”. If we don’t have a first name, it’ll say “Hi there” instead.`,
          "You’ll see the greeting before you send it.",
        ],
      };
    case "quiet":
      return {
        subject: `How’s it going with ${name}?`,
        body: [
          "I wanted to check in and see how you’re getting on with Dinghy.",
          "If it’s just been a quiet couple of weeks, no need to reply. If something got in the way, or you’ve found something that works better for you, I’d love to know.",
          "A line or two is plenty.",
        ],
      };
    case "lost":
      return {
        subject: "Is the chat still showing up?",
        body: [
          "We haven’t seen the chat load on your site for two days. It might just be quiet, but I thought you’d want to know in case it’s gone missing.",
          "If you can’t see it either, send me the page address and I’ll have a look.",
          "If you took it down yourself, you can ignore this.",
        ],
      };
    case "inviteexpiry":
      return {
        subject: `${details.address}’s invite expires tomorrow`,
        body: [
          `${details.address} hasn’t joined ${name} yet. The link we sent expires tomorrow.`,
          [
            `If ${details.address} needs more time, you can `,
            link("send a fresh invite", url("settings/team")),
            ". That’ll replace the old link and give them another seven days.",
          ],
        ],
      };
    case "storage":
      return {
        subject: `${name}’s almost out of space for files`,
        body: [
          `${name} has used ${details.used} GB of its ${details.limit} GB for images and files.`,
          "Once it’s full, neither you nor your visitors can send more files. You can still chat and open the files you already have.",
          [
            "You can ",
            link("check your usage or change your plan here", url("settings/billing")),
            ". We won’t upgrade you automatically.",
          ],
        ],
      };
    case "seats":
      return {
        subject: `Room for one more person in ${name}`,
        body: [
          `You’ve used ${details.limit - 1} of the ${details.limit} spots on ${name}’s plan.`,
          [
            "If you expected more room, have a look at ",
            link("Team", url("settings/team")),
            ". We keep a spot for each person you invite so they can join when they’re ready.",
          ],
          "You can cancel an old invite to free up a spot straight away.",
        ],
      };
    case "up":
      return {
        subject: `${name}’s on ${planName(details.plan)} now`,
        body: [
          `Thanks for upgrading. ${name} now has room for ${PLANS[details.plan].operators} people and ${PLANS[details.plan].storageGB} GB of files.`,
          [
            `${planName(details.plan)} is ${details.price} a month before tax. You’ll see the charge for the rest of this billing period on `,
            link("your invoice", url("settings/billing")),
            ".",
          ],
          "If anything looks off, just reply and I’ll check it.",
        ],
      };
    case "down":
      return {
        subject: `${name} moves to ${planName(details.plan)} on ${day(details.starts)}`,
        body: [
          `You’ll keep ${planName(details.current)} until ${day(details.starts, true)}. Then ${name} switches to ${planName(details.plan)} at ${details.price} a month before tax.`,
          `${planName(details.plan)} has room for ${PLANS[details.plan].operators} people and ${PLANS[details.plan].storageGB} GB of files. If you’re over either limit, everyone stays on the team and you keep your files. You’ll just need room before you can add more.`,
          ["Here’s ", link("where to check your usage", url("settings/billing")), "."],
        ],
      };
    case "overlap":
      return {
        subject: `${name} stays on until ${day(details.end)}`,
        body: [
          `We got your cancellation for ${name}. The last payment didn’t go through, but the chat will still work until ${day(details.end, true)}.`,
          [
            "After that, you’ll have 90 days to read your conversations and ",
            link("download a copy", url("settings/workspace")),
            ` before we delete ${name}.`,
          ],
          [
            "If you’d like to keep the chat running, you can ",
            link("check the payment and renew here", url("settings/billing")),
            ". Just reply if you need a hand.",
          ],
        ],
      };
    case "gracefirst":
      return {
        subject: `${name} needs a payment by ${day(details.deadline)}`,
        body: [
          `You asked us to end ${name}’s plan on ${day(details.end, true)}. The last payment didn’t go through, so the chat could stop sooner.`,
          `If the payment goes through by ${day(details.deadline)}, you’ll keep the chat until ${day(details.end)}. You won’t have to cancel again.`,
          `Otherwise, the chat goes off on ${day(details.deadline)}. You’ll have 90 days to read and export your conversations before we delete ${name}.`,
          ["You can ", link("check the payment here", url("settings/billing")), "."],
        ],
      };
    case "undo":
      return {
        subject: `${name} will renew on ${day(details.end)}`,
        body: [
          `Thanks for sticking around. ${name} will renew as usual on ${day(details.end, true)}, and the chat will keep working.`,
          [
            "There’s nothing else you need to do. You can ",
            link("check your plan here", url("settings/billing")),
            " any time.",
          ],
        ],
      };
    case "backtip":
      return {
        subject: `Welcome back to ${name}`,
        body: [
          "Good to have you back. You can reply to your old conversations again and all your settings are as you left them.",
          [
            "If the code’s still on your site, there’s nothing to install. If you’ve changed the site since then, here’s ",
            link("the code", url("settings/install")),
            " in case you need it again.",
          ],
        ],
      };
  }
}
