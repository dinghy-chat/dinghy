import { describe, expect, test } from "vitest";
import { fakeTool, type ToolAnswer } from "../../test/import-tool.ts";
import { createImportHttp } from "./http.ts";
import { livechatSource } from "./livechat.ts";
import { type Imported, RetryLater } from "./source.ts";
import type { ImportKind, SourceCursor } from "./types.ts";

const ACCOUNT = "bb9e5b2f-1ab9-4b9a-a5b4-7cf44c09b3c1";
const credential = { accountId: ACCOUNT, token: "dal:test-token" };
const CHAT = "https://api.livechatinc.com/v3.6/agent/action";
const CONFIG = "https://api.livechatinc.com/v3.6/configuration/action";
const BOT = "2c1b8da1f2f4e6d8a0b1c2d3e4f5a6b7";
const NEXT_PAGE = "MTUxNzM5ODEzMTQ5Ng==";

const post = (url: string, body: unknown) => `${url} ${JSON.stringify(body)}`;
const ok = (json: unknown): ToolAnswer => ({ json });

const customer = {
  id: "b7eff798-f8df-4364-8059-649c35c9ed0c",
  type: "customer",
  name: "Jo Doe",
  email: "jo@example.com",
  present: false,
  created_at: "2019-11-20T09:00:00.000000Z",
  statistics: { chats_count: 1 },
};
const agent = {
  id: "ada@acme.test",
  name: "Ada",
  email: "ada@acme.test",
  type: "agent",
  present: true,
  avatar: "https://cdn.livechatinc.com/cloud/?uri=avatar",
  visibility: "all",
};
const bot = {
  id: BOT,
  name: "ChatBot",
  email: BOT,
  type: "agent",
  present: true,
  visibility: "all",
};

const event = (id: string, fields: Record<string, unknown>) => ({
  id,
  type: "message",
  author_id: customer.id,
  created_at: "2019-12-17T07:57:41.000000Z",
  visibility: "all",
  ...fields,
});

const events = [
  event("QBT14H3IIH_1", {
    text: "Hello, I want a refund",
    created_at: "2019-12-17T07:57:41.512000Z",
  }),
  event("QBT14H3IIH_2", {
    author_id: "ada@acme.test",
    text: "Sure, done.",
    created_at: "2019-12-17T07:58:00.000000Z",
  }),
  event("QBT14H3IIH_3", {
    author_id: "ada@acme.test",
    text: "Refunded in Stripe",
    visibility: "agents",
    created_at: "2019-12-17T07:58:30.000000Z",
  }),
  event("QBT14H3IIH_4", {
    type: "file",
    name: "receipt.pdf",
    url: "https://cdn.livechat-files.com/api/file/lc/att/8948324/receipt.pdf",
    content_type: "application/pdf",
    size: 2048,
    created_at: "2019-12-17T07:59:00.000000Z",
  }),
  event("QBT14H3IIH_5", {
    type: "rich_message",
    author_id: BOT,
    template_id: "quick_replies",
    elements: [{ title: "Was this helpful?", subtitle: "Pick one", buttons: [] }],
    created_at: "2019-12-17T08:00:00.000000Z",
  }),
  event("QBT14H3IIH_6", {
    type: "system_message",
    author_id: undefined,
    text: "Chat archived",
    system_message_type: "routing.archived_disconnected",
    created_at: "2019-12-17T08:01:00.000000Z",
  }),
];

const chat = (thread: Record<string, unknown>) => ({
  id: "PJ0MRSHTDG",
  users: [customer, agent, bot],
  thread: {
    id: "K600PKZON8",
    active: false,
    user_ids: [customer.id, agent.id],
    events,
    properties: {},
    access: { group_ids: [0] },
    created_at: "2019-12-17T07:57:41.512000Z",
    tags: ["billing"],
    ...thread,
  },
  properties: {},
  access: { group_ids: [0] },
  is_followed: false,
});

