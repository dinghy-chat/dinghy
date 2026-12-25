import { fetch } from "expo/fetch";
import { beforeEach, expect, test, vi } from "vitest";
import { ConnectionError, DinghyApi } from "./api.ts";
import { needsRenewal } from "./thread-history.ts";
import type { Conversation, Message, Thread } from "./types.ts";
import { useConversation } from "./use-conversation.ts";

// The hook runs once, on the real API and a server that pages as the real one does.
const hooks = vi.hoisted(() => ({ stored: [] as unknown[] }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    let current = initial;
    const set = (next: unknown) => {
      current = typeof next === "function" ? next(current) : next;
      hooks.stored.push(current);
    };
    return [initial, set];
  },
  useRef: (current: unknown) => ({ current }),
  useMemo: (make: () => unknown) => make(),
  useCallback: (callback: unknown) => callback,
  useEffect: () => undefined,
}));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Keyboard: { dismiss: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("./notifications", () => ({ dismissAlerts: vi.fn(async () => undefined) }));
vi.mock("../outbox", () => ({
  createOutbox: () => ({ getDraft: () => ({ body: "", removedLinks: [] }), list: () => [] }),
}));

const PAGE = 100;
type Row = { id: string; seq: number; changedSeq: number; body: string };

/** One server's messages. `version` picks what an older release understands. */
class Server {
  rows: Row[] = [];
  seq = 0;
  generation = 1;
  asked: string[] = [];
  read: string[] = [];
  /** The next answer to a request that this accepts waits for the promise. */
  held: { accepts(query: string): boolean; until: Promise<unknown> } | null = null;

  constructor(
    count: number,
    readonly version: "current" | "0.76" | "0.59.0" = "current",
  ) {
    for (let n = 0; n < count; n += 1) this.add();
  }
  add(body = "Hello") {
    this.seq += 1;
    this.rows.push({ id: `m${this.seq}`, seq: this.seq, changedSeq: this.seq, body });
  }
  edit(id: string, body: string) {
    this.seq += 1;
    this.rows = this.rows.map((row) =>
      row.id === id ? { ...row, body, changedSeq: this.seq } : row,
    );
  }
  page(query: URLSearchParams) {
    const before = this.version === "current" ? query.get("before") : null;
    const changes = this.version === "0.59.0" ? null : query.get("changesAfter");
    const [generation, after] = (changes === null || changes === "0" ? "1.0" : changes).split(".");
    const resync = changes !== null && changes !== "0" && generation !== String(this.generation);
    const from = changes !== null ? (resync ? 0 : Number(after)) : Number(query.get("after") ?? 0);
    const place = (row: Row) => (changes === null ? row.seq : row.changedSeq);
    let rows = this.rows
      .filter((row) =>
        before === null ? place(row) > from : before === "end" || row.seq < Number(before),
      )
      .sort((a, b) => place(a) - place(b));
    const hasMore = rows.length > PAGE;
    rows = before === null ? rows.slice(0, PAGE) : rows.slice(-PAGE);
    const last = rows.at(-1);
    const cursor = before === "end" ? this.seq : last === undefined ? from : place(last);
    return {
      conversation: { id: "chat", subject: null, visitor: { id: "visitor", pictureUrl: null } },
      messages: rows.map(({ id, seq, body }) => ({
        id,
        seq: String(seq),
        conversationId: "chat",
        kind: "text",
        deleted: false,
        body,
      })),
      hasMore,
      ...((before === "end" || changes !== null) && {
        sync: { cursor: `${this.generation}.${cursor}`, resync },
      }),
      visitorOnline: null,
      receipts: { readSeq: "0", emails: [], notEmailed: [] },
    };
  }
  async answer(input: string, init?: { body?: unknown }) {
    const url = new URL(input);
    if (url.pathname.endsWith("/read")) {
      this.read.push(JSON.parse(String(init?.body)).seq);
      return Response.json({ ok: true });
    }
    const query = url.searchParams;
    this.asked.push(query.toString());
    const answer = this.page(query);
    const { held } = this;
    if (held?.accepts(query.toString())) {
      this.held = null;
      await held.until;
    }
    return Response.json(answer);
  }
}

const saved = new Map<string, Thread>();
const failures: unknown[] = [];

function phone(server: Server) {
  vi.mocked(fetch).mockImplementation(
    (input, init) => server.answer(String(input), init as { body?: unknown }) as never,
  );
  const session = {
    origin: "https://chat.example.com",
    session: "",
    operator: { id: "me", name: "Me" },
    workspace: { id: "workspace", name: "Support" },
  };
  const scopeRef = { current: "scope" };
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  const hook = useConversation({
    session,
    api: new DinghyApi(session),
    cache: {
      thread: (id: string) => saved.get(id) ?? null,
      saveThread: (id: string, thread: Thread) => saved.set(id, structuredClone(thread)),
      dropThread: (id: string) => saved.delete(id),
    } as never,
    scopeKey: "scope",
    scopeRef,
    findConversation: () => undefined,
    markRead: vi.fn(),
    refreshInbox: async () => undefined,
    handleFailure: async (failure) => void failures.push(failure),
    setError: vi.fn(),
    isForeground: true,
    isOffline: false,
    isLive: true,
    setOffline: vi.fn(),
  });
  return { ...hook, scopeRef, open: (id = "chat") => hook.openConversation(chat(id)) };
}
const chat = (id: string) => ({ id }) as Conversation;

const shown = () =>
  hooks.stored
    .filter(
      (value): value is Thread =>
        typeof value === "object" && value !== null && "messages" in value,
    )
    .at(-1);
const ids = () => shown()?.messages.map((message) => message.id) ?? [];
const idsFrom = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => `m${first + index}`);
const bodyOf = (id: string) => shown()?.messages.find((message) => message.id === id)?.body;
const older = () =>
  hooks.stored.filter((value) => ["ready", "loading", "failed"].includes(value as string)).at(-1);

