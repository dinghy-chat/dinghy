import { describe, expect, test } from "vitest";
import type { AlertDetails, AlertSaid, AlertVisitor } from "./push.ts";
import {
  ALERT_TEXT_CHARACTERS,
  PAGE_PATH_CHARACTERS,
  telegramAlertHtml,
} from "./telegram-message.ts";

const anna: AlertVisitor = {
  name: "Anna Lee",
  email: "anna@acme.com",
  country: "FR",
  page: "https://acme.com/pricing",
  isTest: false,
};
const nobody: AlertVisitor = { name: null, email: null, country: null, page: null, isTest: false };
const hello: AlertSaid = {
  kind: "message",
  text: "Hi, is the yearly plan cheaper?",
  isAttachment: false,
};

const html = (visitor: AlertVisitor, said: AlertSaid = hello, title = "Shipmail") => {
  const details: AlertDetails = { ...said, visitor };
  return telegramAlertHtml({ title, body: "unused", tag: "t", url: "/", details });
};

describe("a visitor message", () => {
  test("names the visitor, then quotes the words, then who and where in italics", () => {
    expect(html(anna)).toBe(
      "<b>Anna Lee</b> · Shipmail\n<blockquote>Hi, is the yearly plan cheaper?</blockquote>\n<i>anna@acme.com · France · /pricing</i>",
    );
  });

  test("an anonymous visitor with only a country", () => {
    expect(html({ ...nobody, country: "DE" })).toBe(
      "<b>A visitor</b> · Shipmail\n<blockquote>Hi, is the yearly plan cheaper?</blockquote>\n<i>Germany</i>",
    );
  });

  test("a visitor known by email shows it once, and nothing known leaves out the last line", () => {
    expect(html({ ...nobody, email: "anna@acme.com" })).toBe(
      "<b>anna@acme.com</b> · Shipmail\n<blockquote>Hi, is the yearly plan cheaper?</blockquote>",
    );
    expect(html(nobody)).toBe(
      "<b>A visitor</b> · Shipmail\n<blockquote>Hi, is the yearly plan cheaper?</blockquote>",
    );
  });

  test("a test visitor is marked inside the bold", () => {
    expect(html({ ...anna, isTest: true }).split("\n")[0]).toBe(
      "<b>Anna Lee (test)</b> · Shipmail",
    );
  });

  test("an image and a file are in italics", () => {
    const image: AlertSaid = { kind: "message", text: "Sent an image.", isAttachment: true };
    const file: AlertSaid = { kind: "message", text: "Sent the file a.pdf.", isAttachment: true };
    expect(html(nobody, image).split("\n").at(-1)).toBe(
      "<blockquote><i>Sent an image.</i></blockquote>",
    );
    expect(html(nobody, file).split("\n").at(-1)).toBe(
      "<blockquote><i>Sent the file a.pdf.</i></blockquote>",
    );
  });

  test("the words are cut at the limit, by code points", () => {
    const long = "🙂".repeat(ALERT_TEXT_CHARACTERS + 5);
    const said: AlertSaid = { kind: "message", text: long, isAttachment: false };
    const words = html(nobody, said).split("\n").at(-1) ?? "";
    expect(words).toBe(`<blockquote>${"🙂".repeat(ALERT_TEXT_CHARACTERS)}…</blockquote>`);
    const exact: AlertSaid = { ...said, text: "a".repeat(ALERT_TEXT_CHARACTERS) };
    expect(html(nobody, exact).split("\n").at(-1)).toBe(
      `<blockquote>${"a".repeat(ALERT_TEXT_CHARACTERS)}</blockquote>`,
    );
  });

  test("the page is a path, without its query or hash, and cut at its limit", () => {
    const page = "https://acme.com/docs/setup?ref=ad&utm=x#install";
    expect(
      html({ ...nobody, page })
        .split("\n")
        .at(-1),
    ).toBe("<i>/docs/setup</i>");
    expect(
      html({ ...nobody, page: "/pricing?plan=year" })
        .split("\n")
        .at(-1),
    ).toBe("<i>/pricing</i>");
    const deep = `https://acme.com/${"a".repeat(PAGE_PATH_CHARACTERS)}`;
    expect(
      html({ ...nobody, page: deep })
        .split("\n")
        .at(-1),
    ).toBe(`<i>/${"a".repeat(PAGE_PATH_CHARACTERS - 1)}…</i>`);
  });
});

test("a handoff names the bot, then its note, then the visitor", () => {
  expect(html(anna, { kind: "handoff", note: "Wants a refund." })).toBe(
    "<b>Bot handoff</b> · Shipmail\n<blockquote>Wants a refund.</blockquote>\n<i>Anna Lee · anna@acme.com · France · /pricing</i>",
  );
  expect(html(nobody, { kind: "handoff", note: "Wants a refund." })).toBe(
    "<b>Bot handoff</b> · Shipmail\n<blockquote>Wants a refund.</blockquote>\n<i>A visitor</i>",
  );
});

test("a mention names its author, then the note, then the visitor", () => {
  const said: AlertSaid = { kind: "mention", note: "@Anna can you refund it?", by: "Ben" };
  expect(html({ ...nobody, email: "anna@acme.com" }, said)).toBe(
    "<b>Ben mentioned you</b> · Shipmail\n<blockquote>@Anna can you refund it?</blockquote>\n<i>anna@acme.com</i>",
  );
});

test("the test alert has no conversation", () => {
  expect(
    telegramAlertHtml({ title: "Dinghy", body: "Alerts work on this device.", tag: "t", url: "/" }),
  ).toBe("<b>Dinghy</b>\nAlerts work in this chat.");
});

test("no value becomes a tag or a link", () => {
  const visitor: AlertVisitor = {
    name: '<b>Eve</b> & <a href="https://evil.example">co</a>',
    email: "<a href='x'>e@x.com</a>",
    country: "FR",
    page: "/<b>p</b>&x",
    isTest: false,
  };
  const said: AlertSaid = {
    kind: "message",
    text: '<a href="https://evil.example">click</a> & <b>',
    isAttachment: false,
  };
  const by: AlertSaid = { kind: "mention", note: "<i>n</i>", by: "<b>Mallory</b>" };
  const shown = html(visitor, said, "Acme <Co> & Sons") + html(visitor, by);
  const tags = shown.match(/<\/?[a-z]+[^>]*>/g) ?? [];
  expect(new Set(tags)).toEqual(
    new Set(["<b>", "</b>", "<blockquote>", "</blockquote>", "<i>", "</i>"]),
  );
  expect(shown).toContain(
    "&lt;b&gt;Eve&lt;/b&gt; &amp; &lt;a href=&quot;https://evil.example&quot;&gt;co&lt;/a&gt;",
  );
  expect(shown).toContain("Acme &lt;Co&gt; &amp; Sons");
  expect(shown).toContain(
    "&lt;a href=&quot;https://evil.example&quot;&gt;click&lt;/a&gt; &amp; &lt;b&gt;",
  );
  expect(shown).toContain("&lt;b&gt;Mallory&lt;/b&gt; mentioned you");
  expect(shown).toContain("&lt;a href=&#39;x&#39;&gt;e@x.com&lt;/a&gt;");
  expect(shown).toContain("/%3Cb%3Ep%3C/b%3E&amp;x");
});
