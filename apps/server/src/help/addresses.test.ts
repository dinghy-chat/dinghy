import { expect, test } from "vitest";
import { Hostname, normalPath, pageNamedBy, pagePath, slugOf } from "./addresses.ts";

test("a title becomes the words of an address", () => {
  expect(slugOf("How to get a refund?")).toBe("how-to-get-a-refund");
  expect(slugOf("Où trouver l'été — Ça marche")).toBe("ou-trouver-lete-ca-marche");
  expect(slugOf("返金 について")).toBe("返金-について");
  expect(slugOf(`${"long ".repeat(40)}`).length).toBeLessThanOrEqual(80);
  expect(pagePath("article", "en", "Get a refund", "1fkjw73")).toBe(
    "/en/article/get-a-refund-1fkjw73/",
  );
  expect(pagePath("article", "en", "???", "1fkjw73")).toBe("/en/article/1fkjw73/");
});

test("an address has one spelling", () => {
  expect(normalPath("/fr/article/été-1a/")).toBe("/fr/article/%C3%A9t%C3%A9-1a/");
  expect(normalPath("/fr/article/%C3%A9t%C3%A9-1a/")).toBe("/fr/article/%C3%A9t%C3%A9-1a/");
  expect(normalPath("/a%2Fb")).toBe("/a%2Fb");
  expect(normalPath("/%")).toBeNull();
  expect(normalPath("/%C3")).toBeNull();
});

test("an address of each tool names its page by the ID", () => {
  const article = (locale: string | null, code: string) => ({ kind: "article", locale, code });
  expect(pageNamedBy("/en/article/any-words-1fkjw73")).toEqual(article("en", "1fkjw73"));
  expect(pageNamedBy("/en/article/1fkjw73/")).toEqual(article("en", "1fkjw73"));
  expect(pageNamedBy("/pt-br/category/orders-9ab/")).toEqual({
    kind: "category",
    locale: "pt-br",
    code: "9ab",
  });
  expect(pageNamedBy("/hc/en-us/articles/360012345-Refunds")).toEqual(
    article("en-us", "360012345"),
  );
  expect(pageNamedBy("/hc/articles/360012345")).toEqual(article(null, "360012345"));
  expect(pageNamedBy("/en/articles/123456-refunds")).toEqual(article("en", "123456"));
  expect(pageNamedBy("/help/en/articles/123456-refunds")).toEqual(article("en", "123456"));
  expect(pageNamedBy("/articles/123456")).toEqual(article(null, "123456"));
  expect(pageNamedBy("/en/search/")).toBeNull();
});

test("a domain comes in as people paste it", () => {
  expect(Hostname.parse("https://Help.Acme.com/en/")).toBe("help.acme.com");
  for (const bad of ["acme", "10.0.0.1", "help_acme.com", "-a.com", "a..com"]) {
    expect(Hostname.safeParse(bad).success, bad).toBe(false);
  }
});