beforeEach(() => {
  hooks.stored = [];
  saved.clear();
  failures.length = 0;
  vi.useRealTimers();
});

test("a long conversation opens and is marked read with one page", async () => {
  const server = new Server(5000);
  phone(server).open();
  await vi.waitFor(() => expect(server.read).toEqual(["5000"]));
  expect(server.asked).toEqual(["before=end"]);
  expect(ids()).toEqual(idsFrom(4901, 5000));
  expect(shown()?.hasMore).toBe(true);
  // Its first words are not here yet, so these are not its subject.
  expect(shown()?.conversation.subject).toBeNull();
});

test("a busy conversation on a slow network is marked read, though each message starts a load", async () => {
  const server = new Server(150);
  const slow = Promise.withResolvers<void>();
  const { open, loadThread } = phone(server);
  server.held = { accepts: () => true, until: slow.promise };
  open();
  server.add("While it loads");
  const live = Promise.withResolvers<void>();
  server.held = { accepts: () => true, until: live.promise };
  const second = loadThread("chat", false);
  slow.resolve();
  await vi.waitFor(() => expect(server.read).toEqual(["150"]));
  live.resolve();
  await second;
  await vi.waitFor(() => expect(server.read).toEqual(["150", "151"]));
  expect(ids()).toEqual(idsFrom(51, 151));
});

test("an answer that a newer one overtook changes nothing", async () => {
  const server = new Server(10);
  const { open, loadThread } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(10));
  server.edit("m3", "First edit");
  const slow = Promise.withResolvers<void>();
  server.held = { accepts: () => true, until: slow.promise };
  const first = loadThread("chat", false);
  server.edit("m3", "Second edit");
  await loadThread("chat", false);
  slow.resolve();
  await first;
  expect(bodyOf("m3")).toBe("Second edit");
});

