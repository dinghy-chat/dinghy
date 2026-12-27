import { describe, expect, test } from "vitest";
import { fakeTool, messagesOf, readAllPages, type ToolAnswer } from "../../test/import-tool.ts";
import { sourceHttp } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";
import { ok } from "./test-answers.ts";
import { tidioSource } from "./tidio.ts";
import type { ImportKind } from "./types.ts";

const API = "https://api.tidio.com";
const credential = { clientId: "ci_7f3a", clientSecret: "cs_9b1c" };
const JO = "6a1b2c3d-0000-4000-8000-000000000001";
const SAM = "6a1b2c3d-0000-4000-8000-000000000002";
const OPERATOR = "a1b4ca4c-1108-4432-b256-1e4cf2bf6f9e";

const contact = (id: string, fields: Record<string, unknown>) => ({
  id,
  distinct_id: null,
  first_name: null,
  last_name: null,
  email: null,
  phone: null,
  language: "en",
  country: null,
  city: null,
  messenger_id: null,
  instagram_id: null,
  created_at: "2023-01-01T00:00:00+00:00",
  email_consent: null,
  properties: [],
  ...fields,
});

const message = (id: string, fields: Record<string, unknown>) => ({
  id,
  author_type: "contact",
  author_id: JO,
  message: "",
  created_at: "2023-01-01T00:00:00+00:00",
  ...fields,
});

const routes = () =>
  new Map<string, ToolAnswer>([
    [
      `${API}/operators`,
      ok({
        operators: [
          {
            id: OPERATOR,
            active: true,
            email: "ada@acme.test",
            name: "Ada",
            role: "owner",
            picture: null,
            last_seen: null,
          },
        ],
        meta: { cursor: null, limit: 100 },
      }),
    ],
    [
      `${API}/contacts`,
      ok({
        contacts: [
          contact(JO, {
            distinct_id: "user-42",
            first_name: "Jo",
            last_name: "Doe",
            email: "jo@example.com",
            country: "FR",
            properties: [{ name: "plan", value: "pro" }],
          }),
        ],
        meta: { cursor: "Y29udGFjdHM", limit: 100 },
      }),
    ],
    [
      `${API}/contacts?cursor=Y29udGFjdHM`,
      ok({ contacts: [contact(SAM, {})], meta: { cursor: null, limit: 100 } }),
    ],
    [
      `${API}/contacts/${JO}/messages`,
      ok({
        messages: [
          message("m2", {
            author_type: "operator",
            author_id: OPERATOR,
            message: "Sure, done.",
            created_at: "2023-01-02T09:01:00+00:00",
          }),
          message("m1", {
            message: "Hello, I want a refund",
            created_at: "2023-01-02T09:00:00+00:00",
          }),
        ],
        conversation_url: "https://tidio.com/panel/conversations/12345",
        meta: { cursor: "bWVzc2FnZXM", limit: 100 },
      }),
    ],
    [
      `${API}/contacts/${JO}/messages?cursor=bWVzc2FnZXM`,
      ok({
        messages: [
          message("m3", {
            author_type: "bot",
            author_id: null,
            message: "Anything else?",
            created_at: "2023-01-02T09:02:00+00:00",
          }),
        ],
        conversation_url: null,
        meta: { cursor: null, limit: 100 },
      }),
    ],
    [
      `${API}/contacts/${SAM}/messages`,
      ok({ messages: [], conversation_url: null, meta: { cursor: null, limit: 100 } }),
    ],
  ]);

const readAll = (bring: ImportKind[], tool = fakeTool(routes())) =>
  readAllPages(tidioSource, credential, bring, tool);

