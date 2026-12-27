import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { sourceHttp, type Transport } from "./http.ts";
import { SourceError } from "./source.ts";
import { expectRetryAfter, ok } from "./test-answers.ts";
import type { ImportKind } from "./types.ts";
import { zendeskSource } from "./zendesk.ts";

const API = "https://acme.zendesk.com/api/v2";
const credential = zendeskSource.credential.parse({
  subdomain: "https://acme.zendesk.com/agent/",
  email: "ada@acme.test",
  token: "a-zendesk-token",
});

const end = { has_more: false, after_cursor: null, before_cursor: null };

const ada = {
  id: 9001,
  name: "Ada Lovelace",
  email: "ada@acme.test",
  role: "admin",
  external_id: null,
  created_at: "2020-01-01T00:00:00Z",
};
const jo = {
  id: 501,
  name: "Jo Doe",
  email: "jo@example.com",
  role: "end-user",
  external_id: "app-user-42",
  created_at: "2023-05-01T10:00:00Z",
};

const ticket = {
  url: `${API}/tickets/35436.json`,
  id: 35436,
  subject: "Help, my printer is on fire!",
  requester_id: 501,
  tags: ["enterprise", "printer"],
  status: "solved",
  created_at: "2024-01-02T09:00:00Z",
  updated_at: "2024-01-03T12:00:00Z",
  generated_timestamp: 1704283200,
};

const event = (fields: Record<string, unknown>) => ({
  attachments: [],
  metadata: { custom: {}, public: true, system: {}, ticket_version: 0 },
  reference: "zen:ticket_event:1",
  ...fields,
});

const log = ok({
  events: [
    event({
      id: "02JSED093DTX4RTDRRJXN2YKB0",
      type: "Messaging::ConversationMessage",
      author: {
        avatar_url: "https://static.zdassets.com/web_widget/latest/default_avatar.png",
        display_name: "SampleBot",
        type: "bot",
        "zen:sunco:user_id": "a21a91fd1234a",
        "zen:support:user_id": -1,
      },
      content: { actions: [], text: "Hey! Have a question? I'm here to assist.", type: "text" },
      created_at: "2024-01-02T09:00:00Z",
      metadata: { custom: {}, system: {}, ticket_version: 0 },
      source: { type: "zd:answerBot" },
    }),
    event({
      id: "01JSED0VSGBJP9TJ471NTUGYYD",
      type: "Comment",
      author: { display_name: "Jo Doe", type: "user", "zen:support:user_id": 501 },
      content: { body: '<div class="zd-comment"><p>It <b>burns</b></p></div>', type: "html" },
      created_at: "2024-01-02T09:01:00Z",
      attachments: [
        {
          content_type: "image/png",
          content_url: "https://acme.zendesk.com/attachments/token/123/?name=fire.png",
          deleted: false,
          file_name: "fire.png",
          id: 8639388162331,
          size: 20331,
        },
        {
          content_type: "image/png",
          content_url: "https://acme.zendesk.com/attachments/token/124/?name=gone.png",
          deleted: true,
          file_name: "gone.png",
          id: 8639388162332,
          size: 10,
        },
      ],
    }),
    event({
      id: "01JSED0VSGBJP9TJ471NTUGYYE",
      type: "Comment",
      author: { display_name: "Ada Lovelace", type: "agent", "zen:support:user_id": 9001 },
      content: { body: "<p>Ordered a new one</p>", type: "html" },
      created_at: "2024-01-02T09:02:00Z",
      metadata: { custom: {}, public: false, system: {}, ticket_version: 1 },
    }),
    event({
      id: "01JSED0VSGBJP9TJ471NTUGYYF",
      type: "Comment",
      author: { display_name: "Ada Lovelace", type: "agent", "zen:support:user_id": 9001 },
      content: { body: "<p>A new printer is on its way.</p>", type: "html" },
      created_at: "2024-01-02T09:03:00Z",
      reference: "zen:ticket_event:777",
    }),
    event({ id: "01JSED0VSGBJP9TJ471NTUGYYG", type: "Status", created_at: "2024-01-03T12:00:00Z" }),
  ],
  links: { next: null, prev: null },
  meta: end,
});

