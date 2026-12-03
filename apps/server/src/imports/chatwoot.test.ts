import { describe, expect, test } from "vitest";
import { fakeTool, type ToolAnswer } from "../../test/import-tool.ts";
import { chatwootSource } from "./chatwoot.ts";
import { createImportHttp } from "./http.ts";
import { type Imported, RetryLater } from "./source.ts";
import type { ImportKind, SourceCursor } from "./types.ts";

const BASE = "https://chat.acme.test/api/v1/accounts/7";
const credential = chatwootSource.credential.parse({
  instanceUrl: "https://chat.acme.test/app",
  accountId: "7",
  token: "a-chatwoot-token",
});
const CONVERSATIONS = `${BASE}/conversations?status=all&assignee_type=all&page=`;

const contact = {
  additional_attributes: { city: "Lyon" },
  availability_status: "offline",
  email: "jo@example.com",
  id: 501,
  name: "Jo Doe",
  phone_number: "+33600000000",
  blocked: false,
  identifier: "user-42",
  thumbnail: "",
  custom_attributes: {},
  last_activity_at: 1_700_000_300,
  created_at: 1_690_000_000,
};

const conversation = {
  meta: { sender: contact, channel: "Channel::WebWidget", hmac_verified: true },
  id: 12,
  messages: [],
  account_id: 7,
  uuid: "0f8c-uuid",
  additional_attributes: {},
  inbox_id: 3,
  labels: ["billing"],
  muted: false,
  snoozed_until: null,
  status: "resolved",
  created_at: 1_700_000_000,
  updated_at: 1_700_000_400.5,
  timestamp: 1_700_000_400,
  last_activity_at: 1_700_000_400,
  unread_count: 0,
};

const ada = { id: 1, name: "Ada", available_name: "Ada", type: "user", email: "ada@acme.test" };
const message = (fields: Record<string, unknown>) => ({
  id: 0,
  content: "",
  inbox_id: 3,
  conversation_id: 12,
  message_type: 0,
  content_type: "text",
  status: "sent",
  content_attributes: {},
  created_at: 1_700_000_000,
  private: false,
  source_id: null,
  sender: { id: 501, name: "Jo Doe", type: "contact" },
  sender_type: "Contact",
  ...fields,
});

const thread = [
  message({ id: 1001, content: "Hello, I want a refund", created_at: 1_700_000_001 }),
  message({
    id: 1002,
    message_type: 1,
    content: "Sure, **done**.",
    created_at: 1_700_000_002,
    sender: ada,
    sender_type: "User",
  }),
  message({
    id: 1003,
    message_type: 1,
    private: true,
    content: "Refunded in Stripe",
    created_at: 1_700_000_003,
    sender: ada,
    sender_type: "User",
  }),
  message({
    id: 1004,
    content: "",
    created_at: 1_700_000_004,
    attachments: [
      {
        id: 77,
        message_id: 1004,
        file_type: "file",
        account_id: 7,
        extension: "pdf",
        data_url:
          "https://chat.acme.test/rails/active_storage/blobs/redirect/abc/receipt%20may.pdf",
        thumb_url: "",
        file_size: 2048,
      },
    ],
  }),
  message({
    id: 1005,
    message_type: 1,
    content: "Rate us!",
    created_at: 1_700_000_005,
    sender: { id: 9, name: "Captain", type: "agent_bot" },
    sender_type: "AgentBot",
  }),
  message({
    id: 1006,
    message_type: 2,
    content: "Conversation was marked resolved by Ada",
    created_at: 1_700_000_006,
    sender: null,
    sender_type: null,
  }),
  message({
    id: 1007,
    content_type: "incoming_email",
    content: "Thanks",
    created_at: 1_700_000_007,
    content_attributes: {
      email: { html_content: { full: "<p>Thanks <b>a lot</b></p>" }, subject: "Re: Refund" },
    },
  }),
];

