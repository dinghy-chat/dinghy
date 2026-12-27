import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { sourceHttp } from "./http.ts";
import { papercupsSource } from "./papercups.ts";
import { RetryLater, UNKNOWN } from "./source.ts";
import { ok } from "./test-answers.ts";
import type { ImportKind } from "./types.ts";

const BASE = "https://help.acme.test/api/v1";
const credential = papercupsSource.credential.parse({
  instanceUrl: "https://help.acme.test/",
  apiKey: "SFMyNTY.papercups-key",
});
const customersPage = (page: number) => `${BASE}/customers?page=${page}&page_size=100`;

const user = {
  id: 1,
  object: "user",
  email: "ada@acme.test",
  created_at: "2022-01-01T00:00:00",
  disabled_at: null,
  archived_at: null,
  full_name: "Ada Lovelace",
  display_name: "Ada",
  profile_photo_url: null,
  role: "admin",
};

const customer = {
  id: "cus-1",
  object: "customer",
  name: "Jo Doe",
  email: "jo@example.com",
  created_at: "2022-05-01T10:00:00",
  updated_at: "2022-05-01T10:00:00",
  first_seen: "2022-05-01",
  last_seen_at: "2022-06-01T10:00:00",
  phone: "+33600000000",
  external_id: "user-42",
  profile_photo_url: null,
  company_id: null,
  host: "acme.test",
  pathname: "/pricing",
  current_url: "https://acme.test/pricing",
  browser: "Firefox",
  os: "Linux",
  ip: "203.0.113.4",
  metadata: {},
  time_zone: "Europe/Paris",
  title: null,
};

const message = (id: string, fields: Record<string, unknown>) => ({
  id,
  object: "message",
  body: "",
  type: "reply",
  content_type: "text",
  private: false,
  source: "chat",
  created_at: "2022-06-01T09:00:00",
  sent_at: null,
  seen_at: null,
  customer_id: null,
  conversation_id: "conv-1",
  account_id: "acc-1",
  user_id: null,
  metadata: null,
  user: null,
  customer: null,
  attachments: [],
  ...fields,
});

const conversation = (id: string, messages: unknown[]) => ({
  id,
  object: "conversation",
  source: "chat",
  created_at: "2022-06-01T08:59:00",
  closed_at: "2022-06-01T10:00:00",
  last_activity_at: "2022-06-01T10:00:00",
  status: "closed",
  read: true,
  priority: "not_priority",
  subject: null,
  account_id: "acc-1",
  customer_id: "cus-1",
  assignee_id: 1,
  inbox_id: "inbox-1",
  metadata: {},
  customer,
  messages,
  tags: [{ id: "tag-1", object: "tag", name: "billing" }],
  mentions: [],
});