const exportUrl = `${API}/incremental/tickets/cursor?start_time=0&per_page=100&include=users`;
const auditsUrl = `${API}/tickets/35436/audits?page[size]=100&include_boundary_indicators=true`;
const noAudits = ok({ audits: [], meta: end });

const routes = () =>
  new Map<string, ToolAnswer>([
    [`${API}/users?role[]=agent&role[]=admin&page[size]=100`, ok({ users: [ada], meta: end })],
    [`${API}/users?role=end-user&page[size]=100`, ok({ users: [jo], meta: end })],
    [`${API}/users/count?role=end-user`, ok({ count: { value: 1, refreshed_at: null } })],
    [`${API}/tickets/count`, ok({ count: { value: 1, refreshed_at: null } })],
    [`${API}/tags?page[size]=100`, ok({ tags: [{ name: "enterprise", count: 4 }], meta: end })],
    [
      `${API}/macros?active=true&page[size]=100`,
      ok({
        macros: [
          {
            id: 25,
            title: "Close and redirect to topics",
            active: true,
            actions: [
              { field: "status", value: "solved" },
              { field: "comment_value", value: ["channel:all", "See our help center."] },
            ],
          },
          {
            id: 27,
            title: "Shipping times",
            active: true,
            actions: [
              { field: "comment_value_html", value: "<p>Orders ship in <b>2 days</b>.</p>" },
            ],
          },
          {
            id: 26,
            title: "Assign to me",
            active: true,
            actions: [{ field: "assignee_id", value: "current_user" }],
          },
        ],
        meta: end,
      }),
    ],
    [
      exportUrl,
      ok({
        tickets: [ticket, { ...ticket, id: 35437, status: "deleted" }],
        users: [jo, ada],
        after_cursor: "MTU3NjYxMzUzOS4wfHw0Njd8",
        after_url: `${API}/incremental/tickets/cursor.json?cursor=MTU3NjYxMzUzOS4wfHw0Njd8`,
        before_cursor: null,
        before_url: null,
        end_of_stream: true,
      }),
    ],
    [auditsUrl, noAudits],
    [`${API}/tickets/35436/conversation_log?page[size]=100`, log],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(zendeskSource, credential, bring, tool);

describe("the Zendesk source", () => {
  test("Check follows the next page of teammates", async () => {
    const url = `${API}/users?role[]=agent&role[]=admin&page[size]=100`;
    const map = routes()
      .set(url, ok({ users: [ada], meta: { has_more: true, after_cursor: "two=" } }))
      .set(`${url}&page[after]=two%3D`, ok({ users: [{ ...ada, id: 2 }] }));
    const http = await sourceHttp(zendeskSource, credential, fakeTool(map).transport);
    const { teammates } = await zendeskSource.check(credential, http);
    expect(teammates).toHaveLength(2);
    expect(teammates.at(-1)?.sourceId).toBe("2");
  });

  test("Check reads agents, a sample of app user IDs and counts, with the API token", async () => {
    expect(credential.subdomain).toBe("acme");
    expect(zendeskSource.credential.parse(credential)).toEqual(credential);
    const tool = fakeTool(routes());
    const http = await sourceHttp(zendeskSource, credential, tool.transport);
    expect(await zendeskSource.check(credential, http)).toEqual({
      counts: { contacts: 1, conversations: 1 },
      sampleAppUserIds: ["app-user-42"],
      teammates: [{ sourceId: "9001", name: "Ada Lovelace", email: "ada@acme.test" }],
    });
    const auth = Buffer.from("ada@acme.test/token:a-zendesk-token").toString("base64");
    expect(tool.seen.every((one) => one.headers.authorization === `Basic ${auth}`)).toBe(true);
  });

  test("a refused token shows Zendesk's own words", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/users?role[]=agent&role[]=admin&page[size]=100`,
          { status: 401, json: { error: "Couldn't authenticate you" } },
        ],
      ]),
    );
    const http = await sourceHttp(zendeskSource, credential, tool.transport);
    const refused = zendeskSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow(
      "acme.zendesk.com answered 401: Couldn't authenticate you",
    );
  });

  test("contacts, labels, saved replies, then each ticket and its Conversation Log", async () => {
    const { items, seen } = await readAll(["contacts", "labels", "savedReplies", "conversations"]);
    expect(seen).toEqual([
      `${API}/users?role=end-user&page[size]=100`,
      `${API}/tags?page[size]=100`,
      `${API}/macros?active=true&page[size]=100`,
      exportUrl,
      auditsUrl,
      `${API}/tickets/35436/conversation_log?page[size]=100`,
    ]);
    expect(items[0]).toEqual({
      kind: "contact",
      sourceId: "501",
      email: "jo@example.com",
      name: "Jo Doe",
      appUserId: "app-user-42",
      attributes: {},
      createdAt: new Date("2023-05-01T10:00:00Z"),
    });
    expect(items.filter((item) => item.kind === "label")).toEqual([
      { kind: "label", name: "enterprise" },
    ]);
    expect(items.filter((item) => item.kind === "savedReply")).toEqual([
      {
        kind: "savedReply",
        shortcut: "close-and-redirect-to-topics",
        text: "See our help center.",
      },
      { kind: "savedReply", shortcut: "shipping-times", text: "Orders ship in 2 days." },
    ]);
    expect(items.filter((item) => item.kind === "conversation")).toEqual([
      {
        kind: "conversation",
        sourceId: "35436",
        contactSourceId: "501",
        participantSourceIds: [],
        subject: "Help, my printer is on fire!",
        labels: ["enterprise", "printer"],
        startedAt: new Date("2024-01-02T09:00:00Z"),
        endedAt: new Date("2024-01-03T12:00:00Z"),
      },
    ]);
    // The requester comes with the ticket, and an agent in the side-load does not.
    expect(items.filter((item) => item.kind === "contact").map((one) => one.sourceId)).toEqual([
      "501",
      "501",
    ]);
  });

  test("authors map to sides, private comments are notes, HTML stays HTML, and deleted files stay out", async () => {
    const { items } = await readAll(["conversations"]);
    const found = messagesOf(items);
    expect(
      found.map((one) => [one.side, one.teammateSourceId, one.note, one.body, one.authorName]),
    ).toEqual([
      ["bot", null, false, { text: "Hey! Have a question? I'm here to assist." }, "SampleBot"],
      [
        "visitor",
        null,
        false,
        { html: '<div class="zd-comment"><p>It <b>burns</b></p></div>' },
        "Jo Doe",
      ],
      ["teammate", "9001", true, { html: "<p>Ordered a new one</p>" }, "Ada Lovelace"],
      ["teammate", "9001", false, { html: "<p>A new printer is on its way.</p>" }, "Ada Lovelace"],
    ]);
    expect(items.filter((item) => item.kind === "removedFile")).toEqual([
      { kind: "removedFile", sourceId: "35436/01JSED0VSGBJP9TJ471NTUGYYD/8639388162332" },
    ]);
    expect(found[1]?.files).toEqual([
      {
        sourceId: "35436/01JSED0VSGBJP9TJ471NTUGYYD/8639388162331",
        name: "fire.png",
        url: "https://acme.zendesk.com/attachments/token/123/?name=fire.png",
      },
    ]);
    expect(found[1]?.position).toBe(Date.parse("2024-01-02T09:01:00Z"));
  });

  test("a public comment that an agent made private later comes in as a note", async () => {
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          auditsUrl,
          ok({
            audits: [
              { events: [{ id: 1, type: "Comment", public: true }] },
              {
                events: [
                  { id: 1274, type: "CommentPrivacyChange", comment_id: 777, public: false },
                ],
              },
            ],
            meta: end,
          }),
        ],
      ]),
    );
    const found = messagesOf((await readAll(["conversations"], tool)).items);
    expect(found.map((one) => one.note)).toEqual([false, false, true, true]);
  });

  test("an archived ticket's audits come in one answer without paging, and its log still comes", async () => {
    const tool = fakeTool(
      new Map([
        ...routes(),
        [
          auditsUrl,
          ok({
            audits: [
              {
                events: [
                  { id: 1274, type: "CommentPrivacyChange", comment_id: 777, public: false },
                ],
              },
            ],
            next_page: null,
            previous_page: null,
            count: 1,
          }),
        ],
      ]),
    );
    const found = messagesOf((await readAll(["conversations"], tool)).items);
    expect(found.map((one) => one.note)).toEqual([false, false, true, true]);
  });

  test("a long ticket comes in pages of 100 events, and the export goes on from its cursor", async () => {
    const events = Array.from({ length: 150 }, (_, index) =>
      event({
        id: `e${index}`,
        type: "Comment",
        author: { display_name: "Jo Doe", type: "user", "zen:support:user_id": 501 },
        content: { body: `m${index}`, type: "html" },
        created_at: new Date(Date.UTC(2024, 0, 2, 9, 0, index)).toISOString(),
      }),
    );
    const next = `${API}/incremental/tickets/cursor?cursor=abc%3D&per_page=100&include=users`;
    const tool = fakeTool(
      new Map<string, ToolAnswer>([
        [
          exportUrl,
          ok({ tickets: [ticket], users: [jo], after_cursor: "abc=", end_of_stream: false }),
        ],
        [auditsUrl, noAudits],
        [
          `${API}/tickets/35436/conversation_log?page[size]=100`,
          ok({ events: events.slice(0, 100), meta: { has_more: true, after_cursor: "p2" } }),
        ],
        [
          `${API}/tickets/35436/conversation_log?page[size]=100&page[after]=p2`,
          ok({ events: events.slice(100), meta: end }),
        ],
        [next, ok({ tickets: [], users: [], after_cursor: "abc=", end_of_stream: true })],
      ]),
    );
    const { items, pages, seen } = await readAll(["conversations"], tool);
    expect(pages.map((page) => messagesOf(page).length).filter(Boolean)).toEqual([100, 50]);
    expect(messagesOf(items)).toHaveLength(150);
    expect(new Set(messagesOf(items).map((one) => one.sourceId)).size).toBe(150);
    expect(seen.at(-1)).toBe(next);
  });

  test("a ticket's audits and its Conversation Log come side by side", async () => {
    const tool = fakeTool(routes());
    const { promise, resolve } = Promise.withResolvers<void>();
    const pending = new Set<string>();
    const transport: Transport = async (...request) => {
      const action = request[0].pathname.split("/").at(-1);
      if (action === "audits" || action === "conversation_log") {
        pending.add(action);
        if (pending.size === 2) resolve();
        await promise;
      }
      return tool.transport(...request);
    };
    const { items } = await readAll(["conversations"], { ...tool, transport });
    expect(pending).toEqual(new Set(["audits", "conversation_log"]));
    expect(messagesOf(items)).toHaveLength(4);
  });

  test("a 429 asks the worker to wait as long as Zendesk says", async () => {
    const tool = fakeTool(new Map([[exportUrl, { status: 429, retryAfter: "37" }]]));
    await expectRetryAfter(37, () => readAll(["conversations"], tool));
  });

  test("a subdomain that is not one is refused before any request", () => {
    expect(
      zendeskSource.credential.safeParse({ ...credential, subdomain: "acme.evil.test/x" }).success,
    ).toBe(false);
  });
});
