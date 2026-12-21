import { expect, test } from "vitest";
import { matchesPattern } from "./page-pattern.ts";

const at = (address: string) => new URL(address);
const page = at("https://shop.example/pricing/teams?plan=pro");

test.each([
  ["/pricing/teams?plan=pro", true],
  ["/pricing", false],
  ["/pricing*", true],
  ["*", true],
  ["/*teams*", true],
  ["/*plan=pro", true],
  ["/pricing/*/teams*", false],
  ["/pricing/teams?plan=pro*", true],
  // One letter cannot be both the start and the end.
  ["/pricing/teams?plan=pro*pro", false],
  ["/*p*p*p*", true],
  ["/*p*p*p*p*", false],
  // The dot and the question mark are plain text.
  ["/pricing/teams.plan=pro", false],
  ["https://shop.example/*", true],
  ["https://*/pricing/*", true],
  ["https://shop.example/pricing", false],
])("%s", (pattern, matches) => {
  expect(matchesPattern(pattern, page)).toBe(matches);
});

test("many stars take no longer than a few", () => {
  const long = at(`https://shop.example/${"a".repeat(5000)}`);
  const started = performance.now();
  expect(matchesPattern(`/${"*a".repeat(100)}*b`, long)).toBe(false);
  expect(performance.now() - started).toBeLessThan(200);
});
