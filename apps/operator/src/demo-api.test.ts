import { readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadTexts } from "../../../packages/widget/src/locale.ts";
import { LOCALES } from "../../../packages/widget/src/shared.ts";
import { getWaiting, type Queue, type WorkspaceApi } from "./api.ts";
import { contactFilters } from "./contacts-filter.ts";

const network = vi.fn<typeof fetch>();
let api: WorkspaceApi;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ now: new Date("2026-03-10T01:00:00Z") });
  vi.stubGlobal("location", { origin: "https://dinghy.chat" });
  vi.stubGlobal("fetch", network);
  // The app follows the browser's history from its first import.
  vi.stubGlobal("history", { state: null });
  vi.stubGlobal("addEventListener", () => {});
  await import("./demo-api.ts");
  const { WORKSPACE_ID } = await import("./demo-story.ts");
  const { workspaceApi } = await import("./api.ts");
  api = workspaceApi(WORKSPACE_ID);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const list = (queue: Queue | null = null) =>
  api.list("open", null, null, false, { changesAfter: "0" }, queue);
/** The newest page, as a thread asks for it when it opens. */
const newest = (id: string) => api.messages(id, { before: "end" });

test("the inbox opens with people waiting, and each thread has its messages", async () => {
  const { conversations, waiting } = await list();
  expect(waiting).toBeGreaterThan(0);
  expect(conversations.length).toBeGreaterThan(0);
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
    api.helpCenter().then((one) => one.categories),
    api.helpSearches().then((one) => one.searches),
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
  const stop = new AbortController();
  try {
    const { conversations, waiting } = await list("waiting");
    const free = conversations.find((row) => row.assigneeOperatorId === null);
    expect(free?.assigneeOperatorId).toBeNull();
    const id = free?.id ?? "";
    const { me } = await import("./demo-story.ts");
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
    expect(conversation.assigneeOperatorId).toBe(me.id);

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
    vi.runOnlyPendingTimers();
  }

  const refusal = await api.deleteWorkspace("Harbor Coffee").catch((error: unknown) => error);
  const note = renderToStaticMarkup(createElement(ErrorNote, { text: failureText(refusal, {}) }));
  expect(note).toContain("This is turned off in the demo.");
  expect(note).not.toContain("bad");

  const { FailureNote } = await import("./import-fields.tsx");
  const { importFailure } = await import("./import-job.tsx");
  const message = renderToStaticMarkup(
    createElement(FailureNote, { text: importFailure(refusal) }),
  );
  expect(message).toBe(note);
});

test("deleting a live chat removes its tab without moving the others", async () => {
  const { visitors } = await api.liveVisitors();
  const id = visitors?.[0]?.visitor?.conversationId;
  expect(id).toBeTruthy();
  await api.remove(id ?? "");
  expect((await api.liveVisitors()).visitors).toEqual(visitors?.slice(1));
});

test("the contact total follows the filters and the chatted count covers all chats", async () => {
  const contacts = (filters = "") => api.contacts(filters, "lastSeen", null);
  const chatted = await contacts();
  const everyone = await contacts("hasChatted=false");
  expect(everyone.contacts.length).toBeGreaterThan(chatted.contacts.length);
  expect(chatted.contacts).toEqual(everyone.contacts.filter((one) => one.conversationCount > 0));
  const result = await contacts(
    contactFilters("everyone", "", "BLUE", "whole", { kind: "attribute", name: "plan" }),
  );
  expect(result).toMatchObject({
    total: 1,
    contacts: [{ company: "Blue Door Café" }],
    chattedTotal: chatted.contacts.length,
  });
  for (const filters of [
    contactFilters("chatted", "missing", "", "", null),
    contactFilters("everyone", "", "blue", "subscriber", null),
    contactFilters("everyone", "", "", "", { kind: "attribute", name: "missing" }),
  ])
    expect(await contacts(filters)).toMatchObject({
      total: 0,
      contacts: [],
      chattedTotal: chatted.contacts.length,
    });
});

test("editing an anonymous visitor updates their contact and chat", async () => {
  const row = (await list()).conversations.find((one) => one.visitor.userId === null);
  const id = row?.visitor.id ?? "";
  const identity = { name: "Lena", email: "lena@example.org" };
  await api.changeContact(id, identity);
  expect(await api.contact(id)).toMatchObject(identity);
  expect((await newest(row?.id ?? "")).conversation.visitor).toMatchObject(identity);
});

