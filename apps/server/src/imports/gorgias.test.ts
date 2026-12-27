import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { gorgiasSource } from "./gorgias.ts";
import { sourceHttp } from "./http.ts";
import { SourceError, UNKNOWN } from "./source.ts";
import { expectRetryAfter } from "./test-answers.ts";
import type { ImportKind } from "./types.ts";

const API = "https://acme.gorgias.com/api";
const credential = gorgiasSource.credential.parse({
  domain: "https://acme.gorgias.com/api/",
  email: "ada@acme.test",
  apiKey: "a-gorgias-key",
});

/** Gorgias's list envelope. */
const page = (data: unknown[], next: string | null = null): ToolAnswer => ({
  json: { object: "list", data, meta: { prev_cursor: null, next_cursor: next } },
});

const ada = {
  id: 93,
  email: "ada@acme.test",
  name: "Ada Lovelace",
  firstname: "Ada",
  lastname: "Lovelace",
  role: { name: "admin" },
  active: true,
};
const aiAgent = {
  id: 94,
  email: "bot@gorgias.com",
  name: "AI Agent",
  firstname: "AI",
  lastname: "Agent",
  role: { name: "bot" },
  active: true,
};

const customer = {
  id: 3924,
  created_datetime: "2019-04-13T03:27:56.973873",
  email: "jo@example.com",
  external_id: "app-user-3",
  firstname: "Jo",
  lastname: "Doe",
  language: "en",
  name: "Jo Doe",
  timezone: "UTC",
};

const ticket = {
  id: 12,
  uri: "/api/tickets/12/",
  channel: "chat",
  via: "chat",
  from_agent: false,
  status: "closed",
  customer: {
    id: 3924,
    email: "jo@example.com",
    name: "Jo Doe",
    firstname: "Jo",
    lastname: "Doe",
    meta: {},
  },
  subject: "Where is my order?",
  tags: [{ id: 1, name: "shipping", decoration: { color: "#fff" } }],
  messages_count: 4,
  created_datetime: "2024-01-02T09:00:00",
  closed_datetime: "2024-01-02T10:00:00",
  updated_datetime: "2024-01-02T10:00:00",
};

const message = (fields: Record<string, unknown>) => ({
  uri: "/api/tickets/12/messages/1/",
  ticket_id: 12,
  channel: "chat",
  via: "chat",
  public: true,
  rule_id: null,
  sender: { id: 3924, email: "jo@example.com", name: "Jo Doe" },
  receiver: null,
  subject: null,
  body_text: null,
  body_html: null,
  stripped_html: null,
  attachments: [],
  created_datetime: "2024-01-02T09:00:00",
  ...fields,
});

