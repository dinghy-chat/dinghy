import { expect, test } from "vitest";
import { editBody } from "./message-state";
import { visitorAttributes, visitorText } from "./visitor-details";

test("saving requires changed text and the same original message", () => {
  expect(editBody("Hi", "Hi", "  ")).toBeNull();
  expect(editBody("Hi", "Hi", " Hi ")).toBeNull();
  expect(editBody("Hi", "Changed elsewhere", "Hello")).toBeNull();
  expect(editBody("Hi", null, "Hello")).toBeNull();
  expect(editBody("Hi", "Hi", " **Hello**\nthere ")).toBe("**Hello**\nthere");
});

test("visitor attributes keep false, zero, nested data and full links for copying", () => {
  expect(
    visitorAttributes({
      company: "Dinghy",
      avatarPath: "/private",
      plan: "solo",
      count: 0,
      active: false,
      site: "https://example.org/account?view=full",
      limits: { days: 7 },
      tags: ["one", "two"],
    }),
  ).toEqual([
    ["plan", "solo"],
    ["count", "0"],
    ["active", "false"],
    ["site", "https://example.org/account?view=full"],
    ["limits", '{"days":7}'],
    ["tags", '["one","two"]'],
  ]);
  expect(visitorAttributes(null)).toEqual([]);
});

test("the share text includes each visible section, note and other chat summary", () => {
  const text = visitorText(
    "Ana",
    "ana@example.org",
    [
      { title: "Conversation", rows: [["Assigned to", "Jo"]] },
      { title: "Attributes", rows: [["plan", "solo"]] },
    ],
    "Team only",
    ["Closed · 2 messages · Help with a return"],
  );
  expect(text).toContain("Ana\nana@example.org");
  expect(text).toContain("Conversation\nAssigned to: Jo");
  expect(text).toContain("Attributes\nplan: solo");
  expect(text).toContain("Private note\nTeam only");
  expect(text).toContain("Closed · 2 messages · Help with a return");
  expect(visitorText("Ana", null, [], null, [])).toBe("Ana");
});
