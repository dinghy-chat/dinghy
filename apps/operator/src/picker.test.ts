import { expect, test } from "vitest";
import type { ListedArticle, Member, SavedReply, Visitor } from "./api.ts";
import { mentionsIn } from "./mentions.ts";
import { chosenIndex, composerPicks, matchesReply } from "./picker.tsx";

const member = (id: string, name: string): Member => ({
  id,
  name,
  email: `${id}@example.com`,
  role: "member",
  pictureUrl: null,
  twoFactor: "off",
  away: false,
  canResetTwoFactor: false,
});

const VISITOR: Visitor = {
  id: "visitor",
  email: null,
  userId: null,
  name: null,
  attributes: null,
  blocked: false,
  device: null,
  lastPage: null,
  lastSeenAt: null,
  country: null,
  timeZone: null,
  locale: null,
  pictureUrl: null,
  isTest: false,
};

const anna = member("anna", "Anna");
const annaSmith = member("anna-smith", "Anna Smith");
const jean = member("jean", "Jean");
const jeanLuc = member("jean-luc", "Jean-Luc");
const team = [anna, annaSmith, jean, jeanLuc];
const NONE_PICKED = new Map<string, string>();
const mentionsOf = (body: string, members: Member[]) => mentionsIn(body, members, NONE_PICKED);

test("a longer name never also mentions the shorter name it starts with", () => {
  expect(mentionsOf("@Anna Smith, can you look?", team)).toEqual(["anna-smith"]);
  expect(mentionsOf("@Jean-Luc knows this one", team)).toEqual(["jean-luc"]);
});

test("both names mention both people when the note holds both", () => {
  expect(mentionsOf("@Anna Smith and @Anna, see above", team).sort()).toEqual([
    "anna",
    "anna-smith",
  ]);
  expect(mentionsOf("@Jean, ask @Jean-Luc", team).sort()).toEqual(["jean", "jean-luc"]);
});

test("matching one name cannot join the text on its sides into a second name", () => {
  const members = [member("long", "Longer"), member("lee", "An Lee")];
  expect(mentionsOf("@An@Longer Lee", members)).toEqual(["long"]);
});

test("a name that goes on is not a mention", () => {
  expect(mentionsOf("@Annabel will reply", team)).toEqual([]);
});

const alex = member("alex", "Alex");
const otherAlex = member("other-alex", "Alex");
const alexes = [alex, otherAlex];

test("of two members with one name, the picked one is mentioned", () => {
  expect(mentionsIn("@Alex, can you look?", alexes, new Map([["Alex", "other-alex"]]))).toEqual([
    "other-alex",
  ]);
});

test("a name typed by hand goes to the first member with that name", () => {
  expect(mentionsOf("@Alex, can you look?", alexes)).toEqual(["alex"]);
});

test("an edited note keeps the member it mentioned, unless the edit picks another", () => {
  expect(mentionsIn("@Alex, and now?", alexes, NONE_PICKED, ["other-alex"])).toEqual([
    "other-alex",
  ]);
  expect(
    mentionsIn("@Alex, and now?", alexes, new Map([["Alex", "alex"]]), ["other-alex"]),
  ).toEqual(["alex"]);
});

const typed = { trigger: "/" as const, word: "", from: 7, to: 8 };

test("the arrows' choice holds for the same trigger and word, within the items there are", () => {
  expect(chosenIndex({ ...typed, index: 2 }, typed, 4)).toBe(2);
  expect(chosenIndex({ ...typed, index: 2 }, typed, 1)).toBe(0);
});

test("a new trigger starts at the first item, even with the same word", () => {
  expect(chosenIndex({ ...typed, trigger: "@", index: 2 }, typed, 4)).toBe(0);
  expect(chosenIndex(null, typed, 4)).toBe(0);
  expect(chosenIndex({ ...typed, from: 1, index: 2 }, typed, 4)).toBe(0);
  expect(chosenIndex({ ...typed, word: "re", index: 2 }, typed, 4)).toBe(0);
});

test("the picker builds at most 8 saved replies, those that start with the word first", () => {
  const replies: SavedReply[] = Array.from({ length: 12 }, (_, index) => ({
    id: `reply-${index}`,
    shortcut: index === 11 ? "refund" : `about-refund-${index}`,
    body: "**Hello**",
    updatedAt: "2026-11-13T10:00:00.000Z",
  }));
  const items = composerPicks(replies, [], VISITOR, [], "me", false)["/"]?.("refund") ?? [];
  expect(items).toHaveLength(8);
  expect(items[0]).toMatchObject({ label: "/refund", detail: "Hello" });
});

test("the picker shows a saved reply filled in for the visitor", () => {
  const reply: SavedReply = {
    id: "reply",
    shortcut: "hello",
    body: 'Hi {{ firstName | default: "there" }}, you are on {{ attributes.plan }}.',
    updatedAt: "2026-11-13T10:00:00.000Z",
  };
  const shown = (visitor: Visitor) =>
    composerPicks([reply], [], visitor, [], "me", false)["/"]?.("hello")[0]?.detail;
  expect(shown({ ...VISITOR, name: "Ada Lovelace", attributes: { plan: "Pro" } })).toBe(
    "Hi Ada, you are on Pro.",
  );
  expect(shown(VISITOR)).toBe("Hi there, you are on .");
});

test("search saved replies by shortcut with or without a slash, or by text", () => {
  const reply = { shortcut: "shipping", body: "Allow **five** business days." };
  expect(matchesReply(reply, " /SHIPP ")).toBe(true);
  expect(matchesReply(reply, "ipp")).toBe(true);
  expect(matchesReply(reply, "BUSINESS DAYS")).toBe(true);
  expect(matchesReply(reply, "refund")).toBe(false);
});

test("the button's search finds public articles, and a typed slash does not", () => {
  const article = (id: string, locale: string, url: string | null): ListedArticle => ({
    id,
    locale,
    groupId: id,
    categoryId: null,
    title: "Get a refund",
    description: "",
    url,
    helped: 0,
    notHelped: 0,
    publishedAt: null,
    updatedAt: "2026-12-29T10:00:00.000Z",
  });
  const articles = [
    article("en", "en", "https://help.acme.com/en/article/get-a-refund-1fkjw73/"),
    article("fr", "fr", "https://help.acme.com/fr/article/get-a-refund-1fkjw74/"),
    article("draft", "en", null),
  ];
  const find = composerPicks([], articles, { ...VISITOR, locale: "fr" }, [], "me", false)["/"];
  expect(find?.("refund", true).map((one) => one.id)).toEqual(["fr", "en"]);
  expect(find?.("refund")).toEqual([]);
});