const routes = () =>
  new Map<string, ToolAnswer>([
    [
      post(`${CONFIG}/list_agents`, {}),
      ok([
        {
          id: "ada@acme.test",
          account_id: ACCOUNT,
          name: "Ada",
          role: "owner",
          login_status: "accepting chats",
        },
      ]),
    ],
    [
      post(`${CHAT}/list_archives`, { limit: 1 }),
      ok({ chats: [chat({})], found_chats: 42, next_page_id: NEXT_PAGE }),
    ],
    [
      post(`${CONFIG}/list_tags`, {}),
      ok([
        {
          name: "billing",
          group_ids: [0],
          author_id: "ada@acme.test",
          created_at: "2019-01-01T00:00:00Z",
        },
      ]),
    ],
    [
      post(`${CONFIG}/list_canned_responses`, { include_private: true, limit: 10_000 }),
      ok({
        canned_responses: [
          { id: 1, text: "Thank you!", tags: ["thanks", "ty"], group_id: 0, is_private: false },
          { id: 2, text: "Untagged", tags: [], group_id: 0, is_private: false },
        ],
        found_canned_responses: 2,
      }),
    ],
    [
      post(`${CONFIG}/list_bots`, { all: true }),
      ok([{ id: BOT, name: "ChatBot", avatar_path: "" }]),
    ],
    [
      post(`${CHAT}/list_archives`, { limit: 25, sort_order: "asc" }),
      ok({ chats: [chat({})], found_chats: 2, next_page_id: NEXT_PAGE }),
    ],
    [
      post(`${CHAT}/list_archives`, { page_id: NEXT_PAGE }),
      ok({
        chats: [chat({ id: "K600PKZON9", events: [] })],
        found_chats: 2,
        previous_page_id: NEXT_PAGE,
      }),
    ],
    [post(`${CHAT}/get_chat`, { chat_id: "PJ0MRSHTDG", thread_id: "K600PKZON8" }), ok(chat({}))],
    [
      post(`${CHAT}/get_chat`, { chat_id: "PJ0MRSHTDG", thread_id: "K600PKZON9" }),
      ok(chat({ id: "K600PKZON9", events: [] })),
    ],
  ]);

async function readAll(bring: ImportKind[], tool = fakeTool(routes())) {
  const http = createImportHttp({ api: livechatSource.api(credential), transport: tool.transport });
  const items: Imported[] = [];
  let cursor: SourceCursor | null = null;
  for (let pages = 0; pages < 50; pages += 1) {
    const page = await livechatSource.page({ cursor, credential, bring: new Set(bring), http });
    items.push(...page.items);
    if (page.next === null) {
      return { items, seen: tool.seen.map((one) => `${one.url} ${one.body ?? ""}`) };
    }
    cursor = page.next;
  }
  throw new Error("The import did not end");
}

const messagesOf = (items: Imported[]) =>
  items.flatMap((item) => (item.kind === "message" ? [item] : []));