describe("the Tidio source", () => {
  test("Check follows the next page of teammates", async () => {
    const url = `${API}/operators`;
    const map = routes()
      .set(
        url,
        ok({ operators: [{ id: "first", email: "first@acme.test" }], meta: { cursor: "two=" } }),
      )
      .set(
        `${url}?cursor=two%3D`,
        ok({ operators: [{ id: "next", email: "next@acme.test" }], meta: { cursor: null } }),
      );
    const http = await sourceHttp(tidioSource, credential, fakeTool(map).transport);
    const { teammates } = await tidioSource.check(credential, http);
    expect(teammates).toHaveLength(2);
    expect(teammates.at(-1)?.sourceId).toBe("next");
  });

  test("Check reports a repeated roster cursor instead of hanging", async () => {
    const repeated = ok({ operators: [], meta: { cursor: "same" } });
    const tool = fakeTool(
      routes().set(`${API}/operators`, repeated).set(`${API}/operators?cursor=same`, repeated),
    );
    const http = await sourceHttp(tidioSource, credential, tool.transport);
    await expect(tidioSource.check(credential, http)).rejects.toThrow("repeated a page of users");
    expect(tool.seen).toHaveLength(2);
  });

  test("Check reads operators and a contact sample, with the OpenAPI headers", async () => {
    const tool = fakeTool(routes());
    const http = await sourceHttp(tidioSource, credential, tool.transport);
    expect(await tidioSource.check(tidioSource.credential.parse(credential), http)).toEqual({
      counts: { contacts: null, conversations: null },
      sampleAppUserIds: ["user-42"],
      teammates: [{ sourceId: OPERATOR, name: "Ada", email: "ada@acme.test" }],
    });
    for (const request of tool.seen) {
      expect(request.headers).toEqual({
        "x-tidio-openapi-client-id": "ci_7f3a",
        "x-tidio-openapi-client-secret": "cs_9b1c",
        accept: "application/json; version=1",
      });
    }
  });

  test("a plan without OpenAPI shows Tidio's refusal", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/operators`,
          { status: 403, json: { errors: [{ code: "forbidden", message: "Upgrade" }] } },
        ],
      ]),
    );
    const http = await sourceHttp(tidioSource, credential, tool.transport);
    const refused = tidioSource.check(credential, http);
    await expect(refused).rejects.toBeInstanceOf(SourceError);
    await expect(refused).rejects.toThrow("answered 403: Upgrade");
  });

  test("each page of contacts, then each contact's messages by cursor, as one conversation", async () => {
    const { items, seen } = await readAll(["contacts", "conversations"]);
    expect(seen).toEqual([
      `${API}/contacts`,
      `${API}/contacts/${JO}/messages`,
      `${API}/contacts/${JO}/messages?cursor=bWVzc2FnZXM`,
      `${API}/contacts?cursor=Y29udGFjdHM`,
      `${API}/contacts/${SAM}/messages`,
    ]);
    expect(items[0]).toEqual({
      kind: "contact",
      sourceId: JO,
      email: "jo@example.com",
      name: "Jo Doe",
      appUserId: "user-42",
      attributes: { country: "FR", plan: "pro" },
      createdAt: new Date("2023-01-01T00:00:00Z"),
    });
    expect(items.filter((item) => item.kind === "conversation")).toEqual([
      {
        kind: "conversation",
        sourceId: JO,
        contactSourceId: JO,
        participantSourceIds: [],
        subject: null,
        labels: [],
        startedAt: new Date("2023-01-02T09:00:00Z"),
        endedAt: null,
      },
    ]);
  });

  test("contacts, operators and bots map to sides; Tidio has no notes or files", async () => {
    const { items } = await readAll(["conversations"]);
    expect(
      messagesOf(items).map((one) => [
        one.sourceId,
        one.side,
        one.teammateSourceId,
        one.note,
        one.body,
        one.files,
      ]),
    ).toEqual([
      ["m1", "visitor", null, false, { text: "Hello, I want a refund" }, []],
      ["m2", "teammate", OPERATOR, false, { text: "Sure, done." }, []],
      ["m3", "bot", null, false, { text: "Anything else?" }, []],
    ]);
  });

  test("contacts alone read no messages", async () => {
    const { items, seen } = await readAll(["contacts"]);
    expect(seen.every((url) => !url.includes("/messages"))).toBe(true);
    expect(items.map((item) => item.kind)).toEqual(["contact", "contact"]);
  });

  test("a history page longer than 100 is split, and each message comes once", async () => {
    const long = Array.from({ length: 250 }, (_, index) =>
      message(`m${index}`, {
        created_at: new Date(Date.UTC(2023, 0, 2, 0, 0, index)).toISOString(),
      }),
    );
    const tool = fakeTool(
      new Map<string, ToolAnswer>([
        [
          `${API}/contacts`,
          ok({ contacts: [contact(JO, {})], meta: { cursor: null, limit: 100 } }),
        ],
        [
          `${API}/contacts/${JO}/messages`,
          ok({ messages: long, meta: { cursor: null, limit: 1000 } }),
        ],
      ]),
    );
    const { items, pages } = await readAll(["conversations"], tool);
    for (const page of pages) expect(messagesOf(page).length).toBeLessThanOrEqual(100);
    const ids = messagesOf(items).map((one) => one.sourceId);
    expect(ids).toEqual(long.map((one) => one.id));
  });

  test("Tidio's 429 asks the worker to wait", async () => {
    const tool = fakeTool(
      new Map([
        [
          `${API}/contacts`,
          {
            status: 429,
            json: {
              errors: [{ code: "too_many_requests", message: "You have reached the limit" }],
            },
          },
        ],
      ]),
    );
    await expect(readAll(["contacts"], tool)).rejects.toBeInstanceOf(RetryLater);
  });
});
