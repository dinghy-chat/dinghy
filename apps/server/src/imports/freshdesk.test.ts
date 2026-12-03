import { describe, expect, test } from "vitest";
import { fakeTool, type ToolAnswer } from "../../test/import-tool.ts";
import { freshdeskSource } from "./freshdesk.ts";
import { createImportHttp } from "./http.ts";
import { type Imported, RetryLater, SourceError } from "./source.ts";
import type { ImportKind, SourceCursor } from "./types.ts";

const API = "https://acme.freshdesk.com/api/v2";
const credential = freshdeskSource.credential.parse({
  domain: "acme.freshdesk.com",
  apiKey: "abcdefghij1234567890",
});

const ok = (json: unknown): ToolAnswer => ({ json });

const agent = {
  available: true,
  occasional: false,
  id: 1,
  ticket_scope: 1,
  created_at: "2015-08-18T16:18:05Z",
  updated_at: "2015-08-18T16:18:05Z",
  type: "support_agent",
  contact: {
    active: true,
    email: "ada@acme.test",
    language: "en",
    name: "Ada Lovelace",
    time_zone: "Chennai",
  },
};

const rachel = {
  active: false,
  email: "rachel@example.com",
  id: 2,
  contact_type: "contact",
  name: "Rachel",
  unique_external_id: "app-user-7",
  created_at: "2015-08-18T16:18:14Z",
  updated_at: "2015-08-24T09:25:19Z",
  custom_fields: { department: "Admin" },
};

const ticket = (id: number, updatedAt: string) => ({
  cc_emails: [],
  fr_escalated: false,
  spam: false,
  group_id: 2,
  priority: 1,
  requester_id: 2,
  requester: { id: 2, name: "Rachel", email: "rachel@example.com", mobile: null, phone: null },
  responder_id: 1,
  source: 2,
  status: 5,
  subject: "Please help",
  id,
  type: "Lead",
  tags: ["billing"],
  created_at: "2015-08-17T12:02:50Z",
  updated_at: updatedAt,
  custom_fields: { category: "Default" },
});

const attachment = (id: number, name: string) => ({
  id,
  content_type: "text/plain",
  size: 98,
  name,
  attachment_url: `https://cdn.freshdesk.com/data/helpdesk/attachments/production/${id}/original/${name}`,
  created_at: "2015-08-17T12:02:50Z",
  updated_at: "2015-08-17T12:02:50Z",
});

const conversation = (fields: Record<string, unknown>) => ({
  body_text: "",
  body: "",
  id: 3,
  incoming: false,
  private: false,
  user_id: 1,
  support_email: null,
  source: 0,
  ticket_id: 18,
  created_at: "2015-08-24T11:59:05Z",
  updated_at: "2015-08-24T11:59:05Z",
  from_email: "ada@acme.test",
  to_emails: [],
  attachments: [],
  ...fields,
});

const ticketsUrl = (since: string, page: number) =>
  `${API}/tickets?updated_since=${encodeURIComponent(since)}&order_by=updated_at&order_type=asc&include=requester&per_page=100&page=${page}`;
