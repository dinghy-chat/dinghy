import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { crispSource } from "./crisp.ts";
import { sourceHttp } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";
import type { ImportKind } from "./types.ts";

const WEBSITE = "8c842203-7ed8-4e29-a608-7cf78a7d2fcc";
const SITE = `https://api.crisp.chat/v1/website/${WEBSITE}`;
const credential = { websiteId: WEBSITE, identifier: "e47d1b5a-ident", key: "a-crisp-key" };

/** Crisp wraps every answer this way. */
const ok = (data: unknown): ToolAnswer => ({ json: { error: false, reason: "listed", data } });

const operators = ok([
  {
    type: "sigle",
    details: {
      user_id: "op-ada",
      email: "ada@acme.test",
      avatar: null,
      first_name: "Ada",
      last_name: "Lovelace",
      role: "owner",
      title: null,
      availability: "online",
      has_token: false,
    },
  },
]);

const profiles = ok([
  {
    people_id: "p-1",
    email: "jo@example.com",
    person: { nickname: "Jo Doe", geolocation: { country: "FR" } },
    company: { name: "Jo Ltd" },
    segments: ["vip"],
    active: 1_700_000_000_000,
    created_at: 1_690_000_000_000,
    updated_at: 1_700_000_000_000,
  },
]);

const conversation = {
  session_id: "session_aa",
  website_id: WEBSITE,
  people_id: "p-1",
  state: "resolved",
  is_verified: false,
  is_blocked: false,
  availability: "offline",
  active: { now: false, last: 1_700_000_100_000 },
  last_message: "Thanks!",
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_200_000,
  meta: {
    nickname: "Jo Doe",
    email: "jo@example.com",
    phone: null,
    subject: "Refund",
    ip: "203.0.113.4",
    data: {},
    avatar: null,
    device: {},
    segments: ["vip", "billing"],
  },
};

const message = (fields: Record<string, unknown>) => ({
  session_id: "session_aa",
  website_id: WEBSITE,
  type: "text",
  from: "user",
  origin: "chat",
  content: "",
  preview: [],
  mentions: [],
  read: "chat",
  delivered: "chat",
  stamped: true,
  timestamp: 0,
  fingerprint: 0,
  user: { type: "participant", nickname: "Jo Doe", user_id: "session_aa", avatar: null },
  ...fields,
});

