import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeTool, type ToolAnswer } from "../../test/import-tool.ts";
import { freshchatSource } from "./freshchat.ts";
import { sourceHttp } from "./http.ts";
import { type Imported, RetryLater, SourceError } from "./source.ts";
import { ok } from "./test-answers.ts";
import type { SourceCursor } from "./types.ts";

const NOW = "2026-12-01T00:00:00.000Z";
const API = "https://acme.freshchat.com/v2";
const credential = freshchatSource.credential.parse({
  apiUrl: "https://acme.freshchat.com/v2/",
  token: "eyJhbGciOiJSUzI1NiJ9.a-freshchat-token",
});

const usersUrl = (page: number) =>
  `${API}/users?created_from=2000-01-01T00:00:00.000Z&created_to=${NOW}&items_per_page=100&page=${page}`;

const user = (id: string, fields: Record<string, unknown> = {}) => ({
  id,
  created_time: "2024-03-01T10:00:00.000Z",
  updated_time: "2024-03-01T10:00:00.000Z",
  avatar: { url: "" },
  email: `${id}@example.com`,
  first_name: "Jo",
  last_name: "Doe",
  login_status: false,
  phone: "",
  properties: [
    { name: "plan", value: "pro" },
    { name: "seats", value: 3 },
  ],
  reference_id: null,
  restore_id: null,
  social_profiles: [],
  ...fields,
});

const usersPage = (users: unknown[], page: number, pages: number) =>
  ok({
    users,
    pagination: { total_items: 2, total_pages: pages, current_page: page, items_per_page: 100 },
    links: { first_page: { href: "/v2/users?page=1", rel: "user", type: "GET" } },
  });

const routes = () =>
  new Map<string, ToolAnswer>([
    [
      `${API}/agents?items_per_page=100`,
      ok({
        agents: [
          {
            id: "ag-1",
            email: "ada@acme.test",
            first_name: "Ada",
            last_name: "Lovelace",
            is_deactivated: false,
            role_name: "Admin",
          },
        ],
        pagination: { total_items: 1, total_pages: 1, current_page: 1, items_per_page: 100 },
        links: {},
      }),
    ],
    [usersUrl(1), usersPage([user("u-1", { reference_id: "app-user-9" })], 1, 2)],
    [usersUrl(2), usersPage([user("u-2")], 2, 2)],
  ]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => vi.useRealTimers());

async function readAll(tool = fakeTool(routes())) {
  const http = await sourceHttp(freshchatSource, credential, tool.transport);
  const items: Imported[] = [];
  let cursor: SourceCursor | null = null;
  for (let pages = 0; pages < 20; pages += 1) {
    const page = await freshchatSource.page({
      cursor,
      credential,
      bring: new Set(["contacts"]),
      http,
    });
    items.push(...page.items);
    if (page.next === null) return { items, seen: tool.seen.map((one) => one.url) };
    // Time moves between pages, and the window stays where it started.
    vi.setSystemTime(new Date(Date.parse(NOW) + 60_000));
    cursor = JSON.parse(JSON.stringify(page.next)) as SourceCursor;
  }
  throw new Error("The import did not end");
}

describe("the Freshchat source", () => {
  test("Check follows the next page of teammates", async () => {
    const url = `${API}/agents?items_per_page=100`;
    const map = routes()
      .set(url, ok({ agents: [{ id: "first" }], pagination: { total_items: 2, total_pages: 2 } }))
      .set(
        `${url}&page=2`,
        ok({ agents: [{ id: "next" }], pagination: { total_items: 2, total_pages: 2 } }),
      );
    const http = await sourceHttp(freshchatSource, credential, fakeTool(map).transport);
    const { teammates } = await freshchatSource.check(credential, http);
    expect(teammates).toHaveLength(2);
    expect(teammates.at(-1)?.sourceId).toBe("next");
  });

  test("Check reads agents, the contact count and a sample of reference IDs, with the bearer token", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(freshchatSource, credential, tool.transport);
    expect(await freshchatSource.check(credential, http)).toEqual({
      counts: { contacts: 2 },
      sampleAppUserIds: ["app-user-9"],
      teammates: [{ sourceId: "ag-1", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    expect(
      tool.seen.every((one) => one.headers.authorization === `Bearer ${credential.token}`),
    ).toBe(true);
  });

  test("a refused token shows Freshchat's own words", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/agents?items_per_page=100`,
          { status: 401, json: { code: 401, status: "UNAUTHORIZED", message: "Token is invalid" } },
        ],
      ]),
    );
    const http = await sourceHttp(freshchatSource, credential, tool.transport);
    const refused = freshchatSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("acme.freshchat.com answered 401: Token is invalid");
  });

  test("contacts come page by page, with reference IDs and text properties", async () => {
    const { items, seen } = await readAll();
    expect(seen).toEqual([usersUrl(1), usersUrl(2)]);
    expect(items).toEqual([
      {
        kind: "contact",
        sourceId: "u-1",
        email: "u-1@example.com",
        name: "Jo Doe",
        appUserId: "app-user-9",
        attributes: { plan: "pro" },
        createdAt: new Date("2024-03-01T10:00:00.000Z"),
      },
      expect.objectContaining({ sourceId: "u-2", appUserId: null }),
    ]);
  });

  test("only contacts come, since Freshchat has no list of all conversations", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(freshchatSource, credential, tool.transport);
    const page = await freshchatSource.page({
      cursor: null,
      credential,
      bring: new Set(["conversations"]),
      http,
    });
    expect(page).toEqual({ items: [], next: null });
    expect(tool.seen).toEqual([]);
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(new Map([[usersUrl(1), { status: 429, retryAfter: "3600" }]]));
    await expect(readAll(tool)).rejects.toBeInstanceOf(RetryLater);
  });

  test("the API URL must be Freshchat's own, over https, and parses again as the worker does", () => {
    const parse = (apiUrl: string) => freshchatSource.credential.safeParse({ apiUrl, token: "t" });
    const kept = parse("https://acme-007.myfreshworks.com/crm/sales").data?.apiUrl ?? "";
    expect(kept).toBe("https://acme-007.myfreshworks.com");
    expect(parse(kept).data?.apiUrl).toBe(kept);
    expect(
      freshchatSource.account(freshchatSource.credential.parse({ apiUrl: kept, token: "t" })),
    ).toBe("acme-007.myfreshworks.com");
    expect(parse("http://acme.freshchat.com").success).toBe(false);
    expect(parse("https://acme.freshchat.com:8443").success).toBe(false);
    expect(parse("https://acme.freshchat.com.evil.test").success).toBe(false);
    expect(parse("acme").success).toBe(false);
  });
});