const FIRST = "2000-01-01T00:00:00Z";

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${API}/agents?per_page=100`, ok([agent])],
    [`${API}/contacts?per_page=100&page=1`, ok([rachel])],
    [
      `${API}/canned_response_folders`,
      ok([{ id: 1, name: "My folder", personal: false, responses_count: 1 }]),
    ],
    [
      `${API}/canned_response_folders/1/responses`,
      ok([
        {
          id: 1,
          title: "Refund policy!",
          folder_id: 1,
          content: "Refunds take 5 days.",
          content_html: "<div>Refunds take 5 days.</div>",
          attachments: [],
        },
      ]),
    ],
    [ticketsUrl(FIRST, 1), ok([ticket(18, "2015-08-25T00:00:00Z")])],
    [
      `${API}/tickets/18`,
      ok({
        ...ticket(18, "2015-08-25T00:00:00Z"),
        description: "<div>My <b>order</b> never came.</div>",
        description_text: "My order never came.",
        attachments: [attachment(5, "order.txt")],
      }),
    ],
    [
      `${API}/tickets/18/conversations?per_page=100&page=1`,
      ok([
        conversation({ id: 3, body: "<div>Ordered again.</div>", private: true, source: 2 }),
        conversation({
          id: 4,
          body: "<div>Sorry! It ships today.</div>",
          attachments: [attachment(6, "label.txt")],
        }),
        conversation({
          id: 5,
          body: "<div>Thanks</div>",
          incoming: true,
          user_id: 2,
          from_email: "rachel@example.com",
        }),
      ]),
    ],
  ]);

async function readAll(bring: ImportKind[], tool = fakeTool(routes())) {
  const http = createImportHttp({
    api: freshdeskSource.api(credential),
    transport: tool.transport,
  });
  const items: Imported[] = [];
  let cursor: SourceCursor | null = null;
  for (let pages = 0; pages < 400; pages += 1) {
    const page = await freshdeskSource.page({ cursor, credential, bring: new Set(bring), http });
    items.push(...page.items);
    if (page.next === null) return { items, seen: tool.seen.map((one) => one.url) };
    cursor = JSON.parse(JSON.stringify(page.next)) as SourceCursor;
  }
  throw new Error("The import did not end");
}

const messagesOf = (items: Imported[]) =>
  items.flatMap((item) => (item.kind === "message" ? [item] : []));

describe("the Freshdesk source", () => {
  test("Check reads agents, a contact sample and the canned response count, with the key", async () => {
    expect(freshdeskSource.credential.parse(credential)).toEqual({ ...credential, domain: "acme" });
    const tool = fakeTool(routes());
    const http = createImportHttp({
      api: freshdeskSource.api(credential),
      transport: tool.transport,
    });
    expect(await freshdeskSource.check(credential, http)).toEqual({
      counts: { contacts: 1, conversations: null, savedReplies: 1 },
      sampleAppUserIds: ["app-user-7"],
      teammates: [{ sourceId: "1", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    const auth = Buffer.from("abcdefghij1234567890:X").toString("base64");
    expect(tool.seen.every((one) => one.headers.authorization === `Basic ${auth}`)).toBe(true);
  });

  test("a refused key shows Freshdesk's own words", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/agents?per_page=100`,
          {
            status: 401,
            json: {
              code: "invalid_credentials",
              message: "You have to be logged in to perform this action.",
            },
          },
        ],
      ]),
    );
    const http = createImportHttp({
      api: freshdeskSource.api(credential),
      transport: tool.transport,
    });
    const refused = freshdeskSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("answered 401: You have to be logged in");
  });

  test("contacts, canned responses, then tickets with their description and conversations", async () => {
    const { items, seen } = await readAll(["contacts", "savedReplies", "conversations", "labels"]);
    expect(seen).toEqual([
      `${API}/contacts?per_page=100&page=1`,
      `${API}/canned_response_folders`,
      `${API}/canned_response_folders/1/responses`,
      ticketsUrl(FIRST, 1),
      `${API}/tickets/18`,
      `${API}/tickets/18/conversations?per_page=100&page=1`,
    ]);
    expect(items[0]).toEqual({
      kind: "contact",
      sourceId: "2",
      email: "rachel@example.com",
      name: "Rachel",
      appUserId: "app-user-7",
      attributes: {},
      createdAt: new Date("2015-08-18T16:18:14Z"),
    });
    expect(items.filter((item) => item.kind === "savedReply")).toEqual([
      { kind: "savedReply", shortcut: "refund-policy", text: "Refunds take 5 days." },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "18",
      contactSourceId: "2",
      participantSourceIds: [],
      subject: "Please help",
      labels: ["billing"],
      startedAt: new Date("2015-08-17T12:02:50Z"),
      endedAt: new Date("2015-08-25T00:00:00Z"),
    });
    expect(items.filter((item) => item.kind === "label")).toEqual([
      { kind: "label", name: "billing" },
    ]);
  });

  test("the requester writes the description, private entries are notes, and files come as references", async () => {
    const found = messagesOf((await readAll(["conversations"])).items);
    expect(
      found.map((one) => [one.sourceId, one.side, one.teammateSourceId, one.note, one.body]),
    ).toEqual([
      [
        "18/description",
        "visitor",
        null,
        false,
        { html: "<div>My <b>order</b> never came.</div>" },
      ],
      ["18/3", "teammate", "1", true, { html: "<div>Ordered again.</div>" }],
      ["18/4", "teammate", "1", false, { html: "<div>Sorry! It ships today.</div>" }],
      ["18/5", "visitor", null, false, { html: "<div>Thanks</div>" }],
    ]);
    expect(found[0]?.files).toEqual([
      {
        sourceId: "18/description/5",
        name: "order.txt",
        url: "https://cdn.freshdesk.com/data/helpdesk/attachments/production/5/original/order.txt",
      },
    ]);
    expect(found[2]?.files.map((file) => file.sourceId)).toEqual(["18/4/6"]);
  });

  test("a long ticket comes in pages of 100 conversations", async () => {
    const many = Array.from({ length: 150 }, (_, index) =>
      conversation({
        id: 100 + index,
        body: `<p>m${index}</p>`,
        created_at: new Date(Date.UTC(2015, 7, 24, 0, 0, index)).toISOString(),
      }),
    );
    const map = routes();
    map.set(`${API}/tickets/18/conversations?per_page=100&page=1`, ok(many.slice(0, 100)));
    map.set(`${API}/tickets/18/conversations?per_page=100&page=2`, ok(many.slice(100)));
    const { items } = await readAll(["conversations"], fakeTool(map));
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(151);
  });

  test("past 300 pages, the next window starts at the last ticket's update", async () => {
    const full = (page: number) =>
      Array.from({ length: 100 }, (_, index) =>
        ticket(page * 1000 + index, `2020-01-01T00:00:${String(page % 60).padStart(2, "0")}Z`),
      );
    const map = new Map<string, ToolAnswer | (() => ToolAnswer)>();
    for (let page = 1; page <= 300; page += 1) map.set(ticketsUrl(FIRST, page), ok(full(page)));
    const lastUpdate = full(300).at(-1)?.updated_at ?? "";
    map.set(ticketsUrl(lastUpdate, 1), ok([ticket(9, "2021-01-01T00:00:00Z")]));
    const { items, seen } = await readAll(["labels"], fakeTool(map));
    expect(seen.at(-2)).toBe(ticketsUrl(FIRST, 300));
    expect(seen.at(-1)).toBe(ticketsUrl(lastUpdate, 1));
    expect(items.every((item) => item.kind === "label")).toBe(true);
  });

  test("a 429 asks the worker to wait as long as Freshdesk says", async () => {
    const tool = fakeTool(
      new Map([[`${API}/contacts?per_page=100&page=1`, { status: 429, retryAfter: "34" }]]),
    );
    await expect(readAll(["contacts"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
