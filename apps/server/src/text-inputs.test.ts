import { expect, test } from "vitest";
import { Attributes, UserId } from "./inputs.ts";
import { PageContextSchema, pageTitle } from "./journey.ts";
import { inviteMail, joinMail } from "./letter.ts";

test("contact and page data refuse NUL in keys and values but allow literal escape text", () => {
  const nul = "a\0b";
  const literal = "a\\u0000b";
  expect(UserId.safeParse(nul).success).toBe(false);
  expect(UserId.parse(literal)).toBe(literal);
  for (const schema of [Attributes, PageContextSchema]) {
    expect(schema.safeParse({ [nul]: true }).success).toBe(false);
    expect(schema.safeParse({ plan: nul }).success).toBe(false);
    const valid = { [literal]: literal };
    expect(schema.parse(valid)).toEqual(valid);
  }
  expect(Attributes.safeParse({ tags: [{ [nul]: true }] }).success).toBe(false);
  expect(Attributes.safeParse({ tags: [{ name: nul }] }).success).toBe(false);
});

test("page titles keep a whole emoji only when it fits", () => {
  const prefix = "a".repeat(199);
  expect(pageTitle(`${prefix}👋`)).toBe(prefix);
  const fits = `${prefix.slice(1)}👋`;
  expect(pageTitle(fits)).toBe(fits);
});

test("invitation subjects and bodies cut names between characters", () => {
  const prefix = "a".repeat(79);
  const long = `${prefix}👋`;
  const join = joinMail("https://example.com", long, long);
  expect(join.subject).toBe(`Join ${prefix} on Dinghy`);
  expect(join.body).toContain(`${prefix} invited you to ${prefix}.`);
  expect(inviteMail("https://example.com", long, "member").subject).toBe(join.subject);
});
