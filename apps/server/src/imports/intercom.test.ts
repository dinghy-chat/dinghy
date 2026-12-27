import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { sourceHttp, type Transport } from "./http.ts";
import { intercomSource } from "./intercom.ts";
import { type Imported, RetryLater, SourceError, UNKNOWN } from "./source.ts";
import type { ImportKind, SourceCursor } from "./types.ts";

const API = "https://api.intercom.io";
const credential = { workspaceId: "abc123xy", token: "dG9rOjEyMw==" };

const admin = {
  type: "admin",
  id: "991267645",
  name: "Ada Lovelace",
  email: "ada@acme.test",
  away_mode_enabled: false,
  has_inbox_seat: true,
  team_ids: [],
};

const contact = (id: string, fields: Record<string, unknown>) => ({
  type: "contact",
  id,
  workspace_id: "abc123xy",
  external_id: null,
  role: "user",
  email: null,
  name: null,
  created_at: 1_690_000_000,
  updated_at: 1_700_000_000,
  ...fields,
});

const contactsPage = (data: unknown[], next: string | null) => ({
  json: {
    type: "list",
    data,
    total_count: 2,
    pages: {
      type: "pages",
      page: next === null ? 2 : 1,
      per_page: 150,
      total_pages: 2,
      ...(next === null ? {} : { next: { page: 2, starting_after: next } }),
    },
  },
});

const conversation = {
  type: "conversation",
  id: "503",
  title: "Refund",
  created_at: 1_700_000_000,
  updated_at: 1_700_000_900,
  open: false,
  state: "closed",
  read: true,
  priority: "none",
  admin_assignee_id: 991267645,
  team_assignee_id: 0,
  source: {
    type: "conversation",
    id: "403918334",
    delivered_as: "customer_initiated",
    subject: "",
    body: "<p>Hello, I want a <b>refund</b></p>",
    author: {
      type: "user",
      id: "6762f1261bb69f9f2193bba7",
      name: "Jo Doe",
      email: "jo@example.com",
    },
    attachments: [],
    url: null,
    redacted: false,
  },
  contacts: {
    type: "contact.list",
    contacts: [
      {
        type: "contact",
        id: "6762f1261bb69f9f2193bba7",
        external_id: "70",
        email: "jo@example.com",
      },
      {
        type: "contact",
        id: "6762f1261bb69f9f2193bba8",
        external_id: null,
        email: "sam@example.com",
      },
    ],
  },
  tags: {
    type: "tag.list",
    tags: [{ type: "tag", id: "123456", name: "billing", applied_at: 1_700_000_100 }],
  },
};

const part = (id: string, fields: Record<string, unknown>) => ({
  type: "conversation_part",
  id,
  part_type: "comment",
  body: null,
  created_at: 1_700_000_000,
  updated_at: 1_700_000_000,
  notified_at: 1_700_000_000,
  assigned_to: null,
  author: { type: "admin", id: "991267645", name: "Ada Lovelace", email: "ada@acme.test" },
  attachments: [],
  redacted: false,
  state: "open",
  tags: [],
  ...fields,
});

const thread = (parts: unknown[], next: string | null) => ({
  json: {
    ...conversation,
    conversation_parts: {
      type: "conversation_part.list",
      conversation_parts: parts,
      total_count: parts.length,
      pages: { type: "pages", page: 1, per_page: 100, total_pages: 1, next },
    },
  },
});

const parts = [
  part("1", {
    body: '<p>Sure, <a href="https://acme.test/r">done</a>.</p>',
    created_at: 1_700_000_100,
  }),
  part("2", { part_type: "note", body: "<p>Refunded in Stripe</p>", created_at: 1_700_000_200 }),
  part("3", {
    author: { type: "user", id: "6762f1261bb69f9f2193bba7", name: "Jo Doe", email: null },
    attachments: [
      {
        type: "upload",
        name: "receipt.pdf",
        url: "https://downloads.intercomcdn.com/i/o/1/receipt.pdf",
        content_type: "application/pdf",
        filesize: 1024,
      },
    ],
    created_at: 1_700_000_300,
  }),
  part("4", {
    author: { type: "bot", id: "7", name: "Fin", email: null },
    body: "<p>Rate us!</p>",
    created_at: 1_700_000_400,
  }),
  part("5", { part_type: "assignment", body: null, created_at: 1_700_000_500 }),
  part("6", { part_type: "close", body: null, created_at: 1_700_000_600 }),
  part("7", {
    part_type: "note_and_unsnooze",
    body: "<p>Ask finance first</p>",
    created_at: 1_700_000_700,
  }),
];

