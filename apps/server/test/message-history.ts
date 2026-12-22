import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  type ForwardPosition,
  mergeMessages,
  readMessageChanges,
} from "../../operator/src/message-history.ts";
import type { App } from "../src/app.ts";
import { type Database, type Transaction, withWorkspace } from "../src/db/tenant.ts";
import { listConversationMessages } from "../src/message-history.ts";
import type { NewWorkspace } from "../src/workspaces.ts";
import { asOperator } from "./requests.ts";
import { visitorStarts } from "./visitors.ts";

interface Quote {
  id: string | null;
  authorName: string | null;
  fromVisitor: boolean;
  text: string;
  hasImage: boolean;
  image: { url: string; width: number; height: number } | null;
}
export interface Line {
  id: string;
  seq: string;
  body: string | null;
  fromVisitor: boolean;
  replyTo: Quote | null;
  editedAt?: string | null;
  deleted: boolean;
  readAt?: string | null;
  via?: string | null;
  attachment: unknown;
}

interface HistoryFixture {
  app: App;
  db: Database;
  space: NewWorkspace;
  other: NewWorkspace;
  ana: { cookie: string };
  widget(token: string, method: string, path: string, body?: unknown): Response | Promise<Response>;
  thread(conversationId: string): string;
  reply(
    cookie: string,
    conversationId: string,
    body: string,
    replyToMessageId?: string,
  ): Promise<Line>;
  operatorLines(conversationId: string): Promise<Line[]>;
  widgetLines(token: string, after?: string): Promise<{ messages: Line[]; cursor: string }>;
}

