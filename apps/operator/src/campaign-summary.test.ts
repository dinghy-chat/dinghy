import { expect, test } from "vitest";
import { CampaignDefinitionSchema } from "../../server/src/campaign-schemas.ts";
import type { CampaignDefinition } from "./api.ts";
import { newDefinition } from "./campaign-draft.ts";
import {
  campaignSentence,
  changedParts,
  conditionWords,
  deliveryWords,
  durationWords,
  goalWords,
  previewAddress,
  qualification,
  rulesWords,
  scheduleWords,
  whoLines,
} from "./campaign-summary.ts";
import { freeKey, TEMPLATES } from "./campaign-templates.ts";
import { countryName } from "./place.ts";

test("a duration reads in words, one or many", () => {
  expect(durationWords("1h")).toBe("1 hour");
  expect(durationWords("30m")).toBe("30 minutes");
  expect(durationWords("7d")).toBe("7 days");
});

test("a condition reads as one line: a list, a yes, a count and a group", () => {
  expect(conditionWords({ field: "attributes.plan", op: "in", value: ["trial", "pro"] })).toBe(
    "plan is trial or pro",
  );
  expect(conditionWords({ field: "signedIn", op: "exists" })).toBe("Signed in is set");
  expect(conditionWords({ field: "hasChatted", op: "missing" })).toBe("Has chatted is not set");
  expect(conditionWords({ field: "name", op: "in", value: ["Doe, Jane", "Sam"] })).toBe(
    "name is Doe, Jane or Sam",
  );
  expect(conditionWords({ field: "signedIn", op: "eq", value: true })).toBe("they signed in");
  expect(conditionWords({ field: "hasChatted", op: "eq", value: false })).toBe(
    "they have never chatted",
  );
  expect(conditionWords({ field: "events.export.finished.count", op: "gte", value: 1 })).toBe(
    "they did export.finished at least 1 time",
  );
  expect(
    conditionWords({
      all: [
        { field: "attributes.plan", op: "eq", value: "pro" },
        {
          any: [
            { field: "country", op: "eq", value: "FR" },
            { field: "country", op: "eq", value: "BE" },
          ],
        },
      ],
    }),
  ).toBe(`plan is pro and (country is ${countryName("FR")} or country is ${countryName("BE")})`);
});

test("the go live dialog gets each rule of an audience as a line of its own", () => {
  expect(
    whoLines({
      all: [
        { field: "firstSeenAt", op: "older_than", value: "2d" },
        { not: { field: "firstSeenAt", op: "older_than", value: "7d" } },
        { field: "attributes.hasChats", op: "eq", value: true },
      ],
    }),
  ).toEqual({
    who: "People who match 3 rules",
    rules: [
      "First visit was more than 2 days ago",
      "First visit was not more than 7 days ago",
      "hasChats is true",
    ],
  });
  expect(whoLines({ field: "attributes.plan", op: "eq", value: "pro" })).toEqual({
    who: "People whose plan is pro",
    rules: [],
  });
  expect(whoLines(undefined)).toEqual({ who: "Everyone", rules: [] });
});