const messages = page([
  message({
    id: 1,
    from_agent: false,
    body_text: "Where is my order?",
    body_html: "<p>Where is my <b>order</b>?</p>",
    stripped_html: "<p>Where is my <b>order</b>?</p>",
  }),
  message({
    id: 2,
    from_agent: true,
    via: "rule",
    rule_id: 7,
    sender: aiAgent,
    body_html: "<p>We got your message.</p>",
    created_datetime: "2024-01-02T09:00:05",
  }),
  message({
    id: 3,
    from_agent: true,
    channel: "internal-note",
    via: "helpdesk",
    public: false,
    sender: ada,
    body_text: "Lost by the carrier",
    created_datetime: "2024-01-02T09:01:00",
  }),
  message({
    id: 4,
    from_agent: true,
    via: "helpdesk",
    sender: ada,
    body_html: "<p>A new one ships today.</p>",
    created_datetime: "2024-01-02T09:02:00",
    attachments: [
      {
        url: "https://uploads.gorgias.io/acme/label.pdf",
        name: "label.pdf",
        size: 1200,
        content_type: "application/pdf",
        public: true,
      },
    ],
  }),
  message({
    id: 5,
    from_agent: true,
    via: "helpdesk",
    sender: aiAgent,
    body_text: "Anything else?",
    created_datetime: "2024-01-02T09:03:00",
  }),
]);

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${API}/users?limit=100`, { json: [ada, aiAgent] }],
    [`${API}/users?roles=bot&limit=100`, { json: [aiAgent] }],
    [`${API}/customers?limit=100&order_by=created_datetime:asc`, page([customer])],
    [
      `${API}/tags?limit=100&order_by=usage:desc,name:desc`,
      page([{ id: 1, name: "shipping", usage: 12 }]),
    ],
    [
      `${API}/macros?limit=100`,
      page([
        {
          id: 23453,
          name: "Order status inquiry",
          actions: [
            {
              name: "setResponseText",
              title: "Add response text",
              type: "user",
              arguments: {
                body_text: "Hi {{ticket.customer.firstname}},\nYour order ships soon.",
                body_html: "<div>Hi</div>",
              },
            },
          ],
        },
        {
          id: 23454,
          name: "Close",
          actions: [
            {
              name: "setStatus",
              title: "Set status",
              type: "system",
              arguments: { status: "closed" },
            },
          ],
        },
      ]),
    ],
    [`${API}/tickets?limit=100&order_by=created_datetime:asc`, page([ticket])],
    [`${API}/messages?ticket_id=12&limit=100&order_by=created_datetime:asc`, messages],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(gorgiasSource, credential, bring, tool);

describe("the Gorgias source", () => {
  test("Check follows the next page of teammates", async () => {
    const url = `${API}/users?limit=100`;
    const map = routes()
      .set(url, page([ada], "two="))
      .set(`${url}&cursor=two%3D`, page([{ ...ada, id: 2 }]));
    const http = await sourceHttp(gorgiasSource, credential, fakeTool(map).transport);
    const { teammates } = await gorgiasSource.check(credential, http);
    expect(teammates).toHaveLength(2);
    expect(teammates.at(-1)?.sourceId).toBe("2");
  });

  test("Check reads the users without bots and a customer sample, with the email and key", async () => {
    expect(gorgiasSource.credential.parse(credential)).toEqual({ ...credential, domain: "acme" });
    const tool = fakeTool(routes());
    const http = await sourceHttp(gorgiasSource, credential, tool.transport);
    expect(await gorgiasSource.check(credential, http)).toEqual({
      counts: { contacts: 1, conversations: null },
      sampleAppUserIds: ["app-user-3"],
      teammates: [{ sourceId: "93", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    const auth = Buffer.from("ada@acme.test:a-gorgias-key").toString("base64");
    expect(tool.seen.every((one) => one.headers.authorization === `Basic ${auth}`)).toBe(true);
  });

  test("a refused key shows Gorgias's own words", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/users?limit=100`,
          { status: 401, json: { error: { msg: "Unauthorized" }, message: "Invalid credentials" } },
        ],
      ]),
    );
    const http = await sourceHttp(gorgiasSource, credential, tool.transport);
    const refused = gorgiasSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("acme.gorgias.com answered 401: Invalid credentials");
  });

  test("customers, tags, macros, then tickets and their messages, with times in UTC", async () => {
    const { items, seen } = await readAll(["contacts", "labels", "savedReplies", "conversations"]);
    expect(seen).toEqual([
      `${API}/customers?limit=100&order_by=created_datetime:asc`,
      `${API}/tags?limit=100&order_by=usage:desc,name:desc`,
      `${API}/macros?limit=100`,
      `${API}/users?roles=bot&limit=100`,
      `${API}/tickets?limit=100&order_by=created_datetime:asc`,
      `${API}/messages?ticket_id=12&limit=100&order_by=created_datetime:asc`,
    ]);
    expect(items.filter((one) => one.kind === "contact").map((one) => one.appUserId)).toEqual([
      "app-user-3",
      UNKNOWN,
    ]);
    expect(items[0]).toEqual({
      kind: "contact",
      sourceId: "3924",
      email: "jo@example.com",
      name: "Jo Doe",
      appUserId: "app-user-3",
      attributes: {},
      createdAt: new Date("2019-04-13T03:27:56.973Z"),
    });
    expect(items.filter((item) => item.kind === "label")).toEqual([
      { kind: "label", name: "shipping" },
    ]);
    expect(items.filter((item) => item.kind === "savedReply")).toEqual([
      {
        kind: "savedReply",
        shortcut: "order-status-inquiry",
        text: "Hi {{ticket.customer.firstname}},\nYour order ships soon.",
      },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "12",
      contactSourceId: "3924",
      participantSourceIds: [],
      subject: "Where is my order?",
      labels: ["shipping"],
      startedAt: new Date("2024-01-02T09:00:00Z"),
      endedAt: new Date("2024-01-02T10:00:00Z"),
    });
  });

  test("customers, rules and the AI Agent, teammates and notes map to sides, and files come as references", async () => {
    const url = `${API}/users?roles=bot&limit=100`;
    const map = routes()
      .set(url, page([{ id: 1 }], "two="))
      .set(`${url}&cursor=two%3D`, page([aiAgent]));
    const found = messagesOf((await readAll(["conversations"], fakeTool(map))).items);
    expect(
      found.map((one) => [one.sourceId, one.side, one.teammateSourceId, one.note, one.body]),
    ).toEqual([
      ["12/1", "visitor", null, false, { html: "<p>Where is my <b>order</b>?</p>" }],
      ["12/2", "bot", null, false, { html: "<p>We got your message.</p>" }],
      ["12/3", "teammate", "93", true, { text: "Lost by the carrier" }],
      ["12/4", "teammate", "93", false, { html: "<p>A new one ships today.</p>" }],
      ["12/5", "bot", null, false, { text: "Anything else?" }],
    ]);
    expect(found[3]?.files).toEqual([
      { sourceId: "12/4/0", name: "label.pdf", url: "https://uploads.gorgias.io/acme/label.pdf" },
    ]);
  });

  test("a long ticket comes in pages of 100 messages by cursor, and tickets go on by cursor", async () => {
    const many = Array.from({ length: 150 }, (_, index) =>
      message({
        id: 100 + index,
        from_agent: false,
        body_text: `m${index}`,
        created_datetime: `2024-01-02T09:00:${String(index % 60).padStart(2, "0")}`,
      }),
    );
    const map = routes();
    const messagesUrl = `${API}/messages?ticket_id=12&limit=100&order_by=created_datetime:asc`;
    map.set(
      `${API}/tickets?limit=100&order_by=created_datetime:asc`,
      page([ticket], "dGlja2V0cw=="),
    );
    map.set(
      `${API}/tickets?limit=100&order_by=created_datetime:asc&cursor=dGlja2V0cw%3D%3D`,
      page([]),
    );
    map.set(messagesUrl, page(many.slice(0, 100), "bTI="));
    map.set(`${messagesUrl}&cursor=bTI%3D`, page(many.slice(100)));
    const { items, pages, seen } = await readAll(["conversations"], fakeTool(map));
    expect(pages.map((page) => messagesOf(page).length).filter(Boolean)).toEqual([100, 50]);
    expect(messagesOf(items)).toHaveLength(150);
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(150);
    expect(seen.at(-1)).toBe(
      `${API}/tickets?limit=100&order_by=created_datetime:asc&cursor=dGlja2V0cw%3D%3D`,
    );
  });

  test("a 429 asks the worker to wait as long as Gorgias says", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/customers?limit=100&order_by=created_datetime:asc`,
          { status: 429, retryAfter: "20" },
        ],
      ]),
    );
    await expectRetryAfter(20, () => readAll(["contacts"], tool));
  });
});