/** Shares the app and operator sessions with the message action tests. */
export function testMessageHistory(fixture: () => HistoryFixture) {
  test.each(["before=end", "changesAfter=0"])(
    "operator history from %s keeps edits, quotes and deletions in order across a retry and restore",
    async (start) => {
      const { app, space, ana, reply, thread, operatorLines } = fixture();
      const { conversationId } = await visitorStarts(app, space.publicKey, "Question");
      const original = await reply(ana.cookie, conversationId, "Six");
      const quote = await reply(ana.cookie, conversationId, "On Fridays", original.id);
      const path = thread(conversationId);
      type Page = { messages: Line[]; hasMore: boolean; sync: { cursor: string; resync: boolean } };
      const get = async (query: string) => {
        const response = await asOperator(app, ana.cookie, "GET", `${path}?${query}`);
        expect(response.status).toBe(200);
        return (await response.json()) as Page;
      };
      const initial = await get(start);
      let lines = initial.messages;
      let cursor = initial.sync.cursor;
      const read = (position: ForwardPosition) => get(`limit=1&${new URLSearchParams(position)}`);
      const take = (page: Page, reset: boolean) => {
        lines = mergeMessages(reset ? [] : lines, page.messages);
        cursor = page.sync.cursor;
      };

      // The edit and the updated quote arrive on separate pages. Resume after the edit.
      const target = `${path}/${original.id}`;
      expect((await asOperator(app, ana.cookie, "PATCH", target, { body: "Seven" })).status).toBe(
        200,
      );
      const interrupted = async (position: ForwardPosition) => {
        if (cursor !== initial.sync.cursor) throw new Error("Offline");
        return read(position);
      };
      await expect(readMessageChanges(cursor, interrupted, take)).rejects.toThrow("Offline");
      expect(lines[1]?.body).toBe("Seven");
      await readMessageChanges(cursor, read, take);
      expect(lines[2]).toMatchObject({ id: quote.id, replyTo: { text: "Seven" } });

      expect((await asOperator(app, ana.cookie, "DELETE", target)).status).toBe(200);
      await readMessageChanges(cursor, read, take);
      expect(lines).toMatchObject([
        { body: "Question" },
        { id: original.id, deleted: true, body: null },
        { id: quote.id, replyTo: { id: null, text: "" } },
      ]);

      // The generation may be stale, or unknown if the newest page came from an older server.
      const restored = await operatorLines(conversationId);
      for (const old of ["999999999.999999999999999999", "0"]) {
        lines = [...lines, { ...quote, id: "absent-from-backup" }];
        await readMessageChanges(old, read, take);
        expect(lines).toEqual(restored);
      }
    },
  );

  describe("a reply with a quote", () => {
    test("an operator quotes a visitor's message, and both sides show the quote", async () => {
      const { app, space, ana, reply, operatorLines, widgetLines } = fixture();
      const { token, conversationId, first } = await visitorStarts(
        app,
        space.publicKey,
        "Do you have a **yearly** plan? See [pricing](https://example.com/p)",
      );
      const sent = await reply(ana.cookie, conversationId, "Yes.", first.id);
      const quote = {
        id: first.id,
        authorName: null,
        fromVisitor: true,
        text: "Do you have a yearly plan? See pricing",
        hasImage: false,
        image: null,
      };
      expect(sent.replyTo).toEqual(quote);
      expect((await operatorLines(conversationId)).at(-1)?.replyTo).toEqual(quote);
      expect((await widgetLines(token)).messages.at(-1)?.replyTo).toEqual(quote);
    });

    test("a visitor quotes a reply: the operator sees the full name, the visitor the first name", async () => {
      const { app, space, ana, reply, widget, operatorLines, widgetLines } = fixture();
      const { token, conversationId } = await visitorStarts(app, space.publicKey, "Hello");
      const answer = await reply(ana.cookie, conversationId, "x".repeat(300));
      const response = await widget(token, "POST", "messages", {
        clientId: randomUUID(),
        body: "Thanks",
        replyToMessageId: answer.id,
      });
      expect(response.status).toBe(201);
      // The whole message, however long.
      const text = "x".repeat(300);
      expect((await operatorLines(conversationId)).at(-1)?.replyTo).toMatchObject({
        id: answer.id,
        authorName: "Ana Lee",
        text,
      });
      expect((await widgetLines(token)).messages.at(-1)?.replyTo).toMatchObject({
        authorName: "Ana",
        text,
      });
    });

    test("a quote from another conversation, another workspace or a status line is refused", async () => {
      const { app, space, other, ana, operatorLines, widget, thread } = fixture();
      const mine = await visitorStarts(app, space.publicKey, "Mine");
      const elsewhere = await visitorStarts(app, space.publicKey, "Elsewhere");
      const theirs = await visitorStarts(app, other.publicKey, "Theirs");
      await asOperator(
        app,
        ana.cookie,
        "PATCH",
        `/v1/operator/workspaces/${space.id}/conversations/${mine.conversationId}`,
        {
          status: "closed",
        },
      );
      await asOperator(
        app,
        ana.cookie,
        "PATCH",
        `/v1/operator/workspaces/${space.id}/conversations/${mine.conversationId}`,
        {
          status: "open",
        },
      );
      const status = (await operatorLines(mine.conversationId)).at(-1);
      for (const quoted of [elsewhere.first.id, theirs.first.id, status?.id ?? "", randomUUID()]) {
        const response = await asOperator(app, ana.cookie, "POST", thread(mine.conversationId), {
          clientId: randomUUID(),
          body: "No",
          replyToMessageId: quoted,
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "invalid_reply_to" } });
      }
      const fromWidget = await widget(mine.token, "POST", "messages", {
        clientId: randomUUID(),
        body: "No",
        replyToMessageId: elsewhere.first.id,
      });
      expect(fromWidget.status).toBe(400);
      expect(await fromWidget.json()).toMatchObject({ error: { code: "invalid_reply_to" } });
    });

    test("a deleted quoted message leaves the quote with no ID", async () => {
      const { app, space, ana, reply, thread, operatorLines, widgetLines } = fixture();
      const { token, conversationId, first } = await visitorStarts(
        app,
        space.publicKey,
        "My card is 4242 4242 4242 4242",
      );
      const quoting = await reply(ana.cookie, conversationId, "Please never send that.", first.id);
      const { cursor } = await widgetLines(token);
      const removed = await asOperator(
        app,
        ana.cookie,
        "DELETE",
        `${thread(conversationId)}/${first.id}`,
      );
      expect(removed.status).toBe(200);
      const deleted = { id: null, fromVisitor: true, text: "", hasImage: false, image: null };
      expect((await operatorLines(conversationId)).at(-1)?.replyTo).toMatchObject(deleted);
      // An open chat gets the reply that quotes it again, with its new quote, after the delete.
      const live = await widgetLines(token, cursor);
      expect(live.messages.map((line) => [line.id, line.replyTo?.id ?? null])).toEqual([
        [first.id, null],
        [quoting.id, null],
      ]);
      expect(live.messages[1]?.replyTo).toMatchObject(deleted);
      // The widget's history comes in change order, so the delete sends the quoted row last.
      const widgetReply = (await widgetLines(token)).messages.find((line) => line.replyTo !== null);
      expect(widgetReply?.replyTo).toMatchObject(deleted);
      // The whole number, as a random ID can hold "4242".
      expect(JSON.stringify(await operatorLines(conversationId))).not.toContain("4242 4242");
    });

    test("a list reads every quote in its one statement", async () => {
      const { app, db, space, ana, reply } = fixture();
      const { conversationId, first } = await visitorStarts(app, space.publicKey, "One");
      for (let n = 0; n < 3; n += 1)
        await reply(ana.cookie, conversationId, `Answer ${n}`, first.id);
      let statements = 0;
      const page = await withWorkspace(db, space.id, (tx) => {
        const counted = new Proxy(tx, {
          get(target, name, receiver) {
            if (name === "select" || name === "execute") statements += 1;
            const value = Reflect.get(target, name, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as Transaction;
        return listConversationMessages(counted, space.id, conversationId, { after: 0n }, 100);
      });
      expect(statements).toBe(1);
      expect(page.messages.filter((line) => line.replyTo?.id === first.id)).toHaveLength(3);
    });
  });
}