const ok = (json: unknown): ToolAnswer => ({ json });
const list = (payload: unknown[]) =>
  ok({
    data: { meta: { mine_count: 0, unassigned_count: 0, all_count: payload.length }, payload },
  });

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${BASE}/agents`, ok([{ ...ada, role: "administrator", confirmed: true }])],
    [`${BASE}/contacts?page=1`, ok({ meta: { count: 1, current_page: 1 }, payload: [contact] })],
    [`${BASE}/contacts?page=2`, ok({ meta: { count: 1, current_page: 2 }, payload: [] })],
    [`${CONVERSATIONS}1`, list([conversation])],
    [`${CONVERSATIONS}2`, list([])],
    [`${BASE}/conversations/12/messages`, ok({ meta: {}, payload: thread })],
    [`${BASE}/conversations/12/messages?before=1001`, ok({ meta: {}, payload: [] })],
    [`${BASE}/labels`, ok({ payload: [{ id: 1, title: "billing", color: "#ff0000" }] })],
    [
      `${BASE}/canned_responses`,
      ok([{ id: 4, account_id: 7, short_code: "thanks", content: "Thank you!" }]),
    ],
  ]);

async function readAll(bring: ImportKind[], tool = fakeTool(routes())) {
  const http = createImportHttp({ api: chatwootSource.api(credential), transport: tool.transport });
  const items: Imported[] = [];
  let cursor: SourceCursor | null = null;
  for (let pages = 0; pages < 50; pages += 1) {
    const page = await chatwootSource.page({ cursor, credential, bring: new Set(bring), http });
    items.push(...page.items);
    if (page.next === null) return { items, seen: tool.seen.map((one) => one.url) };
    cursor = page.next;
  }
  throw new Error("The import did not end");
}

const messagesOf = (items: Imported[]) =>
  items.flatMap((item) => (item.kind === "message" ? [item] : []));

describe("the Chatwoot source", () => {
  test("the instance URL must be https, and keeps only its origin", () => {
    expect(credential.instanceUrl).toBe("https://chat.acme.test");
    const plain = chatwootSource.credential.safeParse({
      instanceUrl: "http://chat.acme.test",
      accountId: "7",
      token: "t",
    });
    expect(plain.success).toBe(false);
  });

  test("Check reads agents, counts and sample identifiers, with the access token header", async () => {
    const tool = fakeTool(routes());
    const http = createImportHttp({
      api: chatwootSource.api(credential),
      transport: tool.transport,
    });
    expect(await chatwootSource.check(credential, http)).toEqual({
      counts: { contacts: 1, conversations: 1 },
      sampleAppUserIds: ["user-42"],
      teammates: [{ sourceId: "1", name: "Ada", email: "ada@acme.test" }],
    });
    for (const request of tool.seen) {
      expect(request.headers).toEqual({ api_access_token: "a-chatwoot-token" });
    }
  });

  test("labels and canned responses, then contacts, then conversations and their messages", async () => {
    const { items, seen } = await readAll(["contacts", "conversations", "labels", "savedReplies"]);
    expect(seen).toEqual([
      `${BASE}/labels`,
      `${BASE}/canned_responses`,
      `${BASE}/contacts?page=1`,
      `${BASE}/contacts?page=2`,
      `${CONVERSATIONS}1`,
      `${BASE}/conversations/12/messages`,
      `${BASE}/conversations/12/messages?before=1001`,
      `${CONVERSATIONS}2`,
    ]);
    expect(items.slice(0, 3)).toEqual([
      { kind: "label", name: "billing" },
      { kind: "savedReply", shortcut: "thanks", text: "Thank you!" },
      {
        kind: "contact",
        sourceId: "501",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: "user-42",
        attributes: { phone: "+33600000000" },
        createdAt: new Date(1_690_000_000_000),
      },
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "12",
      contactSourceId: "501",
      participantSourceIds: [],
      subject: null,
      labels: ["billing"],
      startedAt: new Date(1_700_000_000_000),
      endedAt: new Date(1_700_000_400_000),
    });
  });

  test("authors map to sides, private messages are notes, files and email HTML come through, activity stays out", async () => {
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
      ["12/1001", "visitor", null, false, { text: "Hello, I want a refund" }],
      ["12/1002", "teammate", "1", false, { text: "Sure, **done**." }],
      ["12/1003", "teammate", "1", true, { text: "Refunded in Stripe" }],
      ["12/1004", "visitor", null, false, { text: "" }],
      ["12/1005", "bot", null, false, { text: "Rate us!" }],
      ["12/1007", "visitor", null, false, { html: "<p>Thanks <b>a lot</b></p>" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId === "12/1004")?.files).toEqual([
      {
        sourceId: "12/1004/77",
        name: "receipt may.pdf",
        url: "https://chat.acme.test/rails/active_storage/blobs/redirect/abc/receipt%20may.pdf",
      },
    ]);
    expect(items.some((item) => item.kind === "label" || item.kind === "savedReply")).toBe(false);
  });

  test("a long thread is read back 20 messages at a time, each page under 100", async () => {
    const long = Array.from({ length: 150 }, (_, index) =>
      message({ id: index + 1, content: `m${index + 1}`, created_at: 1_700_000_000 + index }),
    );
    const tool = fakeTool(
      new Map<string, ToolAnswer>([
        [`${CONVERSATIONS}1`, list([conversation])],
        [`${CONVERSATIONS}2`, list([])],
        [`${BASE}/conversations/12/messages`, ok({ payload: long.slice(-20) })],
        [`${BASE}/conversations/12/messages?before=1`, ok({ payload: [] })],
        ...Array.from({ length: 7 }, (_, step): [string, ToolAnswer] => {
          const before = 131 - step * 20;
          return [
            `${BASE}/conversations/12/messages?before=${before}`,
            ok({ payload: long.slice(Math.max(before - 21, 0), before - 1) }),
          ];
        }),
      ]),
    );
    const http = createImportHttp({
      api: chatwootSource.api(credential),
      transport: tool.transport,
    });
    let cursor: SourceCursor | null = null;
    const positions: number[] = [];
    do {
      const page = await chatwootSource.page({
        cursor,
        credential,
        bring: new Set(["conversations"]),
        http,
      });
      const found = messagesOf(page.items);
      expect(found.length).toBeLessThanOrEqual(100);
      positions.push(...found.map((one) => one.position));
      cursor = page.next;
    } while (cursor !== null);
    expect(new Set(positions).size).toBe(150);
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(
      new Map([[`${BASE}/contacts?page=1`, { status: 429, retryAfter: "10" }]]),
    );
    await expect(readAll(["contacts"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
