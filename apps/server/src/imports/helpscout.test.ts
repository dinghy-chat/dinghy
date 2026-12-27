import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { helpScoutSource } from "./helpscout.ts";
import { sourceHttp } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api.helpscout.net";
const credential = { appId: "app-id-123", appSecret: "app-secret-456" };
const TOKEN_URL = `${API}/v2/oauth2/token`;
const token: ToolAnswer = {
  json: { token_type: "bearer", access_token: "hs-token", expires_in: 172800 },
};

const page = (number: number, size: number, totalElements: number) => ({
  size,
  totalElements,
  totalPages: Math.ceil(totalElements / size),
  number,
});
const hal = (key: string, items: unknown[], extra: Record<string, unknown> = {}) => ({
  json: { _embedded: { [key]: items }, _links: { self: { href: `${API}/x` } }, ...extra },
});

const ada = {
  id: 7,
  type: "user",
  first: "Ada",
  last: "Lovelace",
  email: "ada@acme.test",
};
const jo = { id: 42, type: "customer", first: "Jo", last: "Doe", email: "jo@example.com" };

const conversation = {
  id: 1001,
  number: 12,
  threads: 5,
  type: "chat",
  folderId: 1,
  status: "closed",
  state: "published",
  subject: "Refund",
  preview: "Hello",
  mailboxId: 85,
  createdBy: { id: 42, type: "customer", email: "jo@example.com" },
  createdAt: "2026-01-02T09:00:00Z",
  closedBy: 7,
  closedAt: "2026-01-02T10:00:00Z",
  userUpdatedAt: "2026-01-02T10:00:00Z",
  source: { type: "chat", via: "customer" },
  tags: [{ id: 9, color: "#929499", tag: "billing" }],
  cc: [],
  bcc: [],
  primaryCustomer: jo,
  customFields: [],
  _embedded: { threads: [] },
};

const thread = (id: number, fields: Record<string, unknown>) => ({
  id,
  type: "chat",
  status: "closed",
  state: "published",
  body: null,
  source: { type: "chat", via: "customer" },
  customer: jo,
  createdBy: jo,
  to: [],
  cc: [],
  bcc: [],
  createdAt: "2026-01-02T09:00:00Z",
  _embedded: { attachments: [] },
  ...fields,
});

const threads = [
  thread(5, {
    type: "lineitem",
    action: { type: "closed", text: "Ada closed it" },
    createdBy: ada,
    createdAt: "2026-01-02T09:05:00Z",
  }),
  thread(4, {
    type: "note",
    body: "<p>Refunded in Stripe</p>",
    createdBy: ada,
    createdAt: "2026-01-02T09:04:00Z",
  }),
  thread(3, {
    type: "chat",
    body: "<p>Rate us!</p>",
    createdBy: { id: 1, type: "workflow" },
    createdAt: "2026-01-02T09:03:00Z",
  }),
  thread(2, {
    type: "message",
    body: "<p>Sure, <b>done</b>.</p>",
    createdBy: ada,
    createdAt: "2026-01-02T09:02:00Z",
    _embedded: {
      attachments: [
        {
          id: 77,
          filename: "receipt.pdf",
          mimeType: "application/pdf",
          size: 1024,
          state: "valid",
          _links: {
            self: { href: `${API}/v2/conversations/1001/attachments/77` },
            data: { href: `${API}/v2/conversations/1001/attachments/77/data` },
            download: { href: `${API}/v2/conversations/1001/attachments/77/download` },
          },
        },
      ],
    },
  }),
  thread(1, {
    type: "customer",
    body: "Hello, I want a refund",
    createdAt: "2026-01-02T09:00:00Z",
  }),
  thread(6, { type: "message", state: "draft", body: "<p>Not sent</p>", createdBy: ada }),
];

