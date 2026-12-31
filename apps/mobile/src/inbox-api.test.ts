import { fetch } from "expo/fetch";
import { beforeEach, expect, test, vi } from "vitest";
import { nextInboxPage, refreshInboxPages } from "../../operator/src/inbox-pages.ts";
import { DinghyApi, NoOlderPagesError, outdateAccounts } from "./api.ts";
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

test("loaded conversations are shared across filters only in the same workspace", async () => {
  const lists = inboxLists(api);
  mockedFetch.mockResolvedValueOnce(answer({ conversations: [conversation], hasMore: false }));
  const page = await lists.all.read({ changesAfter: "0" });
  lists.all.page = { ...page, checkOlderAt: 0 };
  expect(lists.mine.page).toBeNull();
  expect(lists.find("mine", conversation.id)?.id).toBe(conversation.id);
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

const threadPage = (cursor: string, hasMore = false, resync = false) =>
  answer({
    conversation,
    messages: [{ id: cursor, seq: cursor.split(".")[1], kind: "text", body: cursor }],
    hasMore,
    sync: { cursor, resync },
  });
const asked = (name: string) =>
  mockedFetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.get(name));

test("a conversation opens with one request for its newest page", async () => {
  mockedFetch.mockResolvedValueOnce(threadPage("1.9", true));
  const opened = await api.thread(conversation.id);
  expect(opened).toMatchObject({ startsOver: true, hasMore: true, sync: { cursor: "1.9" } });
  expect(asked("before")).toEqual(["end"]);
});

test("a phone retries interrupted changes from its cursor and starts over on restore", async () => {
  mockedFetch
    .mockResolvedValueOnce(threadPage("1.9", true))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(threadPage("1.9", true))
    .mockResolvedValueOnce(threadPage("2.1", true, true))
    .mockResolvedValueOnce(threadPage("2.2"));
  await expect(api.thread(conversation.id, "1.8")).rejects.toThrow();
  const restored = await api.thread(conversation.id, "1.8");
  expect(restored.messages.map((one) => one.id)).toEqual(["2.1", "2.2"]);
  expect(restored).toMatchObject({ startsOver: true, hasMore: false });
  expect(asked("changesAfter")).toEqual(["1.8", "1.9", "1.8", "1.9", "2.1"]);
});

test("a server that ignores the newest page sends the whole conversation", async () => {
  const first = { id: "first", seq: "1", kind: "text", body: "First" };
  const last = { id: "last", seq: "9", kind: "text", body: "Last" };
  // It pages in display order, with no cursor.
  mockedFetch.mockImplementation(async (input) => {
    const after = new URL(String(input)).searchParams.get("after") ?? "0";
    return after === "0"
      ? answer({ conversation, messages: [first], hasMore: true })
      : answer({ conversation, messages: [last], hasMore: false });
  });
  const result = await api.thread(conversation.id);
  expect(result.messages).toEqual([first, last]);
  expect(result).toMatchObject({ startsOver: true, hasMore: false });
  expect(asked("before")).toEqual(["end", null, null]);
  await expect(api.olderMessages(conversation.id, "1")).rejects.toThrow(NoOlderPagesError);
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

test("Longest wait pages by queue time and reorders changed chats without touching All chats", async () => {
  const oldest = { ...conversation, id: "first", queueAt: "2026-11-24T00:00:00.000Z" };
  const newer = { ...conversation, id: "second", queueAt: "2026-11-24T01:00:00.000Z" };
  const answered = { ...oldest, queueAt: "9900-01-01T00:00:00.000Z" };
  mockedFetch
    .mockResolvedValueOnce(
      answer({
        conversations: [oldest],
        hasMore: true,
        snoozeEndsInMs: null,
        sync: { cursor: "1.2" },
      }),
    )
    .mockResolvedValueOnce(answer({ conversations: [newer], hasMore: false }))
    .mockResolvedValueOnce(
      answer({
        conversations: [answered],
        hasMore: false,
        sync: { cursor: "1.3", changed: ["first"] },
      }),
    )
    .mockResolvedValueOnce(answer({ conversations: [conversation], hasMore: false }));
  const lists = inboxLists(api);
  const read = lists.wait.read;
  const first = await refreshInboxPages(null, 1, read, () => false, false);
  const second = await nextInboxPage(first, read);
  expect(second.conversations.map((row) => row.id)).toEqual(["first", "second"]);
  lists.wait.page = await refreshInboxPages(second, 1, read, () => false, true);
  expect(lists.wait.page.conversations.map((row) => row.id)).toEqual(["second", "first"]);
  expect(lists.all.page).toBeNull();
  await lists.all.read({ changesAfter: "0" });
  expect(asked("sort")).toEqual(["wait", "wait", "wait", null]);
  expect(asked("status")).toEqual(["open", "open", "open", "open"]);
  expect(asked("beforeUpdatedAt")[1]).toBe(oldest.queueAt);
  expect(asked("beforeId")[1]).toBe("first");
  expect(asked("changedOnly")[2]).toBe("true");
  expect(asked("changesAfter")[2]).toBe("1.2");
});

test("a server that ignores wait order cannot pass off newest activity as longest wait", async () => {
  mockedFetch.mockResolvedValueOnce(answer({ conversations: [conversation] }));
  await expect(inboxLists(api).wait.read({ changesAfter: "0" })).rejects.toThrow("Update Dinghy");
});

test("imported contacts have their own workspace list and history link", async () => {
  const contacts = [{ id: "id", source: "crisp" }];
  mockedFetch
    .mockResolvedValueOnce(answer({ contacts, next: "cursor" }))
    .mockResolvedValueOnce(answer({ contacts: [], next: null }));
  const page = await api.importedContacts(" Ada & Jo ", null);
  expect(page.contacts).toEqual(contacts);
  await api.importedContacts(" Ada & Jo ", page.next);
  expect(asked("q")).toEqual(["Ada & Jo", "Ada & Jo"]);
  expect(asked("before")).toEqual([null, "cursor"]);
  for (const [url] of mockedFetch.mock.calls) {
    expect(new URL(String(url)).pathname).toBe(
      "/v1/operator/workspaces/workspace/imported-contacts",
    );
  }
  expect(api.importedContactLink("id")).toBe(
    "https://chat.example.com/contacts/imported-id?workspace=workspace",
  );
});
