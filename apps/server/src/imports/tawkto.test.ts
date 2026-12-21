import { deflateRawSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { createImportHttp } from "./http.ts";
import { type Imported, PAGE_MESSAGES_MAX, RetryLater, SourceError } from "./source.ts";
import { tawktoSource } from "./tawkto.ts";
import type { ImportKind, SourceCursor } from "./types.ts";
import { unzip } from "./zip.ts";

/** A ZIP of deflated files, laid out as the format's spec writes it. CRCs are left at 0. */
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const entries: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(text);
    const packed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    entries.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const exportsOf = (...files: Buffer[]) => ({
  exports: files.map((file) => file.toString("base64")).join("\n"),
});

const sender = (t: "a" | "v" | "s", n?: string, id?: string) => ({
  t,
  ...(n !== undefined && { n }),
  ...(id !== undefined && { id }),
});

/** A chat as tawk.to's chat.get documents it, at https://docs.tawk.to. */
function chat(id: string, fields: Record<string, unknown> = {}) {
  return {
    id,
    type: "chat",
    propertyId: "5f1a2b3c4d5e6f7a8b9c0d1e",
    status: "closed",
    visitor: { id: `visitor-${id}`, name: "Jo Doe", email: "Jo@Example.com" },
    location: { countryCode: "FR", city: "Paris" },
    domain: "https://acme.test/pricing",
    ip: "203.0.113.4",
    messageCount: 0,
    chatDuration: 120,
    rating: 1,
    agents: ["agent-ada"],
    createdOn: "2026-03-01T09:00:00.000Z",
    updatedOn: "2026-03-01T09:30:00.000Z",
    tags: ["billing"],
    messages: [],
    ...fields,
  };
}

const message = (fields: Record<string, unknown>) => ({
  sender: sender("v"),
  type: "msg",
  msg: "",
  time: "2026-03-01T09:00:00.000Z",
  ...fields,
});

const refundChat = chat("chat-1", {
  messages: [
    message({ type: "nav", data: { url: "https://acme.test/pricing", title: "Pricing" } }),
    message({ msg: "Hi, I want a refund <b>now</b>", time: "2026-03-01T09:00:01.000Z" }),
    message({ sender: sender("a", "Ada", "agent-ada"), type: "agent-join", msg: undefined }),
    message({
      sender: sender("a", "Ada", "agent-ada"),
      msg: "Sure, done.",
      time: "2026-03-01T09:00:02.000Z",
    }),
    message({
      sender: sender("a", "Ada", "agent-ada"),
      type: "whisper",
      msg: "Refunded in Stripe",
      time: "2026-03-01T09:00:03.000Z",
    }),
    message({
      type: "file",
      msg: undefined,
      attchs: [
        {
          type: "file",
          content: {
            file: {
              url: "https://tawk.link/files/receipt.pdf",
              name: "receipt.pdf",
              mimeType: "application/pdf",
              size: 2048,
              extension: "pdf",
            },
          },
        },
      ],
      time: "2026-03-01T09:00:04.000Z",
    }),
    message({
      sender: sender("s"),
      msg: "Please rate this chat",
      time: "2026-03-01T09:00:05.000Z",
    }),
    message({ type: "rating", data: { rating: 1 }, time: "2026-03-01T09:00:06.000Z" }),
  ],
});

const quietChat = chat("chat-2", {
  visitor: { id: "visitor-chat-2", name: "Sam" },
  status: "open",
  tags: ["sales"],
  messages: [message({ msg: "Anyone there?" })],
});

const http = createImportHttp({ api: null });

async function drain(credential: { exports: string }, bring: ImportKind[]) {
  const pages: Imported[][] = [];
  let cursor: SourceCursor | null = null;
  do {
    const page = await tawktoSource.page({ cursor, credential, bring: new Set(bring), http });
    pages.push(page.items);
    cursor = page.next;
  } while (cursor !== null);
  return pages;
}

describe("tawk.to", () => {
  const credential = exportsOf(
    zipOf({ "chats-1.json": JSON.stringify([refundChat]), "readme.txt": "not a chat" }),
    zipOf({ "chats-2.json": JSON.stringify({ data: quietChat }) }),
  );

  test("check reads several exports and finds the teammates who wrote", async () => {
    const preview = await tawktoSource.check(tawktoSource.credential.parse(credential), http);
    expect(preview).toEqual({
      counts: { contacts: 2, conversations: 2, labels: 2 },
      sampleAppUserIds: [],
      teammates: [{ sourceId: "agent-ada", name: "Ada", email: null }],
    });
  });

  test("a JSON file from inside an export is read too", async () => {
    const preview = await tawktoSource.check(
      exportsOf(Buffer.from(JSON.stringify([quietChat]))),
      http,
    );
    expect(preview.counts.conversations).toBe(1);
  });

  test("maps visitors, teammates, automated messages, whispers and files", async () => {
    const [items = []] = await drain(credential, ["contacts", "conversations", "labels"]);
    expect(items.filter((item) => item.kind !== "message")).toEqual([
      {
        kind: "contact",
        sourceId: "visitor-chat-1",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: null,
        attributes: {},
        createdAt: null,
      },
      {
        kind: "conversation",
        sourceId: "chat-1",
        contactSourceId: "visitor-chat-1",
        participantSourceIds: [],
        subject: null,
        labels: ["billing"],
        startedAt: new Date("2026-03-01T09:00:00.000Z"),
        endedAt: new Date("2026-03-01T09:30:00.000Z"),
      },
      { kind: "label", name: "billing" },
      {
        kind: "contact",
        sourceId: "visitor-chat-2",
        email: null,
        name: "Sam",
        appUserId: null,
        attributes: {},
        createdAt: null,
      },
      expect.objectContaining({ kind: "conversation", sourceId: "chat-2", endedAt: null }),
      { kind: "label", name: "sales" },
    ]);
    const messages = items.flatMap((item) => (item.kind === "message" ? [item] : []));
    expect(
      messages.map(({ sourceId, side, authorName, teammateSourceId, body, note, files }) => ({
        sourceId,
        side,
        authorName,
        teammateSourceId,
        body,
        note,
        files,
      })),
    ).toEqual([
      {
        sourceId: "chat-1/1",
        side: "visitor",
        authorName: "Jo Doe",
        teammateSourceId: null,
        body: { text: "Hi, I want a refund <b>now</b>" },
        note: false,
        files: [],
      },
      {
        sourceId: "chat-1/3",
        side: "teammate",
        authorName: "Ada",
        teammateSourceId: "agent-ada",
        body: { text: "Sure, done." },
        note: false,
        files: [],
      },
      {
        sourceId: "chat-1/4",
        side: "teammate",
        authorName: "Ada",
        teammateSourceId: "agent-ada",
        body: { text: "Refunded in Stripe" },
        note: true,
        files: [],
      },
      {
        sourceId: "chat-1/5",
        side: "visitor",
        authorName: "Jo Doe",
        teammateSourceId: null,
        body: { text: "" },
        note: false,
        files: [
          {
            sourceId: "chat-1/5/file/0",
            name: "receipt.pdf",
            url: "https://tawk.link/files/receipt.pdf",
          },
        ],
      },
      {
        sourceId: "chat-1/6",
        side: "bot",
        authorName: null,
        teammateSourceId: null,
        body: { text: "Please rate this chat" },
        note: false,
        files: [],
      },
      expect.objectContaining({ sourceId: "chat-2/0", side: "visitor", authorName: "Sam" }),
    ]);
    expect(messages[0]?.position).toBe(Date.parse("2026-03-01T09:00:01.000Z"));
  });

  test("splits a long chat at 100 messages and carries on with the next chat", async () => {
    const long = chat("chat-long", {
      messages: Array.from({ length: 250 }, (_, index) =>
        message({ msg: `Line ${index}`, time: new Date(Date.UTC(2026, 2, 1, 9, 0, index)) }),
      ),
    });
    const pages = await drain(exportsOf(zipOf({ "a.json": JSON.stringify([long, quietChat]) })), [
      "conversations",
    ]);
    const counts = pages.map((page) => page.filter((item) => item.kind === "message").length);
    expect(counts).toEqual([PAGE_MESSAGES_MAX, PAGE_MESSAGES_MAX, 51]);
    const ids = pages.flat().flatMap((item) => (item.kind === "message" ? [item.sourceId] : []));
    expect(new Set(ids).size).toBe(251);
    expect(pages[2]?.filter((item) => item.kind === "conversation")).toHaveLength(1);
  });

  test("an import's pages read the export once", async () => {
    const long = chat("chat-long", {
      messages: Array.from({ length: 250 }, (_, index) => message({ msg: `Line ${index}` })),
    });
    let readers = 0;
    const count = () => {
      readers += 1;
    };
    process.on("worker", count);
    const pages = await drain(exportsOf(zipOf({ "a.json": JSON.stringify([long]) })), [
      "conversations",
    ]);
    process.off("worker", count);
    expect(pages).toHaveLength(3);
    expect(readers).toBe(1);
  });

  test("a second import waits for the first one's export, so neither reads its own again", async () => {
    const long = (id: string) =>
      exportsOf(
        zipOf({
          "a.json": JSON.stringify([
            chat(id, {
              messages: Array.from({ length: 250 }, (_, index) =>
                message({ msg: `Line ${index}` }),
              ),
            }),
          ]),
        }),
      );
    const [first, second] = [long("chat-first"), long("chat-second")];
    const page = (credential: { exports: string }, cursor: SourceCursor | null) =>
      tawktoSource.page({ cursor, credential, bring: new Set(["conversations"]), http });
    let readers = 0;
    const count = () => {
      readers += 1;
    };
    process.on("worker", count);
    let { next } = await page(first, null);
    await expect(page(second, null)).rejects.toBeInstanceOf(RetryLater);
    // A check does not wait, and the first import carries on after it.
    await tawktoSource.check(second, http);
    while (next !== null) ({ next } = await page(first, next));
    expect(await drain(second, ["conversations"])).toHaveLength(3);
    process.off("worker", count);
    // The first import's, the check's, the first import's again, and the second import's.
    expect(readers).toBe(4);
  });

  test("a check of an import's own export does not keep the thread from an import that waits", async () => {
    const pages = (id: string) =>
      exportsOf(
        zipOf({
          "a.json": JSON.stringify([
            chat(id, {
              messages: Array.from({ length: 150 }, (_, index) =>
                message({ msg: `Line ${index}` }),
              ),
            }),
          ]),
        }),
      );
    const [stopped, waiting] = [pages("chat-stopped"), pages("chat-waiting")];
    // An import that was cancelled after its first page asks no more, and its thread still waits.
    const first = await tawktoSource.page({
      cursor: null,
      credential: stopped,
      bring: new Set(["conversations"]),
      http,
    });
    expect(first.next).not.toBeNull();
    await tawktoSource.check(stopped, http);
    expect(await drain(waiting, ["conversations"])).toHaveLength(2);
  });

  test("pages contacts 100 chats at a time and reads only what was asked", async () => {
    const many = Array.from({ length: 150 }, (_, index) => chat(`chat-${index}`));
    const pages = await drain(exportsOf(zipOf({ "a.json": JSON.stringify(many) })), ["contacts"]);
    expect(pages.map((page) => page.length)).toEqual([100, 50]);
    expect(pages.flat().every((item) => item.kind === "contact")).toBe(true);
  });

  test("a chat in two exports keeps its longer copy", async () => {
    const shorter = { ...refundChat, messages: refundChat.messages.slice(0, 2) };
    const pages = await drain(
      exportsOf(
        zipOf({ "a.json": JSON.stringify([shorter]) }),
        zipOf({ "b.json": JSON.stringify([refundChat]) }),
      ),
      ["conversations"],
    );
    const conversations = pages.flat().filter((item) => item.kind === "conversation");
    expect(conversations).toHaveLength(1);
    expect(pages.flat().filter((item) => item.kind === "message")).toHaveLength(5);
  });

  test("refuses files that are not a tawk.to export", async () => {
    const check = (exports: string) => tawktoSource.check({ exports }, http);
    await expect(check("not base64!")).rejects.toThrow(SourceError);
    await expect(check(Buffer.from("PK\u0003\u0004broken").toString("base64"))).rejects.toThrow(
      "damaged",
    );
    await expect(check(exportsOf(zipOf({ "a.json": "{" })).exports)).rejects.toThrow("not JSON");
    await expect(
      check(exportsOf(zipOf({ "a.json": JSON.stringify({ hello: 1 }) })).exports),
    ).rejects.toThrow("no tawk.to chats");
  });

  test("the exports of one import share one unzipped budget", async () => {
    const big = zipOf({ "a.json": `[${" ".repeat(60 * 1024 * 1024)}]` });
    expect(big.length).toBeLessThan(1024 * 1024);
    const check = (...zips: Buffer[]) => tawktoSource.check(exportsOf(...zips), http);
    await expect(check(big, zipOf({ "b.json": JSON.stringify([refundChat]) }))).resolves.toEqual(
      expect.objectContaining({ teammates: expect.any(Array) }),
    );
    await expect(check(big, big)).rejects.toThrow("more than Dinghy reads");
  });

  test("reads the export beside the server's other work, not in its way", async () => {
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    await tawktoSource.check(exportsOf(zipOf({ "a.json": JSON.stringify([refundChat]) })), http);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });

  test("stops unzipping past its limit", () => {
    const zip = zipOf({ "a.json": "x".repeat(10_000) });
    expect(unzip(zip, 10_000)[0]?.bytes.byteLength).toBe(10_000);
    expect(() => unzip(zip, 9_999)).toThrow("more than Dinghy reads");
  });
});
