import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { workspaceApi } from "./api.ts";

const network = vi.fn<typeof fetch>();
let api: ReturnType<typeof workspaceApi>;

beforeAll(async () => {
  vi.stubGlobal("location", { origin: "https://dinghy.chat" });
  vi.stubGlobal("fetch", network);
  await import("./demo-api.ts");
  const { WORKSPACE_ID } = await import("./demo-story.ts");
  api = workspaceApi(WORKSPACE_ID);
});
afterAll(() => vi.unstubAllGlobals());

const list = async (query = "") => {
  const { WORKSPACE_ID } = await import("./demo-story.ts");
  const response = await fetch(
    `/v1/operator/workspaces/${WORKSPACE_ID}/conversations?status=open${query}`,
  );
  return (await response.json()) as Awaited<ReturnType<typeof api.list>>;
};
/** The newest page, as a thread asks for it when it opens. */
const newest = (id: string) => api.messages(id, { before: "end" });

test("the inbox opens with people waiting, and each thread has its messages", async () => {
  const { conversations, waiting } = await list();
  expect(waiting).toBeGreaterThan(0);
  for (const { id, lastMessage } of conversations) {
    const { messages } = await newest(id);
    expect(messages.findIndex((one) => one.body === lastMessage?.body)).toBeGreaterThanOrEqual(0);
  }
});

test("a reply takes the chat, and the visitor answers it once, over the stream", async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  try {
    const { conversations, waiting } = await list("&queue=waiting");
    const id = conversations[0]?.id ?? "";
    const heard: [string, string | null, boolean][] = [];
    const stream = api
      .stream(null, stop.signal, {
        change: (_, kind, conversationId, fromVisitor) =>
          heard.push([kind, conversationId, fromVisitor]),
        ready: () => {},
        resync: () => {},
        notice: () => {},
      })
      .catch(() => null);
    const send = (body: string) =>
      api.reply(id, crypto.randomUUID(), body, undefined, false, [], undefined);
    await send("On its way.");
    expect((await list()).waiting).toBe(waiting - 1);
    const { sync, conversation } = await newest(id);
    expect(conversation.assigneeOperatorId).not.toBeNull();

    await vi.advanceTimersByTimeAsync(10_000);
    const answer = await api.messages(id, { changesAfter: sync?.cursor ?? "" });
    expect(answer.messages.map((one) => one.fromVisitor)).toEqual([true]);
    expect(heard).toContainEqual(["message.created", id, true]);

    await send("You are welcome.");
    await vi.advanceTimersByTimeAsync(10_000);
    const last = (await newest(id)).messages.at(-1);
    expect(last?.body).toBe("You are welcome.");
    stop.abort();
    await stream;
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a closed chat leaves the open list, and search finds it", async () => {
  const { conversations } = await list();
  const row = conversations.find((one) => one.visitor.name !== null);
  await api.setStatus(row?.id ?? "", "closed");
  expect((await list()).conversations.map((one) => one.id)).not.toContain(row?.id);
  const found = await api.search(row?.visitor.name ?? "", new AbortController().signal);
  expect(found.conversations.map((one) => one.id)).toContain(row?.id);
});

test("what the demo leaves out is refused, with its own text, and never sent", async () => {
  await expect(api.deleteWorkspace("Harbor Coffee")).rejects.toMatchObject({
    code: "off_in_demo",
  });
  expect(network).not.toHaveBeenCalled();
});
