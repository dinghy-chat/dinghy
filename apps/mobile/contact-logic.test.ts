import { describe, expect, test, vi } from "vitest";
import {
  bare,
  detailRows,
  firstRows,
  isIdName,
  pageName,
  pagePath,
  pageRuns,
  shownVisitors,
  webLink,
} from "./src/contact-logic.ts";

test("the app starts and names a country when the phone has no Intl.DisplayNames", async () => {
  vi.stubGlobal("Intl", { ...Intl, DateTimeFormat: Intl.DateTimeFormat, DisplayNames: undefined });
  vi.resetModules();
  try {
    // The whole app fails to start when a file it loads throws.
    const { countryName } = await import("./src/contact-logic.ts");
    expect(countryName("PT")).toBe("Portugal");
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("page names and paths", () => {
  test("drops the site's name from the end of a title", () => {
    expect(pageName("Profile - Settings - Shipmail", "https://shipmail.to/settings")).toBe(
      "Profile - Settings",
    );
    expect(pageName("Pricing | Acme", "https://www.acme.co.uk/pricing")).toBe("Pricing");
  });

  test("keeps a title that does not end with the site's name", () => {
    expect(pageName("Mailboxes - Settings", "https://shipmail.to/settings")).toBe(
      "Mailboxes - Settings",
    );
    expect(pageName("Shipmail", "https://shipmail.to/")).toBe("Shipmail");
  });

  test("shows the path when the page has no title", () => {
    expect(pageName(null, "https://shipmail.to/settings/mailboxes?tab=2#dns")).toBe(
      "/settings/mailboxes?tab=2#dns",
    );
    expect(pageName("  ", "https://shipmail.to")).toBe("/");
  });

  test("a path never carries the origin", () => {
    expect(pagePath("https://app.shipmail.to:8443/inbox")).toBe("/inbox");
    expect(pagePath("app.shipmail.to/inbox")).toBe("app.shipmail.to/inbox");
    expect(bare("http://acme.example/pricing")).toBe("acme.example/pricing");
  });

  test("opens only web addresses", () => {
    expect(webLink("https://acme.example/a b")).toBeNull();
    expect(webLink("javascript:alert(1)")).toBeNull();
    expect(webLink(42)).toBeNull();
    expect(webLink(" https://acme.example/x ")).toBe("https://acme.example/x");
  });
});

describe("page runs", () => {
  test("keeps pages on different sites separate", () => {
    const views = ["https://store.example/", "https://docs.example/"].map((path) => ({
      path,
      title: null,
      viewedAt: "2026-11-19T10:00:00Z",
    }));
    expect(pageRuns(views)).toHaveLength(2);
  });
  test("joins views of the same page that follow each other", () => {
    const view = (path: string, viewedAt: string) => ({ path, title: null, viewedAt });
    const runs = pageRuns([
      view("https://a.example/pricing", "2026-11-19T10:05:00Z"),
      view("https://a.example/pricing", "2026-11-19T10:04:00Z"),
      view("https://a.example/pricing#faq", "2026-11-19T10:03:00Z"),
      view("https://a.example/", "2026-11-19T10:02:00Z"),
      view("https://a.example/pricing", "2026-11-19T10:01:00Z"),
    ]);
    expect(runs.map((run) => [pagePath(run.path), run.views, run.viewedAt])).toEqual([
      ["/pricing", 2, "2026-11-19T10:05:00Z"],
      ["/pricing#faq", 1, "2026-11-19T10:03:00Z"],
      ["/", 1, "2026-11-19T10:02:00Z"],
      ["/pricing", 1, "2026-11-19T10:01:00Z"],
    ]);
  });
});

describe("details from the site", () => {
  const contact = {
    userId: "u_123",
    attributes: { seats: 4, plan: "pro", admin: "https://app.example/org/org_8f2k1", empty: "" },
    pageContext: { page: "https://evil.example", orgId: "org_1" },
  };
  const attributes = (values: Record<string, unknown>) =>
    detailRows({ userId: null, attributes: values, pageContext: null }, []);

  test("lists the user ID, then signed attributes, then the page's context, from A to Z", () => {
    const plain = { link: null, signed: true, userId: false, pinned: false };
    expect(detailRows(contact, [])).toEqual([
      { ...plain, key: "userId", value: "u_123", userId: true },
      {
        ...plain,
        key: "admin",
        value: "https://app.example/org/org_8f2k1",
        link: "https://app.example/org/org_8f2k1",
      },
      { ...plain, key: "plan", value: "pro" },
      { ...plain, key: "seats", value: "4" },
      { ...plain, key: "orgId", value: "org_1", signed: false },
      // Anyone can change what the page sends, so its addresses stay text.
      { ...plain, key: "page", value: "https://evil.example", signed: false },
    ]);
  });

  test("puts the team's pins after the user ID, in the team's order, and a short list shows all", () => {
    const rows = detailRows(contact, ["seats", "missing", "orgId"]);
    const keys = ["userId", "seats", "orgId", "admin", "plan", "page"];
    expect(rows.map((row) => row.key)).toEqual(keys);
    expect(rows.filter((row) => row.pinned).map((row) => row.key)).toEqual(["seats", "orgId"]);
    expect(firstRows(rows, 2)).toHaveLength(3);
    expect(firstRows(rows, 4)).toHaveLength(4);
    expect(firstRows(detailRows(contact, []), 2)).toHaveLength(2);
  });

  test("keeps a long value whole, for the full view", () => {
    const long = "x".repeat(2000);
    expect(attributes({ note: long })[0]?.value).toBe(long);
  });

  test("shows objects as JSON", () => {
    expect(attributes({ tags: ["a", "b"] })[0]?.value).toBe('["a","b"]');
  });

  test("knows names of IDs", () => {
    expect(["id", "orgId", "account_id", "teamID"].every(isIdName)).toBe(true);
    expect(["idea", "paid", "width"].some(isIdName)).toBe(false);
  });
});

test("Waiting lists unanswered live visitors oldest first without changing the order in other filters", () => {
  const visitors = [
    { tab: "anonymous", visitor: null },
    { tab: "chatting", visitor: { conversationId: "a", waitingSince: null } },
    { tab: "known", visitor: { conversationId: null, waitingSince: null } },
    { tab: "newer", visitor: { conversationId: "b", waitingSince: "2026-12-22T10:10:00.000Z" } },
    { tab: "older", visitor: { conversationId: "c", waitingSince: "2026-12-22T10:03:00.000Z" } },
    { tab: "old-server", visitor: { conversationId: "d" } },
  ] as Parameters<typeof shownVisitors>[0];
  expect(shownVisitors(visitors, "waiting").map((row) => row.tab)).toEqual(["older", "newer"]);
  expect(shownVisitors(visitors, "chatting").map((row) => row.tab)).toEqual([
    "chatting",
    "newer",
    "older",
    "old-server",
  ]);
  expect(shownVisitors(visitors, "known")).toHaveLength(5);
  expect(shownVisitors(visitors, "all")).toEqual(visitors);
});
