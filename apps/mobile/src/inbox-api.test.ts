import { fetch } from "expo/fetch";
import { beforeEach, expect, test, vi } from "vitest";
import { DinghyApi, outdateAccounts } from "./api.ts";
import type { Me } from "./types.ts";
import { inboxLists } from "./use-inbox.ts";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const mockedFetch = vi.mocked(fetch);
const api = new DinghyApi({
  origin: "https://chat.example.com",
  session: "__Secure-better-auth.session_token=native-session",
  operator: { id: "operator", name: "Ana" },
  workspace: { id: "workspace", name: "Support" },
});
const conversation = {
  id: "conversation",
  updatedAt: "2026-11-25T00:00:00.000Z",
  visitor: { pictureUrl: null },
};
const answer = (body: unknown) => Response.json(body);

beforeEach(() => {
  mockedFetch.mockReset();
});

test("a phone keeps loaded filters and saved reply names within one workspace", async () => {
  const lists = inboxLists(api);
  mockedFetch.mockResolvedValueOnce(answer({ conversations: [conversation], hasMore: false }));
  const page = await lists.all.read({ changesAfter: "0" });
  lists.all.page = { ...page, checkOlderAt: 0 };
  expect(lists.mine.page).toBeNull();
  expect(lists.find("mine", conversation.id)?.id).toBe(conversation.id);
  expect(lists.all.page.conversations).toEqual(page.conversations);
  expect(inboxLists(api).find("all", conversation.id)).toBeUndefined();
});

test("the inbox loads one page at a time and sends the full cursor for more", async () => {
  mockedFetch
    .mockResolvedValueOnce(answer({ conversations: [conversation], hasMore: true, waiting: 5 }))
    .mockResolvedValueOnce(
      answer({ conversations: [{ ...conversation, id: "older" }], hasMore: false, waiting: 6 }),
    );
  const result = await api.conversations();
  expect(mockedFetch).toHaveBeenCalledTimes(1);
  expect(result.conversations.map((row) => row.id)).toEqual(["conversation"]);
  expect(result.hasMore).toBe(true);
  const next = await api.conversations({ before: conversation });
  expect(next.conversations.map((row) => row.id)).toEqual(["older"]);
  expect(result.waiting).toBe(5);
  const url = new URL(String(mockedFetch.mock.calls[1]?.[0]));
  expect(url.searchParams.get("beforeId")).toBe(conversation.id);
  expect(url.searchParams.get("beforeUpdatedAt")).toBe(conversation.updatedAt);
});

test.each([
  ["mine", "me"],
  ["unassigned", "none"],
] as const)("the %s filter applies before the phone pages", async (scope, value) => {
  mockedFetch.mockResolvedValueOnce(answer({ conversations: [], hasMore: false, waiting: 55 }));
  const result = await api.conversations({ changesAfter: "2.7" }, scope);
  const url = new URL(String(mockedFetch.mock.calls[0]?.[0]));
  expect(url.searchParams.get("assignee")).toBe(value);
  expect(url.searchParams.get("changesAfter")).toBe("2.7");
  expect(result.waiting).toBe(55);
});

test("thread refresh applies edited messages and retains the unchanged history", async () => {
  const older = { id: "older", seq: "1", kind: "text", body: "Before" };
  const latest = { id: "newer", seq: "2", kind: "text", body: "Unchanged" };
  mockedFetch
    .mockResolvedValueOnce(
      answer({
        conversation,
        messages: [older, latest],
        hasMore: false,
        sync: { cursor: "1.2", resync: false },
      }),
    )
    .mockResolvedValueOnce(
      answer({
        conversation,
        messages: [{ ...older, body: "Edited" }],
        hasMore: false,
        sync: { cursor: "1.3", resync: false },
      }),
    );
  const result = await api.thread(conversation.id, await api.thread(conversation.id));
  expect(result.messages.map((message) => message.body)).toEqual(["Edited", "Unchanged"]);
  const url = new URL(String(mockedFetch.mock.calls[1]?.[0]));
  expect(url.searchParams.get("changesAfter")).toBe("1.2");
});

