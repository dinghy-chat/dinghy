import { expect, test } from "vitest";
import { conversationPreview } from "./contact-logic";
import { editBody } from "./message-state";
import { editableHtml } from "./rich-draft";
import { visitorAttributes, visitorText } from "./visitor-details";

test("saving requires changed text and the same original message", () => {
  expect(editBody("Hi", "Hi", "  ")).toBeNull();
  expect(editBody("Hi", "Hi", " Hi ")).toBeNull();
  expect(editBody("Hi", "Changed elsewhere", "Hello")).toBeNull();
  expect(editBody("Hi", null, "Hello")).toBeNull();
  expect(editBody("Hi", "Hi", " **Hello**\nthere ")).toBe("**Hello**\nthere");
});

test("visitor attributes keep false, zero, nested data and full links for copying", () => {
  const pairs = (attributes: Record<string, unknown> | null, pins: string[]) =>
    visitorAttributes(attributes, pins).map(({ key, value }) => [key, value]);
  expect(
    pairs(
      {
        company: "Dinghy",
        avatarPath: "/private",
        plan: "solo",
        count: 0,
        active: false,
        site: "https://example.org/account?view=full",
        limits: { days: 7 },
        tags: ["one", "two"],
      },
      ["plan"],
    ),
  ).toEqual([
    ["plan", "solo"],
    ["active", "false"],
    ["count", "0"],
    ["limits", '{"days":7}'],
    ["site", "https://example.org/account?view=full"],
    ["tags", '["one","two"]'],
  ]);
  expect(pairs(null, [])).toEqual([]);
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

test("rich editing keeps formatting and falls back to source for a custom list start", () => {
  expect(editableHtml("Hello **there**")).toContain("<b>there</b>");
  expect(editableHtml("5. five\n6. six")).toBeNull();
});

test("an edit preserves code indentation and deliberate spaces on native keyboards", () => {
  expect(editableHtml("Before\n```\nif ready:\n    run()\n```")).toBeNull();
  expect(editableHtml("one  two")).toBeNull();
});

test("sharing a chat preview never appends the rest of the last message", () => {
  const preview = conversationPreview({
    lastKind: "text",
    lastBody: `A\nmessage ${"x".repeat(90)}hidden text`,
  });
  expect(preview).toMatch(/^A message x+…$/);
});

test("the chat preview keeps a flag together at the cutoff", () => {
  const prefix = "a".repeat(79);
  expect(conversationPreview({ lastKind: "text", lastBody: `${prefix}🇵🇹more` })).toBe(`${prefix}…`);
});
