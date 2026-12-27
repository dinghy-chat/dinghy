import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { driftSource } from "./drift.ts";
import { sourceHttp } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://driftapi.com";
const credential = { token: "drift-token" };

const listed = (ids: number[], next?: string): ToolAnswer => ({
  json: {
    data: ids.map((id) => ({
      status: "closed",
      contactId: 903182234,
      createdAt: 1528293067340,
      id,
      inboxId: 116983,
      updatedAt: 1565798942334,
    })),
    links: {
      self: "https://api.drift.com/conversations/list?page_token=self",
      ...(next === undefined ? {} : { next }),
    },
  },
});

const conversation = (id: number): ToolAnswer => ({
  json: {
    data: {
      status: "closed",
      participants: [243266],
      contactId: 903182234,
      createdAt: 1528293067340,
      id,
      relatedPlaybookId: 63505,
      inboxId: 116983,
      conversationTags: [{ color: "0960C5", name: "billing" }],
      updatedAt: 1565798942334,
    },
  },
});

const contact: ToolAnswer = {
  json: {
    data: {
      id: 903182234,
      createdAt: 1617825403810,
      attributes: {
        original_ip: "203.0.113.4",
        externalId: "a12-1234",
        tags: [],
        first_name: "Jo Doe",
        email: "jo@example.com",
        start_date: 1617825403810,
      },
    },
  },
};

const message = (id: number, fields: Record<string, unknown>) => ({
  id,
  orgId: 1,
  body: "",
  author: { type: "contact", id: 903182234, bot: false },
  type: "chat",
  conversationId: 116119985,
  createdAt: 1528293067340,
  context: { ip: "203.0.113.4", userAgent: "Mozilla/5.0" },
  ...fields,
});

const messages = (list: unknown[], next?: string): ToolAnswer => ({
  json: { data: { messages: list }, pagination: next === undefined ? {} : { more: true, next } },
});

const thread = [
  message(1, { body: "Hello, I want a <b>refund</b>", createdAt: 1528293068000 }),
  message(2, {
    author: { type: "user", id: 243266, bot: false },
    body: "Sure, done.",
    createdAt: 1528293069000,
  }),
  message(3, {
    author: { type: "user", id: 243266, bot: false },
    type: "private_note",
    body: "Refunded in Stripe",
    createdAt: 1528293070000,
  }),
  message(4, {
    author: { type: "user", id: 99, bot: true },
    body: "Rate us!",
    createdAt: 1528293071000,
  }),
  message(5, {
    body: "",
    createdAt: 1528293072000,
    attachments: [
      {
        fileName: "online.png",
        mimeType: "image/png",
        url: "https://driftapi.com/attachments/581264/data",
      },
    ],
  }),
  message(6, { author: { type: "user", id: 99, bot: true }, body: "", createdAt: 1528293073000 }),
];

