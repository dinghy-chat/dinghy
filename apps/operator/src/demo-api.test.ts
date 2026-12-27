import { readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { loadTexts } from "../../../packages/widget/src/locale.ts";
import { LOCALES } from "../../../packages/widget/src/shared.ts";
import { workspaceApi } from "./api.ts";

const network = vi.fn<typeof fetch>();
let api: ReturnType<typeof workspaceApi>;

beforeAll(async () => {
  vi.stubGlobal("location", { origin: "https://dinghy.chat" });
  vi.stubGlobal("fetch", network);
  // The app follows the browser's history from its first import.
  vi.stubGlobal("history", { state: null });
  vi.stubGlobal("addEventListener", () => {});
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

test("a wide screen starts with a chat that has a photo and a draft, and a phone with the list", async () => {
  const { firstAddress, WORKSPACE_ID } = await import("./demo-story.ts");
  const asked = new URL(firstAddress(true), location.origin).searchParams;
  expect(asked.get("workspace")).toBe(WORKSPACE_ID);

  const id = asked.get("conversation") ?? "";
  expect((await list()).conversations.map((one) => one.id)).toContain(id);
  const { messages } = await newest(id);
  expect(messages.map((one) => one.attachment?.type)).toContain("image");
  const { drafts } = await import("./demo-settings.ts");
  expect(drafts.map((one) => one.conversationId)).toContain(id);

  expect(firstAddress(false)).toBe("/");
});

test("the team shares the chats, with pictures and files in them", async () => {
  const { members } = await api.members();
  expect(members.map((one) => one.pictureUrl)).not.toContain(null);

  const handlers = new Set<string>();
  const kinds = new Set<string>();
  for (const { id, assigneeOperatorId } of (await list()).conversations) {
    if (assigneeOperatorId !== null) handlers.add(assigneeOperatorId);
    for (const { attachment } of (await newest(id)).messages)
      if (attachment !== null) kinds.add(attachment.type);
  }
  expect(handlers.size).toBeGreaterThanOrEqual(3);
  expect([...kinds].sort()).toEqual(["file", "image"]);
});

test("every picture and file that the demo names exists", async () => {
  const files = readdirSync(new URL("../demo-files/", import.meta.url));
  const { members } = await api.members();
  const named = [members, await api.widget()].map((one) => JSON.stringify(one));
  for (const { id } of (await list()).conversations) named.push(JSON.stringify(await newest(id)));
  const urls = named.join().match(/\/assets\/demo\/[^"?]+/g) ?? [];
  expect(urls.length).toBeGreaterThan(members.length);
  for (const url of urls) expect(files).toContain(url.replace("/assets/demo/", ""));
});

test("campaigns have results that add up", async () => {
  const { campaigns } = await api.campaigns();
  expect(new Set(campaigns.map((one) => one.status)).size).toBeGreaterThanOrEqual(3);
  for (const { id } of campaigns) {
    const { variants } = await api.campaignResults(id);
    for (const { sent, read, replied } of variants) {
      expect(read).toBeLessThanOrEqual(sent);
      expect(replied).toBeLessThanOrEqual(read);
    }
  }
});

test("each page of settings has something to show", async () => {
  expect((await api.widget()).logoUrl).not.toBeNull();
  expect(await api.businessHours()).not.toBeNull();
  const lists = await Promise.all([
    api.articles().then((one) => one.articles),
    api.savedReplies().then((one) => one.savedReplies),
    api.labels().then((one) => one.labels),
    api.invites().then((one) => one.invites),
    api.apiKeys().then((one) => one.apiKeys),
    api.webhooks().then((one) => one.webhooks),
    api.imports().then((one) => one.imports),
    api.blockedVisitors(0).then((one) => one.visitors),
    api.audit(null).then((one) => one.entries),
  ]);
  for (const one of lists) expect(one.length).toBeGreaterThan(0);
});

test("the widget's preview has its texts in every language", async () => {
  const titles = await Promise.all(
    LOCALES.filter((one) => one !== "en").map(
      async (one) => (await loadTexts("/widget/", one)).title,
    ),
  );
  expect(titles).not.toContain(undefined);
  expect(new Set(titles).size).toBe(titles.length);
  expect(network).not.toHaveBeenCalled();
});

test("a contact has details and the pages they opened", async () => {
  const { conversations } = await list();
  const known = conversations.find((one) => one.visitor.name === "Elena Rossi");
  const contact = await api.contact(known?.visitor.id ?? "");
  expect(Object.keys(contact.attributes ?? {})).toEqual(
    expect.arrayContaining(["plan", "orders", "spent", "since"]),
  );
  expect(contact.pages.length).toBeGreaterThan(2);
});

test("a draft from Claude goes out as a reply, once", async () => {
  const { conversations } = await list();
  for (const { id } of conversations) {
    const [draft] = (await api.drafts(id)).drafts;
    if (draft === undefined) continue;
    await api.sendDraft(id, draft.id);
    expect((await newest(id)).messages.at(-1)?.body).toBe(draft.body);
    expect((await api.drafts(id)).drafts).toEqual([]);
    return;
  }
  expect.unreachable("no chat has a draft");
});

test("a reply takes the chat, and the visitor answers it once, over the stream", async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  try {
    const { conversations, waiting } = await list("&queue=waiting");
    const id = conversations[0]?.id ?? "";
    const heard: [string, string | null, boolean][] = [];
    const typed: string[] = [];
    const stream = api
      .stream(null, stop.signal, {
        change: (_, kind, conversationId, fromVisitor) =>
          heard.push([kind, conversationId, fromVisitor]),
        ready: () => {},
        resync: () => {},
        notice: (notice) => {
          if (notice.kind === "typing" && notice.draft) typed.push(notice.draft);
        },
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
    // The inbox shows the answer as the visitor types it, and then the whole of it.
    const text = answer.messages[0]?.body ?? "";
    expect(typed).toEqual(Array.from(text, (_, index) => text.slice(0, index + 1)));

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

test("an action that the demo leaves out says so, and not as an error", async () => {
  const { signOut } = await import("./session.ts");
  const { pauseBots } = await import("./bots.tsx");
  const { Toaster } = await import("./toast.tsx");
  const { ErrorNote, failureText } = await import("./ui.tsx");
  const notDone = () => expect.unreachable("the demo did it");

  for (const act of [() => signOut(notDone), () => pauseBots(api, true, notDone)]) {
    await act();
    const shown = renderToStaticMarkup(createElement(Toaster));
    expect(shown).toContain("This is turned off in the demo.");
    expect(shown).not.toContain("bad-toast");
  }

  const refusal = await api.deleteWorkspace("Harbor Coffee").catch((error: unknown) => error);
  const note = renderToStaticMarkup(createElement(ErrorNote, { text: failureText(refusal, {}) }));
  expect(note).toContain("This is turned off in the demo.");
  expect(note).not.toContain("bad");
});