test("a phone retries an interrupted load from its cache and drops all earlier pages on restore", async () => {
  const page = (cursor: string, hasMore = false, resync = false) =>
    answer({
      conversation,
      messages: [{ id: cursor, seq: cursor.split(".")[1], kind: "text", body: cursor }],
      hasMore,
      sync: { cursor, resync },
    });
  mockedFetch
    .mockResolvedValueOnce(page("1.8"))
    .mockResolvedValueOnce(page("1.9", true))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(page("1.9", true))
    .mockResolvedValueOnce(page("2.1", true, true))
    .mockResolvedValueOnce(page("2.2"));
  const cached = await api.thread(conversation.id);
  await expect(api.thread(conversation.id, cached)).rejects.toThrow();
  expect(cached.messages.map((one) => one.id)).toEqual(["1.8"]);
  const restored = await api.thread(conversation.id, cached);
  expect(restored.messages.map((one) => one.id)).toEqual(["2.1", "2.2"]);
  expect(restored.conversation.subject).toBe("2.1");
  expect(
    mockedFetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.get("changesAfter")),
  ).toEqual(["0", "1.8", "1.9", "1.8", "1.9", "2.1"]);
});

test("a server that stops sending change cursors mid-load restarts at the first message", async () => {
  const first = { id: "first", seq: "1", kind: "text", body: "First" };
  const last = { id: "last", seq: "9", kind: "text", body: "Last" };
  mockedFetch
    .mockResolvedValueOnce(
      answer({
        conversation,
        messages: [last],
        hasMore: true,
        sync: { cursor: "1.9", resync: false },
      }),
    )
    .mockImplementation(async (input) => {
      // This server ignores changesAfter and pages in display order.
      const after = new URL(String(input)).searchParams.get("after") ?? "0";
      if (after === "0") return answer({ conversation, messages: [first], hasMore: true });
      return answer({ conversation, messages: after === "1" ? [last] : [], hasMore: false });
    });
  const result = await api.thread(conversation.id);
  expect(result.messages).toEqual([first, last]);
  expect(result.sync).toBeUndefined();
  expect(mockedFetch).toHaveBeenCalledTimes(3);
});

test("the waiting counts come back by workspace", async () => {
  mockedFetch.mockResolvedValueOnce(
    answer({
      workspaces: [
        { workspaceId: "a", waiting: 2 },
        { workspaceId: "b", waiting: 0 },
      ],
    }),
  );
  expect(await api.waitingByWorkspace()).toEqual({ a: 2, b: 0 });
  expect(String(mockedFetch.mock.calls[0]?.[0])).toBe(
    "https://chat.example.com/v1/operator/waiting",
  );
});

test("each account is heard of, but not one that waits for the second sign-in step", async () => {
  const onAccount = vi.fn();
  const own = new DinghyApi(
    {
      origin: "https://chat.example.com",
      session: "",
      operator: { id: "operator", name: "Ana" },
      workspace: { id: "workspace", name: "Support" },
    },
    onAccount,
  );
  // It names no workspace, which would clear every unsent reply on the phone.
  mockedFetch.mockResolvedValueOnce(answer({ twoFactor: "required", workspaces: [] }));
  await expect(own.me()).rejects.toMatchObject({ status: 401 });
  expect(onAccount).not.toHaveBeenCalled();

  mockedFetch.mockResolvedValueOnce(answer({ twoFactor: "on", workspaces: [] }));
  await own.me();
  expect(onAccount).toHaveBeenCalledOnce();
});

const support = { workspaceId: "support", name: "Support" };
const sales = { workspaceId: "sales", name: "Sales" };
const names = (account: Me) => account.workspaces.map((item) => item.workspaceId);

/** Asks for the account, and answers without Sales only after `meanwhile`. */
async function askTooEarly(meanwhile: (apiIn: (id: string) => DinghyApi) => Promise<unknown>) {
  const heard: string[][] = [];
  const apiIn = (id: string) =>
    new DinghyApi(
      {
        origin: "https://chat.example.com",
        session: "",
        operator: { id: "operator", name: "Ana" },
        workspace: { id, name: id },
      },
      (account) => heard.push(names(account)),
    );
  const own = apiIn("support");
  const before = Promise.withResolvers<Response>();
  mockedFetch.mockReturnValueOnce(before.promise as never);
  mockedFetch.mockImplementation(async () => answer({ workspaces: [support, sales] }) as never);
  const early = own.me();
  await meanwhile(apiIn);
  before.resolve(answer({ workspaces: [support] }));
  return { account: names(await early), heard };
}

// Each open workspace has its own API, and the operator can open Sales before the answer comes.
test.each(["support", "sales"])(
  "an account that a newer one from %s overtook is asked for again, so nothing acts on the old one",
  async (id) => {
    const { account, heard } = await askTooEarly((apiIn) => apiIn(id).me());
    expect(account).toEqual(["support", "sales"]);
    expect(heard).not.toContainEqual(["support"]);
  },
);

test("an account asked for before an alert's reply cannot clear that reply", async () => {
  const { account, heard } = await askTooEarly(async () => outdateAccounts());
  expect(account).toEqual(["support", "sales"]);
  expect(heard).toEqual([["support", "sales"]]);
});