const routes = () =>
  new Map<string, ToolAnswer>([
    [
      `${API}/users/list`,
      {
        json: {
          data: [
            {
              id: 243266,
              orgId: 1,
              name: "Ada Lovelace",
              email: "ada@acme.test",
              role: "admin",
              bot: false,
            },
            { id: 99, orgId: 1, name: "Drift Bot", bot: true },
          ],
        },
      },
    ],
    [
      `${API}/conversations/list?limit=50`,
      listed([116119985], "https://api.drift.com/conversations/list?page_token=tok2"),
    ],
    [`${API}/conversations/list?limit=50&page_token=tok2`, listed([116119986])],
    [`${API}/conversations/116119985`, conversation(116119985)],
    [`${API}/conversations/116119986`, conversation(116119986)],
    [`${API}/contacts/903182234`, contact],
    [`${API}/conversations/116119985/messages`, messages(thread)],
    [`${API}/conversations/116119986/messages`, messages([])],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(driftSource, credential, bring, tool);

describe("the Drift source", () => {
  test("Check reads users and finds sample external IDs on contacts, with the token", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(driftSource, credential, tool.transport);
    expect(await driftSource.check(credential, http)).toEqual({
      counts: { conversations: null },
      sampleAppUserIds: ["a12-1234"],
      teammates: [{ sourceId: "243266", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    for (const request of tool.seen)
      expect(request.headers).toEqual({ authorization: "Bearer drift-token" });
  });

  test("a refused token is refused", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/users/list`,
          {
            status: 401,
            json: { error: { type: "authentication_error", message: "Invalid token" } },
          },
        ],
      ]),
    );
    const http = await sourceHttp(driftSource, credential, tool.transport);
    const refused = driftSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("answered 401: Invalid token");
  });

  test("conversations page by token on driftapi.com, each with its contact and messages", async () => {
    const { items, seen } = await readAll(["conversations", "labels"]);
    expect(seen).toEqual([
      `${API}/conversations/list?limit=50`,
      `${API}/conversations/116119985`,
      `${API}/contacts/903182234`,
      `${API}/conversations/116119985/messages`,
      `${API}/conversations/list?limit=50&page_token=tok2`,
      `${API}/conversations/116119986`,
      `${API}/contacts/903182234`,
      `${API}/conversations/116119986/messages`,
    ]);
    expect(items[0]).toEqual({
      kind: "contact",
      sourceId: "903182234",
      email: "jo@example.com",
      name: "Jo Doe",
      appUserId: "a12-1234",
      attributes: {},
      createdAt: new Date(1617825403810),
    });
    expect(items[1]).toEqual({
      kind: "conversation",
      sourceId: "116119985",
      contactSourceId: "903182234",
      participantSourceIds: [],
      subject: null,
      labels: ["billing"],
      startedAt: new Date(1528293067340),
      endedAt: new Date(1565798942334),
    });
    expect(items[2]).toEqual({ kind: "label", name: "billing" });
  });

  test("authors map to sides, private notes stay notes, files come as references, and empty messages stay out", async () => {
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
      ["1", "visitor", null, false, { html: "Hello, I want a <b>refund</b>" }],
      ["2", "teammate", "243266", false, { html: "Sure, done." }],
      ["3", "teammate", "243266", true, { html: "Refunded in Stripe" }],
      ["4", "bot", null, false, { html: "Rate us!" }],
      ["5", "visitor", null, false, { html: "" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId === "5")?.files).toEqual([
      { sourceId: "5/0", name: "online.png", url: "https://driftapi.com/attachments/581264/data" },
    ]);
  });

  test.each([
    [{ status: 403 }, "answered 403"],
    [{ status: 500 }, "answered 500"],
    [{ json: { data: {} } }, "shape Dinghy reads"],
  ] as const)("a contact failure stops Check and the page (%s)", async (answer, reason) => {
    const tool = fakeTool(routes().set(`${API}/contacts/903182234`, answer));
    const http = await sourceHttp(driftSource, credential, tool.transport);
    await expect(driftSource.check(credential, http)).rejects.toThrow(reason);
    await expect(readAll(["conversations"], tool)).rejects.toThrow(reason);
  });

  test("a deleted contact leaves the conversation without one", async () => {
    const tool = fakeTool(
      new Map([
        ...routes(),
        [`${API}/contacts/903182234`, { status: 404, json: { error: { type: "not_found" } } }],
      ]),
    );
    const { items } = await readAll(["conversations"], tool);
    expect(items.some((item) => item.kind === "contact")).toBe(false);
    expect(items.find((item) => item.kind === "conversation")).toMatchObject({
      contactSourceId: null,
    });
  });

  test("labels alone read no messages", async () => {
    const { items, seen } = await readAll(["labels"]);
    expect(items).toEqual([
      { kind: "label", name: "billing" },
      { kind: "label", name: "billing" },
    ]);
    expect(seen.every((url) => !url.includes("/messages") && !url.includes("/contacts/"))).toBe(
      true,
    );
  });

  test("a long thread comes 50 messages a page, following pagination.next", async () => {
    const long = Array.from({ length: 120 }, (_, index) =>
      message(1000 + index, { body: `m${index}`, createdAt: 1528293068000 + index }),
    );
    const tool = fakeTool(
      new Map([
        ...routes(),
        [`${API}/conversations/116119985/messages`, messages(long.slice(0, 50), "50")],
        [`${API}/conversations/116119985/messages?next=50`, messages(long.slice(50, 100), "100")],
        [`${API}/conversations/116119985/messages?next=100`, messages(long.slice(100))],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    expect(messagesOf(items)).toHaveLength(120);
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(120);
    for (const one of pages) expect(messagesOf(one).length).toBeLessThanOrEqual(100);
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(new Map([[`${API}/conversations/list?limit=50`, { status: 429 }]]));
    await expect(readAll(["conversations"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
