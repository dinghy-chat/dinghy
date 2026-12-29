// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { describe, expect, test } from "vitest";
import { type Signals, tipFor } from "./email-tips.ts";
import { followUp } from "./follow-up.ts";

const unused: Signals = {
  chats: 0,
  answered: 0,
  closed: 0,
  responders: 0,
  pages: 0,
  waited: false,
  overnight: false,
  notes: false,
  snoozed: false,
  tested: false,
  team: false,
  campaign: false,
  results: false,
  visits: 0,
  recent: false,
  saved: false,
  articles: false,
  ratings: false,
  hours: false,
  assign: false,
  labels: false,
  wait: false,
  forwarding: false,
};
const owner = {
  email: "owner@example.com",
  alerts: true,
  mobile: false,
  answered: false,
  productUpdates: false,
  tipTopics: [],
};

describe("choosing one relevant email", () => {
  test("a test conversation doesn't count as a real reply or prompt another test", () => {
    const team = { ...unused, team: true, tested: true };
    expect(tipFor("team", true, unused, owner, false)).toBe("testchat");
    expect(tipFor("team", true, team, owner, false)).toBeUndefined();
    expect(tipFor("team", true, { ...team, answered: 1 }, owner, false)).toBe("saved");
    expect(
      tipFor("team", true, { ...team, answered: 1, saved: true }, owner, false),
    ).toBeUndefined();
  });

  test("campaign drafts block the introduction, and results take the analytics slot", () => {
    const signals = { ...unused, visits: 25, campaign: true, chats: 7 };
    expect(tipFor("campaigns", true, signals, owner, false)).toBeUndefined();
    expect(tipFor("analytics", true, signals, owner, false)).toBe("analytics");
    expect(tipFor("analytics", true, { ...signals, results: true }, owner, false)).toBe("results");
    expect(tipFor("analytics", true, unused, owner, false)).toBeUndefined();
  });

  test("the second feature tip skips earlier topics and features already in use", () => {
    const team = {
      ...unused,
      responders: 2,
      waited: true,
      pages: 4,
      saved: true,
      closed: 5,
      chats: 21,
      recent: true,
      overnight: true,
    };
    const active = {
      ...owner,
      email: "help@example.com",
      answered: true,
      tipTopics: [] as string[],
    };
    for (const topic of [
      "hours",
      "notes",
      "assign",
      "wait",
      "labels",
      "articles",
      "ratings",
      "support",
      "visitors",
      "mobiletip",
      "snooze",
    ] as const) {
      const choice = tipFor("week_eight", true, team, active, true);
      expect(choice).toBe(topic);
      const mail = followUp({ topic }, "Acme", (page) => `https://app.example.com/${page}`);
      expect(mail.body.length).toBeGreaterThan(1);
      expect(JSON.stringify(mail)).not.toMatch(/Harbor|undefined/);
      active.tipTopics.push(topic);
    }
    expect(tipFor("week_eight", true, team, active, true)).toBeUndefined();
    expect(
      tipFor(
        "week_six",
        true,
        {
          ...team,
          hours: true,
          notes: true,
          assign: true,
          wait: true,
          labels: true,
          articles: true,
          ratings: true,
          forwarding: true,
          snoozed: true,
          recent: false,
        },
        owner,
        true,
      ),
    ).toBeUndefined();
  });
});