const routes = () =>
  new Map<string, ToolAnswer>([
    [
      `${API}/me`,
      {
        json: {
          type: "admin",
          id: "991267645",
          app: { type: "app", id_code: "abc123xy", name: "Acme" },
        },
      },
    ],
    [`${API}/admins`, { json: { type: "admin.list", admins: [admin] } }],
    [
      `${API}/tags`,
      {
        json: {
          type: "list",
          data: [
            { type: "tag", id: "1", name: "billing" },
            { type: "tag", id: "2", name: "vip" },
          ],
        },
      },
    ],
    [
      `${API}/contacts?per_page=150`,
      contactsPage(
        [
          contact("c1", { external_id: "70", email: "jo@example.com", name: "Jo Doe" }),
          contact("c2", { role: "lead" }),
        ],
        "WzE3MDAwMDAwMDBd",
      ),
    ],
    [
      `${API}/contacts?per_page=150&starting_after=WzE3MDAwMDAwMDBd`,
      contactsPage([contact("c3", { external_id: "71" })], null),
    ],
    [
      `${API}/conversations?per_page=1`,
      {
        json: {
          type: "conversation.list",
          conversations: [conversation],
          total_count: 1,
          pages: { type: "pages", page: 1, per_page: 1, total_pages: 1 },
        },
      },
    ],
    [
      `${API}/conversations?per_page=20`,
      {
        json: {
          type: "conversation.list",
          conversations: [conversation],
          total_count: 1,
          pages: { type: "pages", page: 1, per_page: 20, total_pages: 1 },
        },
      },
    ],
    [`${API}/conversations/503?page=1&per_page=99`, thread(parts, null)],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(intercomSource, credential, bring, tool);

describe("the Intercom source", () => {
  test("Check confirms the workspace, and reads admins, counts and sample user IDs with the token", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(intercomSource, credential, tool.transport);
    const preview = await intercomSource.check(intercomSource.credential.parse(credential), http);
    expect(preview).toEqual({
      counts: { contacts: 2, conversations: 1, labels: 2 },
      sampleAppUserIds: ["70"],
      teammates: [{ sourceId: "991267645", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    for (const request of tool.seen) {
      expect(request.headers).toEqual({
        authorization: "Bearer dG9rOjEyMw==",
        accept: "application/json",
        "intercom-version": "2.18",
      });
    }
  });

  test("a token from another workspace, or one Intercom refuses, is refused", async () => {
    const other = { ...credential, workspaceId: "zzz999" };
    const tool = fakeTool(routes());
    await expect(
      intercomSource.check(other, await sourceHttp(intercomSource, other, tool.transport)),
    ).rejects.toThrow("This token belongs to workspace abc123xy.");
    const refused = fakeTool(
      new Map([
        [
          `${API}/me`,
          {
            status: 401,
            json: {
              type: "error.list",
              errors: [{ code: "unauthorized", message: "Access Token Invalid" }],
            },
          },
        ],
      ]),
    );
    const http = await sourceHttp(intercomSource, credential, refused.transport);
    const check = intercomSource.check(credential, http);
    await expect(check).rejects.toBeInstanceOf(SourceError);
    await expect(check).rejects.toThrow("answered 401: Access Token Invalid");
  });

  test("tags, then contacts paged with starting_after, then conversations and their parts", async () => {
    const { items, seen } = await readAll(["labels", "contacts", "conversations"]);
    expect(seen).toEqual([
      `${API}/tags`,
      `${API}/contacts?per_page=150`,
      `${API}/contacts?per_page=150&starting_after=WzE3MDAwMDAwMDBd`,
      `${API}/conversations?per_page=20`,
      `${API}/conversations/503?page=1&per_page=99`,
    ]);
    expect(items.filter((item) => item.kind === "contact").slice(0, 3)).toEqual([
      {
        kind: "contact",
        sourceId: "c1",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: "70",
        attributes: { role: "user" },
        createdAt: new Date(1_690_000_000_000),
      },
      expect.objectContaining({ sourceId: "c2", appUserId: null, attributes: { role: "lead" } }),
      expect.objectContaining({ sourceId: "c3", appUserId: "71" }),
    ]);
    expect(items.find((item) => item.kind === "conversation")).toEqual({
      kind: "conversation",
      sourceId: "503",
      contactSourceId: "6762f1261bb69f9f2193bba7",
      participantSourceIds: ["6762f1261bb69f9f2193bba8"],
      subject: "Refund",
      labels: ["billing"],
      startedAt: new Date(1_700_000_000_000),
      endedAt: new Date(1_700_000_900_000),
    });
    expect(items.filter((item) => item.kind === "label").map((item) => item.name)).toEqual([
      "billing",
      "vip",
      "billing",
    ]);
  });

  test("authors map to sides, notes stay notes, HTML is kept for the writer, files come as references, and events stay out", async () => {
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
      ["503/source", "visitor", null, false, { html: "<p>Hello, I want a <b>refund</b></p>" }],
      [
        "503/1",
        "teammate",
        "991267645",
        false,
        { html: '<p>Sure, <a href="https://acme.test/r">done</a>.</p>' },
      ],
      ["503/2", "teammate", "991267645", true, { html: "<p>Refunded in Stripe</p>" }],
      ["503/3", "visitor", null, false, { html: "" }],
      ["503/4", "bot", null, false, { html: "<p>Rate us!</p>" }],
      ["503/7", "teammate", "991267645", true, { html: "<p>Ask finance first</p>" }],
    ]);
    expect(messagesOf(items).find((one) => one.sourceId === "503/3")?.files).toEqual([
      {
        sourceId: "503/3/0",
        name: "receipt.pdf",
        url: "https://downloads.intercomcdn.com/i/o/1/receipt.pdf",
      },
    ]);
    const contacts = items.flatMap((item) => (item.kind === "contact" ? [item] : []));
    expect(contacts.map((one) => [one.sourceId, one.appUserId])).toEqual([
      ["6762f1261bb69f9f2193bba7", "70"],
      ["6762f1261bb69f9f2193bba8", null],
    ]);
  });

  test("an embedded contact can omit its confirmed ID without clearing it", async () => {
    const map = routes();
    map.set(`${API}/conversations/503?page=1&per_page=99`, {
      json: { ...thread(parts, null).json, contacts: { contacts: [{ id: "owner" }] } },
    });
    const { items } = await readAll(["conversations"], fakeTool(map));
    expect(items.find((item) => item.kind === "contact")).toMatchObject({
      sourceId: "owner",
      appUserId: UNKNOWN,
    });
  });

  test("a thread's contacts come from its own read, which is newer than the list", async () => {
    const moved = {
      ...conversation,
      contacts: {
        type: "contact.list",
        contacts: [{ type: "contact", id: "new-owner", external_id: "99", email: null }],
      },
    };
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          `${API}/conversations/503?page=1&per_page=99`,
          { json: { ...thread(parts, null).json, ...moved } },
        ],
      ]),
    );
    const { items } = await readAll(["conversations"], tool);
    expect(items.find((item) => item.kind === "conversation")).toMatchObject({
      contactSourceId: "new-owner",
      participantSourceIds: [],
    });
    const contacts = items.flatMap((item) => (item.kind === "contact" ? [item] : []));
    expect(contacts.map((one) => [one.sourceId, one.appUserId])).toEqual([["new-owner", "99"]]);
  });

  test("a redacted part comes as a removed message, without its text or files", async () => {
    const redacted = part("3", {
      redacted: true,
      body: "<p>My card is 4242</p>",
      attachments: [
        { type: "upload", name: "card.png", url: "https://downloads.intercomcdn.com/c.png" },
      ],
    });
    const tool = fakeTool(
      new Map([
        ...routes(),
        [`${API}/conversations/503?page=1&per_page=99`, thread([redacted], null)],
      ]),
    );
    const { items } = await readAll(["conversations"], tool);
    expect(items.filter((item) => "sourceId" in item && item.sourceId === "503/3")).toEqual([
      { kind: "removedMessage", sourceId: "503/3" },
    ]);
  });

  test("a long thread comes in pages of at most 100 messages, following the parts' pages", async () => {
    const long = Array.from({ length: 150 }, (_, index) =>
      part(`p${index}`, { body: `<p>m${index}</p>`, created_at: 1_700_000_000 + index }),
    );
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          `${API}/conversations/503?page=1&per_page=99`,
          thread(long.slice(0, 99), `${API}/conversations/503?page=2&per_page=99`),
        ],
        [`${API}/conversations/503?page=2&per_page=99`, thread(long.slice(99), null)],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    expect(messagesOf(items)).toHaveLength(151);
    for (const page of pages) expect(messagesOf(page).length).toBeLessThanOrEqual(100);
  });

  /** A list of conversations, whose threads answer from `threads`, or with their number of parts. */
  const several = (threads: [id: string, answer: ToolAnswer | number][]) =>
    fakeTool(
      new Map<string, ToolAnswer>([
        [
          `${API}/conversations?per_page=20`,
          { json: { conversations: threads.map(([id]) => ({ id })), pages: { next: null } } },
        ],
        ...threads.map(([id, answer]): [string, ToolAnswer] => [
          `${API}/conversations/${id}?page=1&per_page=99`,
          typeof answer === "number" ? threadOf(id, answer) : answer,
        ]),
      ]),
    );
  const threadOf = (id: string, count: number, files: unknown[] = []): ToolAnswer => ({
    json: {
      ...thread(
        Array.from({ length: count }, (_, index) =>
          part(`p${index}`, { body: "<p>hi</p>", attachments: files }),
        ),
        null,
      ).json,
      id,
    },
  });
  const threadsOf = (page: Imported[]) =>
    page.flatMap((item) => (item.kind === "conversation" ? [item.sourceId] : []));
  const file = { type: "upload", name: "a.pdf", url: "https://downloads.intercomcdn.com/a.pdf" };

  test("10 threads come side by side in one page, in the list's order", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `t${index}`);
    const tool = several(ids.map((id) => [id, 2]));
    let open = 0;
    let mostOpen = 0;
    const slow: Transport = async (...request) => {
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      await new Promise(setImmediate);
      open -= 1;
      return tool.transport(...request);
    };
    const { pages } = await readAll(["conversations"], { ...tool, transport: slow });
    expect(mostOpen).toBe(10);
    expect(pages.map(threadsOf)).toEqual([[], ids.slice(0, 10), ids.slice(10)]);
  });

  test("a page of several threads holds at most 100 messages", async () => {
    // Each thread also has its opening message.
    const tool = several([
      ["a", 59],
      ["b", 39],
      ["c", 0],
      ["d", 98],
    ]);
    const { pages } = await readAll(["conversations"], tool);
    expect(pages.map(threadsOf)).toEqual([[], ["a", "b"], ["c", "d"]]);
    expect(pages.map((page) => messagesOf(page).length)).toEqual([0, 100, 100]);
  });

  test("a page holds the files of one thread, so it leaves out no more than before", async () => {
    const tool = several([
      ["a", 1],
      ["b", threadOf("b", 2, [file])],
      ["c", 1],
      ["d", threadOf("d", 1, [file])],
      ["e", 1],
    ]);
    const { pages } = await readAll(["conversations"], tool);
    expect(pages.map(threadsOf)).toEqual([[], ["a", "b", "c"], ["d", "e"]]);
  });

  test("a thread that fails keeps the ones before it, and its error comes on its own page", async () => {
    const tool = several([
      ["a", 1],
      ["b", { status: 429, retryAfter: "10" }],
      ["c", 1],
    ]);
    const http = await sourceHttp(intercomSource, credential, tool.transport);
    const read = (cursor: SourceCursor | null) =>
      intercomSource.page({ cursor, credential, bring: new Set(["conversations"]), http });
    const list = await read(null);
    const first = await read(list.next);
    expect(threadsOf(first.items)).toEqual(["a"]);
    await expect(read(first.next)).rejects.toBeInstanceOf(RetryLater);
  });

  test("a 429 asks the worker to wait", async () => {
    const tool = fakeTool(new Map([[`${API}/tags`, { status: 429 }]]));
    await expect(readAll(["labels"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
