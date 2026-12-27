import { describe, expect, test } from "vitest";
import { CampaignConditionSchema } from "../../server/src/conditions.ts";
import type { Condition } from "./api.ts";
import {
  addValues,
  conditionOf,
  FIELD_CHOICES,
  groupOf,
  isGroup,
  kindOf,
  namesRead,
  newGroup,
  newRule,
  opsFor,
  type RuleDraft,
  withOperator,
} from "./campaign-conditions.ts";
import { newDefinition } from "./campaign-draft.ts";

const roundTrip = (condition: Condition) => conditionOf(groupOf(condition));

describe("the condition builder's model", () => {
  test.each(FIELD_CHOICES)("every comparison for %s produces a valid campaign rule", (field) => {
    const rule = newRule(field);
    const examples = {
      text: "example",
      number: "2",
      boolean: "true",
      time: "2028-04-04T12:15",
      attribute: "pro",
    };
    for (const op of opsFor(rule)) {
      const text = op === "older_than" ? "7d" : examples[kindOf(field)];
      const condition = conditionOf(newGroup([{ ...rule, key: "signup", op, text }]));
      expect(CampaignConditionSchema.parse(condition), op).toEqual(condition);
    }
  });

  test("a condition from code comes back the same", () => {
    const conditions: Condition[] = [
      { field: "attributes.plan", op: "in", value: ["trial", "pro"] },
      {
        all: [
          { field: "signedIn", op: "eq", value: true },
          { field: "events.export.finished.count", op: "gte", value: 3 },
          {
            any: [
              { field: "country", op: "eq", value: "FR" },
              { field: "email", op: "exists" },
            ],
          },
        ],
      },
      { not: { field: "hasChatted", op: "eq", value: true } },
      {
        not: {
          any: [
            { field: "language", op: "eq", value: "fr" },
            { field: "name", op: "missing" },
          ],
        },
      },
      { field: "events.signed.up.lastAt", op: "older_than", value: "7d" },
    ];
    for (const condition of conditions) expect(roundTrip(condition)).toEqual(condition);
  });

  test("no rule is no condition, and an empty group counts for nothing", () => {
    expect(conditionOf(groupOf(undefined))).toBeUndefined();
    const rule: RuleDraft = { ...newRule("attribute"), key: "plan", text: "pro" };
    expect(conditionOf(newGroup([rule, newGroup()]))).toEqual({
      field: "attributes.plan",
      op: "eq",
      value: "pro",
    });
  });

  test("typed text becomes the value its field takes", () => {
    const value = (rule: Partial<RuleDraft>) => {
      const made = conditionOf(newGroup([{ ...newRule(), ...rule }]));
      return made !== undefined && "value" in made ? made.value : undefined;
    };
    expect(value({ key: "code", op: "contains", text: "123" })).toBe("123");
    expect(value({ field: "attribute", key: "seats", op: "eq", text: "12" })).toBe(12);
    expect(value({ field: "attribute", key: "paid", op: "eq", text: "true" })).toBe(true);
    expect(value({ field: "attribute", key: "plan", op: "in", text: "pro, trial," })).toEqual([
      "pro",
      "trial",
    ]);
    expect(value({ field: "conversationCount", op: "gt", text: "2" })).toBe(2);
    // A half-typed number stays as typed, and the server says what is wrong.
    expect(value({ field: "conversationCount", op: "gt", text: "" })).toBe("");
    expect(value({ field: "signedIn", op: "eq", text: "false" })).toBe(false);
  });

  test("a time shows on this browser's clock and goes back as the same moment", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const condition = {
        field: "lastSeenAt",
        op: "gt",
        value: "2026-12-01T09:30:45.123Z",
      } as const;
      const group = groupOf(condition);
      const [rule] = group.items;
      expect(rule !== undefined && !isGroup(rule) && rule.text).toBe("2026-12-01T04:30");
      expect(conditionOf(group)).toEqual(condition);
      expect(
        conditionOf(newGroup([{ ...newRule("lastSeenAt"), op: "gt", text: "2026-12-01T04:30" }])),
      ).toEqual({ ...condition, value: "2026-12-01T09:30:00.000Z" });
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  test("editing a group preserves typed attributes and names with commas", () => {
    const rules: Condition[] = [
      { field: "attributes.code", op: "eq", value: "001" },
      { field: "attributes.paid", op: "eq", value: "true" },
      { field: "attributes.seats", op: "in", value: ["001", 1, "true", true] },
      { field: "name", op: "in", value: ["Doe, Jane"] },
    ];
    const group = groupOf({ all: rules });
    expect(conditionOf({ ...group, match: "any" })).toEqual({ any: rules });
    const name = group.items.at(-1);
    if (!name || isGroup(name)) throw new Error("Missing name rule");
    const values = addValues(name, "Pat, Pat");
    expect(addValues({ ...name, value: values }, "Pat,Sam")).toEqual(["Doe, Jane", "Pat", "Sam"]);
    expect(conditionOf(newGroup([withOperator(name, "eq")]))).toEqual({
      field: "name",
      op: "eq",
      value: "Doe, Jane",
    });
  });

  test("switching a boolean existence check to equality saves the displayed Yes", () => {
    const [rule] = groupOf({ field: "signedIn", op: "exists" }).items;
    if (!rule || isGroup(rule)) throw new Error("Missing boolean rule");
    const next = withOperator(rule, "eq");
    expect(next.text).toBe("true");
    expect(conditionOf(newGroup([next]))).toEqual({ field: "signedIn", op: "eq", value: true });
  });
});

test("a campaign reads the names in its audience, exit, goal and event trigger", () => {
  const read = namesRead({
    ...newDefinition(),
    audience: {
      all: [
        { field: "attributes.plan", op: "eq", value: "pro" },
        { not: { field: "events.export.finished.count", op: "gte", value: 1 } },
      ],
    },
    trigger: { type: "event", name: "signed.up" },
    rules: {
      ...newDefinition().rules,
      exitWhen: { field: "attributes.setupDone", op: "eq", value: true },
      goal: { field: "events.upgraded.lastAt", op: "exists", within: "7d" },
    },
  });
  expect([...read.attributes].sort()).toEqual(["plan", "setupDone"]);
  expect([...read.events].sort()).toEqual(["export.finished", "signed.up", "upgraded"]);
});