const thread = [
  message("msg-2", {
    body: "Sure, **done**.",
    created_at: "2022-06-01T09:01:00",
    user_id: 1,
    user,
  }),
  message("msg-1", {
    body: "Hello, I want a refund",
    customer_id: "cus-1",
    customer: { id: "cus-1", name: "Jo Doe" },
  }),
  message("msg-3", {
    body: "Refunded in Stripe",
    type: "note",
    private: true,
    created_at: "2022-06-01T09:02:00",
    user_id: 1,
    user,
  }),
  message("msg-4", {
    body: "",
    created_at: "2022-06-01T09:03:00",
    customer_id: "cus-1",
    attachments: [
      {
        id: "file-1",
        object: "file",
        file_url: "https://papercups-files.s3.amazonaws.com/receipt.pdf",
        content_type: "application/pdf",
        filename: "receipt.pdf",
      },
    ],
  }),
  message("msg-5", { body: "Rate us!", type: "bot", created_at: "2022-06-01T09:04:00" }),
];

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${BASE}/users`, ok({ data: [user] })],
    [
      customersPage(1),
      ok({ data: [customer], page_number: 1, page_size: 100, total_pages: 1, total_entries: 1 }),
    ],
    [
      customersPage(2),
      ok({ data: [], page_number: 2, page_size: 100, total_pages: 1, total_entries: 1 }),
    ],
    [`${BASE}/tags`, ok({ data: [{ id: "tag-1", object: "tag", name: "billing" }] })],
    [
      `${BASE}/conversations?limit=50`,
      ok({ data: [{ id: "conv-1" }], next: "g3QAAAAB", previous: null, limit: 50, total: 2 }),
    ],
    [
      `${BASE}/conversations?limit=50&after=g3QAAAAB`,
      ok({ data: [{ id: "conv-2" }], next: null, previous: "g3QAAAAA", limit: 50, total: 2 }),
    ],
    [`${BASE}/conversations/conv-1`, ok({ data: conversation("conv-1", thread) })],
    [`${BASE}/conversations/conv-2`, ok({ data: conversation("conv-2", []) })],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(papercupsSource, credential, bring, tool);

describe("the Papercups source", () => {
  test("the instance URL must be https", () => {
    expect(credential.instanceUrl).toBe("https://help.acme.test");
    expect(
      papercupsSource.credential.safeParse({ instanceUrl: "http://help.acme.test", apiKey: "k" })
        .success,
    ).toBe(false);
  });

  test("Check reads users and customers, with the bearer key", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(papercupsSource, credential, tool.transport);
    expect(await papercupsSource.check(credential, http)).toEqual({
      counts: { contacts: 1, conversations: null },
      sampleAppUserIds: ["user-42"],
      teammates: [{ sourceId: "1", name: "Ada", email: "ada@acme.test" }],
    });
    for (const request of tool.seen) {
      expect(request.headers).toEqual({ authorization: "Bearer SFMyNTY.papercups-key" });
    }
  });

  test("tags, customers, then each conversation after the list's cursor", async () => {
    const { items, seen } = await readAll(["contacts", "conversations", "labels"]);
    expect(seen).toEqual([
      `${BASE}/tags`,
      customersPage(1),
      customersPage(2),
      `${BASE}/conversations?limit=50`,
      `${BASE}/conversations/conv-1`,
      `${BASE}/conversations?limit=50&after=g3QAAAAB`,
      `${BASE}/conversations/conv-2`,
    ]);
    expect(items.slice(0, 2)).toEqual([
      { kind: "label", name: "billing" },
      {
        kind: "contact",
        sourceId: "cus-1",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: "user-42",
        attributes: { phone: "+33600000000" },
        createdAt: new Date("2022-05-01T10:00:00Z"),
      },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "conv-1",
      contactSourceId: "cus-1",
      participantSourceIds: [],
      subject: null,
      labels: ["billing"],
      startedAt: new Date("2022-06-01T08:59:00Z"),
      endedAt: new Date("2022-06-01T10:00:00Z"),
    });
  });

  test("customers, users and bots map to sides, notes stay notes, and files come as references", async () => {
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
      ["msg-1", "visitor", null, "Jo Doe", false, { text: "Hello, I want a refund" }],
      ["msg-2", "teammate", "1", "Ada", false, { text: "Sure, **done**." }],
      ["msg-3", "teammate", "1", "Ada", true, { text: "Refunded in Stripe" }],
      ["msg-4", "visitor", null, null, false, { text: "" }],
      ["msg-5", "bot", null, null, false, { text: "Rate us!" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId === "msg-4")?.files).toEqual([
      {
        sourceId: "file-1",
        name: "receipt.pdf",
        url: "https://papercups-files.s3.amazonaws.com/receipt.pdf",
      },
    ]);
    expect(items.some((item) => item.kind === "label")).toBe(false);
  });

  test("omitted external IDs differ from explicit clears", async () => {
    const map = routes();
    map.set(
      `${BASE}/conversations/conv-1`,
      ok({ data: { ...conversation("conv-1", thread), customer: { id: customer.id } } }),
    );
    map.set(
      `${BASE}/conversations/conv-2`,
      ok({
        data: { ...conversation("conv-2", []), customer: { id: customer.id, external_id: null } },
      }),
    );
    const { items } = await readAll(["contacts", "conversations"], fakeTool(map));
    expect(items.filter((item) => item.kind === "contact").map((one) => one.appUserId)).toEqual([
      "user-42",
      UNKNOWN,
      null,
    ]);
  });

  test("a long thread is split into pages of at most 100 messages", async () => {
    const long = Array.from({ length: 230 }, (_, index) =>
      message(`m${index}`, {
        body: `m${index}`,
        customer_id: "cus-1",
        created_at: new Date(Date.UTC(2022, 5, 1, 0, 0, index)).toISOString().slice(0, 19),
      }),
    );
    const tool = fakeTool(
      new Map<string, ToolAnswer>([
        [`${BASE}/conversations?limit=50`, ok({ data: [{ id: "conv-1" }], next: null })],
        [`${BASE}/conversations/conv-1`, ok({ data: conversation("conv-1", long) })],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    for (const page of pages) expect(messagesOf(page).length).toBeLessThanOrEqual(100);
    const ids = messagesOf(items).map((one) => one.sourceId);
    expect(ids).toEqual(long.map((one) => one.id));
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(new Map([[`${BASE}/tags`, { status: 429, retryAfter: "5" }]]));
    await expect(readAll(["labels"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