test("the waiting badges count only chats I can answer, including team assignments", async () => {
  const { members, me } = await import("./demo-story.ts");
  const other = [...members.values()].find((member) => member.id !== me.id);
  const { conversations } = await list("personal");
  const id = conversations[0]?.id ?? "";
  await api.assign(id, other?.id ?? null);
  const total = conversations.length - 1;
  expect((await list("personal")).conversations).toHaveLength(total);
  expect((await list()).waiting).toBe(total);
  expect((await getWaiting()).workspaces[0]?.waiting).toBe(total);
  await api.bulk([id], { action: "assign", operatorId: null });
  expect((await newest(id)).conversation.handler?.kind).toBe("team");
  expect((await list()).waiting).toBe(conversations.length);
});

test("wait order puts every wait before other chats, newest activity next", async () => {
  const waiting = (await list("waiting")).conversations;
  const { conversations } = await api.list(
    "open",
    null,
    null,
    false,
    { changesAfter: "0" },
    null,
    undefined,
    "wait",
  );
  expect(conversations.slice(0, waiting.length)).toEqual(waiting);
  const other = conversations.slice(waiting.length).map((one) => one.updatedAt);
  expect(other.length).toBeGreaterThan(0);
  expect(other).toEqual([...other].sort().reverse());
});

test("reopening restores the first unanswered message and timed snoozes expire", async () => {
  const [first, second] = (await list("waiting")).conversations;
  const id = first?.id ?? "";
  await api.setStatus(id, "closed");
  await api.setStatus(id, "open");
  expect((await list("waiting")).conversations[0]?.waitingSince).toBe(first?.waitingSince);
  await api.setSnooze(id, { until: new Date(Date.now() + 60_000).toISOString() });
  await api.setSnooze(second?.id ?? "", { until: null });
  const snoozed = await list("snoozed");
  expect(snoozed.snoozeEndsInMs).toBe(60_000);
  expect(snoozed.conversations[0]?.id).toBe(id);
  expect(snoozed.conversations.at(-1)?.id).toBe(second?.id);
  vi.advanceTimersByTime(60_000);
  expect((await newest(id)).conversation.snooze).toBeNull();
  expect((await list("waiting")).conversations[0]?.id).toBe(id);
});

test.each(["close", "snooze", "delete", "delete while typing"])(
  "a delayed visitor reply respects %s",
  async (action) => {
    const id = (await list("personal")).conversations[0]?.id ?? "";
    const stop = new AbortController();
    const notice = vi.fn();
    const change = vi.fn();
    const stream = api
      .stream(null, stop.signal, { change, notice, ready: () => {}, resync: () => {} })
      .catch(() => null);
    try {
      await api.reply(id, crypto.randomUUID(), "Thanks", undefined, false, [], undefined);
      if (action === "close") await api.setStatus(id, "closed");
      if (action === "snooze") await api.setSnooze(id, { until: null });
      if (action === "delete while typing") {
        await vi.advanceTimersByTimeAsync(2_000);
        expect(notice).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "typing", conversationId: id }),
        );
        notice.mockClear();
      }
      const deleted = action === "delete" || action === "delete while typing";
      if (deleted) await api.remove(id);
      await vi.advanceTimersByTimeAsync(10_000);
      if (deleted) {
        expect(notice).not.toHaveBeenCalled();
        expect(
          change.mock.calls.some(
            ([, kind, , fromVisitor]) => kind === "message.created" && fromVisitor,
          ),
        ).toBe(false);
        await expect(newest(id)).rejects.toMatchObject({ status: 404 });
      } else {
        expect((await newest(id)).conversation).toMatchObject({
          status: "open",
          snooze: null,
          unread: true,
        });
        expect((await list("waiting")).conversations.map((one) => one.id)).toContain(id);
      }
    } finally {
      stop.abort();
      await stream;
    }
  },
);

test("analytics counts the same seven local dates as its daily rows", async () => {
  const { threads } = await import("./demo-story.ts");
  const { started, perDay } = await api.analytics(7, "America/New_York");
  // The clocks changed on March 8. March 3 began at 05:00 UTC.
  expect(perDay[0]?.date).toBe("2026-03-03");
  expect(perDay.at(-1)?.date).toBe("2026-03-09");
  expect(started).toBe(
    threads.filter(
      (one) => one.createdAt >= Date.parse("2026-03-03T05:00:00Z") && one.createdAt <= Date.now(),
    ).length,
  );
  expect(started).toBe(perDay.reduce((sum, row) => sum + row.conversations, 0));
});