test("the list's sentence says who, when and how it shows, in plain words", () => {
  const sentence = (parts: Partial<CampaignDefinition>) =>
    campaignSentence({ ...newDefinition(), ...parts });
  expect(
    sentence({
      audience: { field: "attributes.plan", op: "in", value: ["trial", "pro"] },
      trigger: { type: "match", delay: "1h" },
    }),
  ).toBe("People whose plan is trial or pro, 1 hour after they qualify · as a card");
  expect(
    sentence({
      audience: { field: "events.export.finished.count", op: "gte", value: 3 },
      trigger: { type: "event", name: "export.finished" },
    }),
  ).toBe("After export.finished, once they have done it 3 times · as a card");
  for (const op of ["gt", "gte"] as const) {
    expect(
      sentence({
        audience: { field: "events.export.finished.count", op, value: 2.5 },
        trigger: { type: "event", name: "export.finished" },
      }),
    ).toBe("After export.finished, once they have done it 3 times · as a card");
  }
  expect(
    sentence({
      audience: { field: "events.export.finished.count", op: "gte", value: 3 },
      trigger: { type: "event", name: "export.finished", delay: "1h" },
    }),
  ).toBe(
    "People who did export.finished at least 3 times, 1 hour after export.finished · as a card",
  );
  // Another event, or a delay, keeps who and when apart.
  expect(
    sentence({
      audience: { field: "events.export.finished.count", op: "gt", value: 2 },
      trigger: { type: "event", name: "import.finished" },
    }),
  ).toBe("People who did export.finished more than 2 times, after import.finished · as a card");
  expect(
    sentence({
      audience: {
        all: [
          { field: "signedIn", op: "eq", value: true },
          { field: "attributes.plan", op: "eq", value: "pro" },
        ],
      },
      trigger: { type: "api" },
    }),
  ).toBe("Recipients your code selects, when your code sends it · as a card");
  expect(
    sentence({
      trigger: { type: "page", url: "/pricing", seconds: 20 },
      presentation: { ...newDefinition().presentation, show: "badge" },
    }),
  ).toBe("Everyone, on /pricing for 20 seconds · as a dot on the chat button");
});

test("the folded parts read as one line each", () => {
  const { rules } = newDefinition();
  expect(rulesWords(rules)).toBe("Once per person · any time");
  expect(
    rulesWords({
      ...rules,
      frequency: { every: "7d" },
      businessHours: true,
      exitWhen: { field: "repliedToCampaign", op: "eq", value: true },
    }),
  ).toBe("At most every 7 days · stops when they replied to it · business hours only");
  expect(goalWords(undefined)).toBe("No goal.");
  expect(
    goalWords({ field: "attributes.domainVerified", op: "eq", value: true, within: "7d" }),
  ).toBe("domainVerified is true within 7 days");
  expect(deliveryWords(newDefinition())).toBe(
    "Conversation starts on reply · skips people in a conversation · no email",
  );
  expect(
    deliveryWords({
      ...newDefinition(),
      delivery: { sendEmail: false, emailIfUnread: "1h", expiresIn: "7d", assignOnReply: false },
    }),
  ).toBe(
    "Conversation starts on reply · skips people in a conversation · by email if unread after 1 hour · expires after 7 days · answers stay unassigned",
  );
  const schedule: Extract<CampaignDefinition["trigger"], { type: "schedule" }> = {
    type: "schedule",
    repeat: "weekly",
    time: "09:00",
    days: ["mon"],
    startDate: "2026-12-01",
    endDate: "2027-01-31",
    timeZone: "Europe/Paris",
  };
  expect(scheduleWords(schedule)).toBe("Starts 2026-12-01 · until 2027-01-31 · Europe/Paris time");
  expect(scheduleWords({ ...schedule, repeat: "once" })).toBe("Europe/Paris time");
});

test("each template is a definition the server takes", () => {
  for (const template of TEMPLATES) {
    const parsed = CampaignDefinitionSchema.safeParse(template.definition());
    expect(parsed.error?.issues ?? [], template.title).toEqual([]);
  }
});

test("a template's key moves aside for a campaign that has it", () => {
  expect(freeKey("welcome", new Set())).toBe("welcome");
  expect(freeKey("welcome", new Set(["welcome", "welcome-2"]))).toBe("welcome-3");
  // A long key gives way to its number, so it stays within 64 characters.
  const long = "a".repeat(64);
  expect(freeKey(long, new Set([long]))).toBe(`${"a".repeat(62)}-2`);
});

test("the pricing preview and launch rule reflect the page trigger", () => {
  const trigger = { type: "page", url: "/pricing*", seconds: 20 } as const;
  expect(previewAddress(trigger)).toBe("yoursite.com/pricing");
  expect(previewAddress({ ...trigger, url: "https://*.example.com/plans*" })).toBe(
    "https://example.example.com/plans",
  );
  expect(qualification(trigger)).toContain("20 seconds on /pricing*");
  const draft = newDefinition();
  expect(changedParts(draft, { ...draft, trigger, message: { body: "New message" } })).toBe(
    "When it sends, The message",
  );
  expect(qualification({ type: "match" })).toContain("next relevant change");
});