test("older pages reach the first message, once each, and give the subject", async () => {
  const server = new Server(250);
  const { open, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  await Promise.all([loadOlder("chat"), loadOlder("chat")]);
  expect(ids()).toEqual(idsFrom(51, 250));
  await loadOlder("chat");
  expect(ids()).toEqual(idsFrom(1, 250));
  expect(shown()).toMatchObject({ hasMore: false, conversation: { subject: "Hello" } });
  await loadOlder("chat");
  expect(server.asked).toEqual(["before=end", "before=151", "before=51"]);
});

test("a find reads several pages and shows them together", async () => {
  const server = new Server(450);
  const { open, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  const drawn = hooks.stored.length;
  await loadOlder("chat", 10);
  expect(ids()).toEqual(idsFrom(1, 450));
  expect(server.asked).toHaveLength(5);
  expect(hooks.stored.slice(drawn).filter((value) => typeof value === "object")).toHaveLength(1);
});

test("a new message and an edit arrive while an older page is slow, and the edit stays", async () => {
  const server = new Server(250);
  const { open, loadThread, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  const slow = Promise.withResolvers<void>();
  server.held = { accepts: (query) => query.startsWith("before"), until: slow.promise };
  const page = loadOlder("chat");
  server.edit("m100", "Edited");
  server.add("New");
  await loadThread("chat", false);
  // The edited message has a gap under it until its page comes.
  expect(ids()).toEqual([...idsFrom(151, 250), "m252"]);
  slow.resolve();
  await page;
  expect(ids()).toEqual([...idsFrom(51, 250), "m252"]);
  expect(bodyOf("m100")).toBe("Edited");
});

test("an edit of a message that is not loaded comes with its page", async () => {
  const server = new Server(250);
  const { open, loadThread, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  server.edit("m60", "Edited");
  await loadThread("chat", false);
  expect(ids()).toEqual(idsFrom(151, 250));
  await loadOlder("chat");
  expect(bodyOf("m60")).toBe("Edited");
});

test("a retried reply that the server took long ago shows with its page, not above a gap", async () => {
  const server = new Server(250);
  const { open, keepMessage, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  keepMessage({ id: "m60", seq: "60", conversationId: "chat" } as Message);
  expect(ids()).toEqual(idsFrom(151, 250));
  await loadOlder("chat");
  expect(ids()).toEqual(idsFrom(51, 250));
});

test("a stored part of a conversation opens with its changes alone, and pages on from there", async () => {
  const server = new Server(500);
  const first = phone(server);
  first.open();
  await vi.waitFor(() => expect(saved.get("chat")?.messages).toHaveLength(100));
  for (let page = 0; page < 2; page += 1) await first.loadOlder("chat");
  // Two pages are stored. The third would only make each save slower.
  expect(saved.get("chat")).toMatchObject({ hasMore: true, sync: { cursor: "1.500" } });
  expect(saved.get("chat")?.messages).toHaveLength(200);

  // The app starts again.
  server.add("New");
  server.asked = [];
  const { open, loadOlder } = phone(server);
  open();
  expect(ids()).toEqual(idsFrom(301, 500));
  await vi.waitFor(() => expect(ids()).toEqual(idsFrom(301, 501)));
  await loadOlder("chat");
  expect(ids()).toEqual(idsFrom(201, 501));
  expect(server.asked).toEqual(["changesAfter=1.500", "before=301"]);
});

test("a copy from a while ago shows at once, and its newest page replaces it", async () => {
  const server = new Server(300);
  const first = phone(server);
  first.open();
  await vi.waitFor(() => expect(saved.has("chat")).toBe(true));
  const kept = saved.get("chat") as Thread;
  saved.set("chat", { ...kept, refreshedAt: Date.now() - 11 * 60_000 });
  // More than a page of changes since, so continuing from the old copy would cost more.
  for (let n = 0; n < 150; n += 1) server.add();
  server.asked = [];
  phone(server).open();
  expect(ids()).toEqual(idsFrom(201, 300));
  await vi.waitFor(() => expect(ids()).toEqual(idsFrom(351, 450)));
  expect(server.asked).toEqual(["before=end"]);
});

test("a conversation open for long renews its attachments and keeps the pages above", async () => {
  const server = new Server(250);
  const { open, loadThread, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  await loadOlder("chat");
  server.asked = [];
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
  await loadThread("chat", false);
  const renewed = ["changesAfter=1.250", "before=251", "before=151"];
  await vi.waitFor(() => expect(server.asked).toEqual(renewed));
  await vi.waitFor(() => expect(needsRenewal(shown() as Thread)).toBe(false));
  expect(ids()).toEqual(idsFrom(51, 250));
  await loadThread("chat", false);
  expect(server.asked).toHaveLength(4);
});

test("a restored server replaces the messages, and an older page on its way is dropped", async () => {
  const server = new Server(250);
  const { open, loadThread, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  const slow = Promise.withResolvers<void>();
  server.held = { accepts: (query) => query.startsWith("before"), until: slow.promise };
  const page = loadOlder("chat");
  server.generation = 2;
  server.rows = server.rows.slice(0, 180);
  await loadThread("chat", false);
  slow.resolve();
  await page;
  expect(ids()).toEqual(idsFrom(1, 180));
  expect(older()).toBe("ready");
});

test("a connection that drops in an older page keeps what is loaded, and the page loads later", async () => {
  const server = new Server(250);
  const { open, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  vi.mocked(fetch).mockRejectedValueOnce(new Error("Network lost"));
  await loadOlder("chat");
  expect(failures).toEqual([expect.any(ConnectionError)]);
  expect(older()).toBe("ready");
  expect(ids()).toEqual(idsFrom(151, 250));
  await loadOlder("chat");
  expect(ids()).toEqual(idsFrom(51, 250));
});

test("a server error in an older page waits for the operator to retry", async () => {
  const server = new Server(250);
  const { open, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 500 }) as never);
  await loadOlder("chat");
  expect(older()).toBe("failed");
});

test("a page for a conversation that closed or signed out goes nowhere", async () => {
  const server = new Server(250);
  const { open, loadOlder, scopeRef } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  for (const leave of [() => open("other"), () => (scopeRef.current = "")]) {
    const slow = Promise.withResolvers<void>();
    server.held = { accepts: (query) => /before=\d/.test(query), until: slow.promise };
    open();
    const page = loadOlder("chat");
    leave();
    slow.resolve();
    await page;
    expect(saved.get("chat")?.messages).toHaveLength(100);
    expect(shown()?.messages.length ?? 0).toBeLessThanOrEqual(100);
  }
});

test.each(["0.76", "0.59.0"] as const)(
  "server %s, which has no older pages, loads the whole conversation",
  async (version) => {
    const server = new Server(250, version);
    const { open, loadThread } = phone(server);
    open();
    await vi.waitFor(() => expect(server.read).toEqual(["250"]));
    expect(ids()).toEqual(idsFrom(1, 250));
    server.add("New");
    await loadThread("chat", false);
    expect(ids()).toEqual(idsFrom(1, 251));
    // Its attachments renew with a whole load, as the app always did there.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    await loadThread("chat", false);
    await vi.waitFor(async () => {
      await loadThread("chat", false);
      expect(needsRenewal(shown() as Thread)).toBe(false);
    });
    expect(ids()).toEqual(idsFrom(1, 251));
  },
);

test("a server that lost its older pages starts the history over", async () => {
  const server = new Server(250);
  const { open, loadOlder } = phone(server);
  open();
  await vi.waitFor(() => expect(ids()).toHaveLength(100));
  const old = new Server(250, "0.76");
  // Positions start at 1, so its first page reaches the one asked for.
  vi.mocked(fetch).mockImplementation((input) => old.answer(String(input)) as never);
  await loadOlder("chat");
  await loadOlder("chat");
  await loadOlder("chat");
  expect(ids()).toEqual(idsFrom(1, 250));
});