describe("the LiveChat source", () => {
  test("Check reads agents and the archive count, with Basic auth and the token's region", async () => {
    const tool = fakeTool(routes());
    const http = createImportHttp({
      api: livechatSource.api(credential),
      transport: tool.transport,
    });
    expect(await livechatSource.check(livechatSource.credential.parse(credential), http)).toEqual({
      counts: { contacts: null, conversations: 42 },
      sampleAppUserIds: [],
      teammates: [{ sourceId: "ada@acme.test", name: "Ada", email: "ada@acme.test" }],
    });
    const basic = Buffer.from(`${ACCOUNT}:dal:test-token`).toString("base64");
    for (const request of tool.seen) {
      expect(request.headers).toEqual({ authorization: `Basic ${basic}`, "x-region": "dal" });
    }
  });

  test("tags, canned responses and bots, then archived threads page by page, each read with get_chat", async () => {
    const { items, seen } = await readAll(["contacts", "conversations", "labels", "savedReplies"]);
    expect(seen).toEqual([
      post(`${CONFIG}/list_tags`, {}),
      post(`${CONFIG}/list_canned_responses`, { include_private: true, limit: 10_000 }),
      post(`${CONFIG}/list_bots`, { all: true }),
      post(`${CHAT}/list_archives`, { limit: 25, sort_order: "asc" }),
      post(`${CHAT}/get_chat`, { chat_id: "PJ0MRSHTDG", thread_id: "K600PKZON8" }),
      post(`${CHAT}/list_archives`, { page_id: NEXT_PAGE }),
      post(`${CHAT}/get_chat`, { chat_id: "PJ0MRSHTDG", thread_id: "K600PKZON9" }),
    ]);
    expect(items.slice(0, 5)).toEqual([
      { kind: "label", name: "billing" },
      { kind: "savedReply", shortcut: "thanks", text: "Thank you!" },
      { kind: "skipped", name: "Untagged", reason: "shortcut_invalid" },
      {
        kind: "contact",
        sourceId: customer.id,
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: null,
        attributes: {},
        createdAt: new Date("2019-11-20T09:00:00Z"),
      },
      {
        kind: "conversation",
        sourceId: "K600PKZON8",
        contactSourceId: customer.id,
        participantSourceIds: [],
        subject: null,
        labels: ["billing"],
        startedAt: new Date("2019-12-17T07:57:41.512Z"),
        endedAt: new Date("2019-12-17T08:01:00Z"),
      },
    ]);
  });

  test("customers, agents and bots map to sides, internal messages are notes, files come as references", async () => {
    const { items } = await readAll(["conversations"]);
    expect(
      messagesOf(items).map((one) => [
        one.sourceId,
        one.side,
        one.teammateSourceId,
        one.note,
        one.body,
      ]),
    ).toEqual([
      ["K600PKZON8/QBT14H3IIH_1", "visitor", null, false, { text: "Hello, I want a refund" }],
      ["K600PKZON8/QBT14H3IIH_2", "teammate", "ada@acme.test", false, { text: "Sure, done." }],
      [
        "K600PKZON8/QBT14H3IIH_3",
        "teammate",
        "ada@acme.test",
        true,
        { text: "Refunded in Stripe" },
      ],
      ["K600PKZON8/QBT14H3IIH_4", "visitor", null, false, { text: "" }],
      ["K600PKZON8/QBT14H3IIH_5", "bot", null, false, { text: "Was this helpful?\nPick one" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId.endsWith("_4"))?.files).toEqual([
      {
        sourceId: "K600PKZON8/QBT14H3IIH_4/file",
        name: "receipt.pdf",
        url: "https://cdn.livechat-files.com/api/file/lc/att/8948324/receipt.pdf",
      },
    ]);
  });

  test("contacts alone come from the archive list, with no get_chat", async () => {
    const { items, seen } = await readAll(["contacts"]);
    expect(seen.some((one) => one.includes("get_chat"))).toBe(false);
    expect(items.map((item) => item.kind)).toEqual(["contact", "contact"]);
  });

  test("a long thread is split into pages of at most 100 messages", async () => {
    const long = Array.from({ length: 205 }, (_, index) =>
      event(`E_${index}`, {
        text: `m${index}`,
        created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, index)).toISOString(),
      }),
    );
    const tool = fakeTool(
      new Map<string, ToolAnswer>([
        [post(`${CONFIG}/list_bots`, { all: true }), ok([])],
        [
          post(`${CHAT}/list_archives`, { limit: 25, sort_order: "asc" }),
          ok({ chats: [chat({})] }),
        ],
        [
          post(`${CHAT}/get_chat`, { chat_id: "PJ0MRSHTDG", thread_id: "K600PKZON8" }),
          ok(chat({ events: long })),
        ],
      ]),
    );
    const http = createImportHttp({
      api: livechatSource.api(credential),
      transport: tool.transport,
    });
    let cursor: SourceCursor | null = null;
    const ids: string[] = [];
    do {
      const page = await livechatSource.page({
        cursor,
        credential,
        bring: new Set(["conversations"]),
        http,
      });
      const found = messagesOf(page.items);
      expect(found.length).toBeLessThanOrEqual(100);
      ids.push(...found.map((one) => one.sourceId));
      cursor = page.next;
    } while (cursor !== null);
    expect(new Set(ids).size).toBe(205);
  });

  test("too_many_requests asks the worker to wait", async () => {
    const tool = fakeTool(
      new Map([
        [
          post(`${CONFIG}/list_bots`, { all: true }),
          {
            status: 429,
            json: { error: { type: "too_many_requests", message: "Too many requests" } },
          },
        ],
      ]),
    );
    await expect(readAll(["conversations"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