const ada = { type: "website", nickname: "Ada", user_id: "op-ada", avatar: null };
const messages = ok([
  message({ content: "Hello, I want a refund", timestamp: 1_700_000_001_000, fingerprint: 11 }),
  message({
    from: "operator",
    content: "Sure, done.",
    timestamp: 1_700_000_002_000,
    fingerprint: 12,
    user: ada,
  }),
  message({
    type: "note",
    from: "operator",
    content: "Refunded in Stripe",
    timestamp: 1_700_000_003_000,
    fingerprint: 13,
    user: ada,
  }),
  message({
    type: "file",
    content: {
      name: "receipt.pdf",
      url: "https://storage.crisp.chat/users/upload/session/abc/receipt.pdf",
      type: "application/pdf",
    },
    timestamp: 1_700_000_004_000,
    fingerprint: 14,
  }),
  message({
    from: "operator",
    origin: "urn:crisp.im:bot:0",
    content: "Rate us!",
    timestamp: 1_700_000_005_000,
    fingerprint: 15,
    user: { type: "website", nickname: "Bot", user_id: "bot", avatar: null },
  }),
  message({
    type: "event",
    from: "operator",
    content: { namespace: "state:resolved" },
    timestamp: 1_700_000_006_000,
    fingerprint: 16,
  }),
]);

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${SITE}/operators/list`, operators],
    [`${SITE}/people/stats`, ok({ total: 1 })],
    [`${SITE}/people/profiles/1?per_page=50`, profiles],
    [`${SITE}/people/profiles/2?per_page=50`, ok([])],
    [`${SITE}/conversations/1?per_page=20`, ok([conversation])],
    [`${SITE}/conversation/session_aa/messages`, messages],
    [`${SITE}/conversation/session_aa/messages?timestamp_before=1700000001000`, ok([])],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(crispSource, credential, bring, tool);

describe("the Crisp source", () => {
  test("Check reads the operators, the people count and a sample, with the website tier", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(crispSource, credential, tool.transport);
    const preview = await crispSource.check(crispSource.credential.parse(credential), http);
    expect(preview).toEqual({
      counts: { contacts: 1, conversations: 1, labels: 2 },
      sampleAppUserIds: [],
      teammates: [{ sourceId: "op-ada", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    const auth = Buffer.from("e47d1b5a-ident:a-crisp-key").toString("base64");
    for (const request of tool.seen) {
      expect(request.headers).toEqual({
        authorization: `Basic ${auth}`,
        "x-crisp-tier": "website",
      });
    }
  });

  test("a full sample cannot give label totals", async () => {
    const tool = fakeTool(
      routes().set(
        `${SITE}/conversations/1?per_page=20`,
        ok(Array(20).fill({ ...conversation, meta: {} })),
      ),
    );
    const http = await sourceHttp(crispSource, credential, tool.transport);
    expect((await crispSource.check(credential, http)).counts).toEqual({
      contacts: 1,
      conversations: null,
      labels: null,
    });
  });

  test("a refused key shows Crisp's own reason", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${SITE}/operators/list`,
          { status: 401, json: { error: true, reason: "invalid_session", data: {} } },
        ],
      ]),
    );
    const http = await sourceHttp(crispSource, credential, tool.transport);
    const refused = crispSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("api.crisp.chat answered 401: invalid_session");
  });

  test("people, then conversations, then each one's messages paged back with timestamp_before", async () => {
    const { items, seen } = await readAll(["contacts", "conversations", "labels"]);
    expect(seen).toEqual([
      `${SITE}/people/profiles/1?per_page=50`,
      `${SITE}/people/profiles/2?per_page=50`,
      `${SITE}/conversations/1?per_page=20`,
      `${SITE}/conversation/session_aa/messages`,
      `${SITE}/conversation/session_aa/messages?timestamp_before=1700000001000`,
    ]);
    expect(items.filter((item) => item.kind === "contact")).toEqual([
      {
        kind: "contact",
        sourceId: "people:p-1",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: null,
        attributes: { company: "Jo Ltd" },
        createdAt: new Date(1_690_000_000_000),
      },
      expect.objectContaining({ sourceId: "people:p-1", email: "jo@example.com" }),
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "session_aa",
      contactSourceId: "people:p-1",
      participantSourceIds: [],
      subject: "Refund",
      labels: ["vip", "billing"],
      startedAt: new Date(1_700_000_000_000),
      endedAt: new Date(1_700_000_200_000),
    });
    expect(items.filter((item) => item.kind === "label")).toEqual([
      { kind: "label", name: "vip" },
      { kind: "label", name: "billing" },
    ]);
  });

  test("authors map to sides, notes stay notes, files come as references, and events stay out", async () => {
    const { items } = await readAll(["conversations"]);
    const found = messagesOf(items);
    expect(
      found.map((one) => [one.sourceId, one.side, one.teammateSourceId, one.note, one.body]),
    ).toEqual([
      ["session_aa/15", "bot", null, false, { text: "Rate us!" }],
      ["session_aa/14", "visitor", null, false, { text: "" }],
      ["session_aa/13", "teammate", "op-ada", true, { text: "Refunded in Stripe" }],
      ["session_aa/12", "teammate", "op-ada", false, { text: "Sure, done." }],
      ["session_aa/11", "visitor", null, false, { text: "Hello, I want a refund" }],
    ]);
    expect(found.find((one) => one.sourceId === "session_aa/14")?.files).toEqual([
      {
        sourceId: "session_aa/14/file",
        name: "receipt.pdf",
        url: "https://storage.crisp.chat/users/upload/session/abc/receipt.pdf",
      },
    ]);
    expect(items.some((item) => item.kind === "label")).toBe(false);
    expect(items.some((item) => item.kind === "contact" && item.attributes.company)).toBe(false);
  });

  test("a message Crisp's Free plan hid, sent as x's, stays out and clears an earlier copy", async () => {
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          `${SITE}/conversation/session_aa/messages`,
          ok([
            message({ content: "xxxxx x xxxx xxx", timestamp: 1_700_000_001_000, fingerprint: 11 }),
            message({ content: "Thanks, xx works", timestamp: 1_700_000_002_000, fingerprint: 12 }),
          ]),
        ],
      ]),
    );
    const { items } = await readAll(["conversations"], tool);
    expect(items.filter((item) => item.kind === "removedMessage")).toEqual([
      { kind: "removedMessage", sourceId: "session_aa/11" },
    ]);
    expect(items.filter((item) => item.kind === "message").map((item) => item.sourceId)).toEqual([
      "session_aa/12",
    ]);
    expect(items.filter((item) => item.kind === "skipped")).toEqual([
      { kind: "skipped", name: "Messages older than 30 days", reason: "hidden_by_tool" },
    ]);
  });

  test("short recent replies stay visible and timestamps can span worker pages", async () => {
    const timestamp = Date.now();
    const tied = Array.from({ length: 201 }, (_, fingerprint) =>
      message({ timestamp, fingerprint, content: fingerprint % 2 ? "x" : "xx" }),
    );
    const url = `${SITE}/conversation/session_aa/messages`;
    const tool = fakeTool(
      routes().set(url, ok(tied)).set(`${url}?timestamp_before=${timestamp}`, ok([])),
    );
    const { pages, items } = await readAll(["conversations"], tool);
    expect(pages.map((page) => messagesOf(page).length)).toEqual([0, 100, 100, 1, 0]);
    expect(messagesOf(items).map((item) => item.sourceId)).toEqual(
      tied.map((_, index) => `session_aa/${200 - index}`),
    );
  });

  test("a long thread comes in pages of at most 100 messages, each read before the last", async () => {
    const long = Array.from({ length: 150 }, (_, index) =>
      message({ content: `m${index}`, timestamp: 1_000 + index, fingerprint: index }),
    );
    const tool = fakeTool(
      new Map([
        [`${SITE}/conversations/1?per_page=20`, ok([conversation])],
        [`${SITE}/conversation/session_aa/messages`, ok(long)],
        [`${SITE}/conversation/session_aa/messages?timestamp_before=1050`, ok(long.slice(0, 50))],
        [`${SITE}/conversation/session_aa/messages?timestamp_before=1000`, ok([])],
      ]),
    );
    const { items, pages, seen } = await readAll(["conversations"], tool);
    expect(pages.map((page) => messagesOf(page).length)).toEqual([0, 100, 50, 0]);
    const positions = items.flatMap((item) => (item.kind === "message" ? [item.position] : []));
    expect(positions).toHaveLength(150);
    expect(new Set(positions).size).toBe(150);
    expect(seen.at(-1)).toBe(`${SITE}/conversation/session_aa/messages?timestamp_before=1000`);
  });

  test("Crisp's 420 rate limit asks the worker to wait", async () => {
    const tool = fakeTool(
      new Map([[`${SITE}/people/profiles/1?per_page=50`, { status: 420, retryAfter: "30" }]]),
    );
    await expect(readAll(["contacts"], tool)).rejects.toBeInstanceOf(RetryLater);
  });

  test("labels alone read the conversation lists for their segments, and no messages", async () => {
    const { items, seen } = await readAll(["labels"]);
    expect(items).toEqual([
      { kind: "label", name: "vip" },
      { kind: "label", name: "billing" },
    ]);
    expect(seen.every((url) => !url.includes("/messages"))).toBe(true);
  });
});
