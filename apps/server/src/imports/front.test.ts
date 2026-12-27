import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { frontSource } from "./front.ts";
import { sourceHttp } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api2.frontapp.com";
const COMPANY = "https://acme.api.frontapp.com";
const credential = { token: "front-token" };

const results = (items: unknown[], next: string | null = null): ToolAnswer => ({
  json: { _pagination: { next }, _links: { self: `${COMPANY}/x` }, _results: items },
});

const ada = {
  _links: { self: `${COMPANY}/teammates/tea_6r55a` },
  id: "tea_6r55a",
  email: "ada@acme.test",
  username: "ada",
  first_name: "Ada",
  last_name: "Lovelace",
  is_admin: true,
  is_available: true,
  is_blocked: false,
  type: "user",
};
const rule = {
  ...ada,
  id: "tea_rule1",
  email: null,
  username: "rule",
  first_name: "Auto-reply",
  last_name: null,
  type: "rule",
};

const joLink = { related: { contact: `${COMPANY}/contacts/crd_3cgz4ge` } };
const conversation = {
  _links: { self: `${COMPANY}/conversations/cnv_yo1kg5q` },
  id: "cnv_yo1kg5q",
  type: "conversation",
  subject: "Refund",
  status: "archived",
  status_category: "resolved",
  assignee: ada,
  recipient: { _links: joLink, name: "Jo Doe", handle: "jo@example.com", role: "from" },
  tags: [{ _links: {}, id: "tag_2oxhvy", name: "billing", is_private: false }],
  links: [],
  custom_fields: {},
  created_at: 1_700_000_000.123,
  updated_at: 1_700_000_900,
  is_private: false,
  is_closed: true,
};

const message = (id: string, fields: Record<string, unknown>) => ({
  _links: {
    self: `${COMPANY}/messages/${id}`,
    related: { conversation: `${COMPANY}/conversations/cnv_yo1kg5q` },
  },
  id,
  type: "email",
  is_inbound: false,
  draft_mode: null,
  created_at: 1_700_000_000,
  blurb: "",
  author: ada,
  recipients: [],
  body: "",
  text: "",
  attachments: [],
  metadata: {},
  ...fields,
});