const routes = () =>
  new Map<string, ToolAnswer>([
    [TOKEN_URL, token],
    [
      `${API}/v2/users`,
      hal(
        "users",
        [{ id: 7, firstName: "Ada", lastName: "Lovelace", email: "ada@acme.test", role: "owner" }],
        { page: page(1, 50, 1) },
      ),
    ],
    [
      `${API}/v2/tags`,
      hal("tags", [{ id: 9, name: "billing", slug: "billing", ticketCount: 1 }], {
        page: page(1, 50, 1),
      }),
    ],
    [
      `${API}/v2/mailboxes`,
      hal("mailboxes", [{ id: 85, name: "Support", slug: "support", email: "help@acme.test" }], {
        page: page(1, 50, 1),
      }),
    ],
    [
      `${API}/v2/mailboxes/85/saved-replies?includeChatReplies=true`,
      { json: [{ id: 3, name: "Refund policy!", preview: "Our refund" }] },
    ],
    [
      `${API}/v2/mailboxes/85/saved-replies/3`,
      {
        json: {
          id: 3,
          name: "Refund policy!",
          text: "Our refund policy<br />is 30 days.",
          chatText: null,
        },
      },
    ],
    [
      `${API}/v3/customers`,
      {
        json: {
          _embedded: {
            customers: [
              {
                id: 42,
                firstName: "Jo",
                lastName: "Doe",
                createdAt: "2025-07-23T12:34:12Z",
                _embedded: { emails: [{ id: 1, value: "jo@example.com", type: "work" }] },
              },
            ],
          },
          _links: {
            self: { href: `${API}/v3/customers` },
            next: { href: `${API}/v3/customers?cursor=eyJpZCI6NDJ9` },
          },
        },
      },
    ],
    [
      `${API}/v3/customers?cursor=eyJpZCI6NDJ9`,
      {
        json: {
          _embedded: {
            customers: [{ id: 43, firstName: "Sam", lastName: null, _embedded: { emails: [] } }],
          },
          _links: {},
        },
      },
    ],
    [
      `${API}/v2/conversations?status=all`,
      hal("conversations", [conversation], { page: page(1, 25, 1) }),
    ],
    [`${API}/v2/conversations/1001/threads`, hal("threads", threads, { page: page(1, 25, 6) })],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(helpScoutSource, credential, bring, tool);

describe("the Help Scout source", () => {
  test("the app's ID and secret are traded for a token, which then goes with every read", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(helpScoutSource, credential, tool.transport);
    const preview = await helpScoutSource.check(credential, http);
    expect(preview).toEqual({
      counts: { conversations: 1, labels: 1, contacts: null, savedReplies: null },
      sampleAppUserIds: [],
      teammates: [{ sourceId: "7", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    const [trade, ...reads] = tool.seen;
    expect(trade).toEqual({
      url: TOKEN_URL,
      headers: {},
      form: "grant_type=client_credentials&client_id=app-id-123&client_secret=app-secret-456",
    });
    for (const request of reads)
      expect(request.headers).toEqual({ authorization: "Bearer hs-token" });
  });

  test("a refused app shows Help Scout's own reason", async () => {
    const tool = fakeTool(
      new Map([[TOKEN_URL, { status: 401, json: { error: "invalid_client" } }]]),
    );
    const refused = sourceHttp(helpScoutSource, credential, tool.transport);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("api.helpscout.net answered 401: invalid_client");
  });

  test("tags, saved replies, customers by cursor, then conversations and their threads", async () => {
    const { items, seen } = await readAll(["labels", "savedReplies", "contacts", "conversations"]);
    expect(seen.filter((url) => url !== TOKEN_URL)).toEqual([
      `${API}/v2/tags`,
      `${API}/v2/mailboxes`,
      `${API}/v2/mailboxes/85/saved-replies?includeChatReplies=true`,
      `${API}/v2/mailboxes/85/saved-replies/3`,
      `${API}/v3/customers`,
      `${API}/v3/customers?cursor=eyJpZCI6NDJ9`,
      `${API}/v2/conversations?status=all`,
      `${API}/v2/conversations/1001/threads`,
    ]);
    expect(items.filter((item) => item.kind === "savedReply")).toEqual([
      { kind: "savedReply", shortcut: "refund-policy", text: "Our refund policy\nis 30 days." },
    ]);
    expect(items.filter((item) => item.kind === "contact").slice(0, 2)).toEqual([
      {
        kind: "contact",
        sourceId: "42",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: null,
        attributes: {},
        createdAt: new Date("2025-07-23T12:34:12Z"),
      },
      {
        kind: "contact",
        sourceId: "43",
        email: null,
        name: "Sam",
        appUserId: null,
        attributes: {},
        createdAt: null,
      },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "1001",
      contactSourceId: "42",
      participantSourceIds: [],
      subject: "Refund",
      labels: ["billing"],
      startedAt: new Date("2026-01-02T09:00:00Z"),
      endedAt: new Date("2026-01-02T10:00:00Z"),
    });
  });

  test("authors map to sides, notes stay notes, files come as references, and log lines and drafts stay out", async () => {
    const { items } = await readAll(["conversations"]);
    expect(
      messagesOf(items).map((one) => [
        one.sourceId,
        one.side,
        one.teammateSourceId,
        one.authorName,
        one.note,
        one.body,
      ]),
    ).toEqual([
      ["4", "teammate", "7", "Ada Lovelace", true, { html: "<p>Refunded in Stripe</p>" }],
      ["3", "bot", null, null, false, { html: "<p>Rate us!</p>" }],
      ["2", "teammate", "7", "Ada Lovelace", false, { html: "<p>Sure, <b>done</b>.</p>" }],
      ["1", "visitor", null, "Jo Doe", false, { html: "Hello, I want a refund" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId === "2")?.files).toEqual([
      {
        sourceId: "77",
        name: "receipt.pdf",
        url: `${API}/v2/conversations/1001/attachments/77/download`,
      },
    ]);
  });

  test("saved replies continue across mailbox pages", async () => {
    const map = routes();
    const next = `${API}/v2/mailboxes?page=2`;
    map.set(
      `${API}/v2/mailboxes`,
      hal("mailboxes", [{ id: 85 }], { _links: { next: { href: next } } }),
    );
    map.set(next, hal("mailboxes", [{ id: 86 }]));
    map.set(`${API}/v2/mailboxes/86/saved-replies?includeChatReplies=true`, { json: [{ id: 4 }] });
    map.set(`${API}/v2/mailboxes/86/saved-replies/4`, {
      json: { name: "Welcome!", chatText: "Hi" },
    });
    const { items } = await readAll(["savedReplies"], fakeTool(map));
    expect(items).toEqual([
      { kind: "savedReply", shortcut: "refund-policy", text: "Our refund policy\nis 30 days." },
      { kind: "savedReply", shortcut: "welcome", text: "Hi" },
    ]);
  });

  test("a long thread comes in pages of at most 100 messages, following the threads' next link", async () => {
    const long = Array.from({ length: 130 }, (_, index) =>
      thread(5000 + index, {
        body: `m${index}`,
        createdAt: new Date(Date.UTC(2026, 0, 2, 9, 0, index)).toISOString(),
      }),
    );
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          `${API}/v2/conversations/1001/threads`,
          hal("threads", long.slice(0, 120), {
            _links: { next: { href: `${API}/v2/conversations/1001/threads?page=2` } },
          }),
        ],
        [`${API}/v2/conversations/1001/threads?page=2`, hal("threads", long.slice(120))],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    expect(messagesOf(pages.at(-1) ?? [])).toHaveLength(10);
    expect(messagesOf(items)).toHaveLength(130);
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(130);
    for (const one of pages) expect(messagesOf(one).length).toBeLessThanOrEqual(100);
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(
      new Map([
        [TOKEN_URL, token],
        [`${API}/v2/tags`, { status: 429 }],
      ]),
    );
    await expect(readAll(["labels"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