const messages = [
  message("msg_1", {
    is_inbound: true,
    author: null,
    recipients: [
      { _links: joLink, name: "Jo Doe", handle: "jo@example.com", role: "from" },
      { _links: { related: { contact: null } }, name: null, handle: "help@acme.test", role: "to" },
    ],
    body: "<div>Hello, I want a <b>refund</b></div>",
    created_at: 1_700_000_001,
    attachments: [
      {
        id: "fil_3q8a7mby",
        filename: "receipt.pdf",
        url: `${COMPANY}/download/fil_3q8a7mby`,
        content_type: "application/pdf",
        size: 1024,
        metadata: { is_inline: false },
      },
    ],
  }),
  message("msg_2", { body: "<p>Sure, done.</p>", created_at: 1_700_000_002 }),
  message("msg_3", {
    author: rule,
    body: "<p>We got your message.</p>",
    created_at: 1_700_000_003,
  }),
];
const comment = {
  _links: { self: `${COMPANY}/comments/com_1ywg3f2` },
  id: "com_1ywg3f2",
  author: ada,
  body: "Refunded in Stripe",
  posted_at: 1_700_000_004.378,
  attachments: [],
  is_pinned: false,
};

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${API}/teammates`, results([ada, rule])],
    [`${API}/tags?limit=100`, results([{ id: "tag_2oxhvy", name: "billing" }])],
    [
      `${API}/message_templates`,
      results([
        {
          id: "rsp_16yc",
          name: "Refund policy!",
          subject: null,
          body: "<p>Our refund policy<br>is 30 days.</p>",
          attachments: [],
        },
      ]),
    ],
    [
      `${API}/contacts?limit=100`,
      results(
        [
          {
            id: "crd_3cgz4ge",
            name: "Jo Doe",
            handles: [
              { handle: "jo@example.com", source: "email" },
              { handle: "user-70", source: "custom" },
            ],
            custom_fields: {},
            is_private: false,
          },
        ],
        `${COMPANY}/contacts?limit=100&page_token=abc`,
      ),
    ],
    [
      `${API}/contacts?limit=100&page_token=abc`,
      results([
        { id: "crd_2", name: null, handles: [{ handle: "+33600000000", source: "phone" }] },
      ]),
    ],
    [`${API}/conversations?limit=50`, results([conversation])],
    [`${API}/conversations/cnv_yo1kg5q/messages?limit=100&sort_order=asc`, results(messages)],
    [`${API}/conversations/cnv_yo1kg5q/comments`, { json: { _links: {}, _results: [comment] } }],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(frontSource, credential, bring, tool);

describe("the Front source", () => {
  test("Check follows the next page of teammates", async () => {
    const url = `${API}/teammates`;
    const map = routes()
      .set(url, results([ada], `${COMPANY}/teammates?page_token=two`))
      .set(`${url}?page_token=two`, results([{ ...ada, id: "next" }]));
    const http = await sourceHttp(frontSource, credential, fakeTool(map).transport);
    const { teammates } = await frontSource.check(credential, http);
    expect(teammates).toHaveLength(2);
    expect(teammates.at(-1)?.sourceId).toBe("next");
  });

  test("Check reads teammates, a contact sample with custom handles, and tags, with the token", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(frontSource, credential, tool.transport);
    expect(await frontSource.check(credential, http)).toEqual({
      counts: { contacts: null, conversations: null, labels: 1, savedReplies: null },
      sampleAppUserIds: ["user-70"],
      teammates: [{ sourceId: "tea_6r55a", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    for (const request of tool.seen)
      expect(request.headers).toEqual({ authorization: "Bearer front-token" });
  });

  test("a refused token is refused", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/teammates`,
          {
            status: 401,
            json: { _error: { status: 401, title: "Unauthenticated", message: "Bad token" } },
          },
        ],
      ]),
    );
    const http = await sourceHttp(frontSource, credential, tool.transport);
    const refused = frontSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("answered 401");
  });

  test("tags, templates, contacts on the company host's next links, then conversations, messages and comments", async () => {
    const { items, seen } = await readAll(["labels", "savedReplies", "contacts", "conversations"]);
    expect(seen).toEqual([
      `${API}/tags?limit=100`,
      `${API}/message_templates`,
      `${API}/contacts?limit=100`,
      `${API}/contacts?limit=100&page_token=abc`,
      `${API}/conversations?limit=50`,
      `${API}/conversations/cnv_yo1kg5q/messages?limit=100&sort_order=asc`,
      `${API}/conversations/cnv_yo1kg5q/comments`,
    ]);
    expect(items.filter((item) => item.kind === "savedReply")).toEqual([
      { kind: "savedReply", shortcut: "refund-policy", text: "Our refund policy\nis 30 days." },
    ]);
    expect(items.filter((item) => item.kind === "contact").slice(0, 2)).toEqual([
      {
        kind: "contact",
        sourceId: "crd_3cgz4ge",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: "user-70",
        attributes: {},
        createdAt: null,
      },
      {
        kind: "contact",
        sourceId: "crd_2",
        email: null,
        name: null,
        appUserId: null,
        attributes: {},
        createdAt: null,
      },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "cnv_yo1kg5q",
      contactSourceId: "crd_3cgz4ge",
      participantSourceIds: [],
      subject: "Refund",
      labels: ["billing"],
      startedAt: new Date(1_700_000_000_123),
      endedAt: new Date(1_700_000_900_000),
    });
  });

  test("authors map to sides, comments become notes, files move to the API host, and HTML is kept", async () => {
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
      [
        "msg_1",
        "visitor",
        null,
        "Jo Doe",
        false,
        { html: "<div>Hello, I want a <b>refund</b></div>" },
      ],
      ["msg_2", "teammate", "tea_6r55a", "Ada Lovelace", false, { html: "<p>Sure, done.</p>" }],
      ["msg_3", "bot", null, "Auto-reply", false, { html: "<p>We got your message.</p>" }],
      [
        "com_1ywg3f2",
        "teammate",
        "tea_6r55a",
        "Ada Lovelace",
        true,
        { text: "Refunded in Stripe" },
      ],
    ]);
    expect(messagesOf(items)[0]?.files).toEqual([
      { sourceId: "msg_1/fil_3q8a7mby", name: "receipt.pdf", url: `${API}/download/fil_3q8a7mby` },
    ]);
  });

  test("a long thread comes in pages of at most 100 messages", async () => {
    const long = Array.from({ length: 150 }, (_, index) =>
      message(`msg_l${index}`, { body: `m${index}`, created_at: 1_700_000_000 + index }),
    );
    const comments = Array.from({ length: 120 }, (_, index) => ({
      ...comment,
      id: `com_${index}`,
      posted_at: 1_700_001_000 + index,
    }));
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          `${API}/conversations/cnv_yo1kg5q/messages?limit=100&sort_order=asc`,
          results(
            long.slice(0, 100),
            `${COMPANY}/conversations/cnv_yo1kg5q/messages?limit=100&sort_order=asc&page_token=p2`,
          ),
        ],
        [
          `${API}/conversations/cnv_yo1kg5q/messages?limit=100&sort_order=asc&page_token=p2`,
          results(long.slice(100)),
        ],
        [`${API}/conversations/cnv_yo1kg5q/comments`, { json: { _results: comments } }],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    expect(messagesOf(items)).toHaveLength(270);
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(270);
    for (const one of pages) expect(messagesOf(one).length).toBeLessThanOrEqual(100);
  });

  test("a 429 with Retry-After asks the worker to wait", async () => {
    const tool = fakeTool(new Map([[`${API}/tags?limit=100`, { status: 429, retryAfter: "44" }]]));
    await expect(readAll(["labels"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
