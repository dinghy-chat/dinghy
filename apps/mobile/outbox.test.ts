import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { forgetLeftWorkspaces, forgetOperator, openLocalCache } from "./local-cache";
import { openReplyQueue, tuneDatabase, waitingWorkspaces } from "./reply-queue";

const scope = { origin: "https://operator.example", workspaceId: "support", operatorId: "kim" };

const draft = (body: string, removedLinks: string[] = []) => ({ body, removedLinks });

const phone = (db: DatabaseSync) => ({
  execSync: (sql: string) => db.exec(sql),
  runSync: (sql: string, ...args: (string | null)[]) => db.prepare(sql).run(...args),
  getAllSync: <T>(sql: string, ...args: (string | null)[]) => db.prepare(sql).all(...args) as T[],
});

const queue = (db: DatabaseSync, account = scope) => openReplyQueue(phone(db), account, randomUUID);

test("a lost acknowledgement and app restart retry the stored reply with its original ID", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dinghy-outbox-"));
  const path = join(directory, "outbox.db");
  let db = new DatabaseSync(path);
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("Your invoice is ready."));
    const reply = outbox.enqueue("conversation", "Your invoice is ready.", "message-to-quote");
    const committed = new Set<string>();
    await expect(
      outbox.deliver(reply, async (record) => {
        committed.add(record.clientId);
        throw new Error("connection closed before acknowledgement");
      }),
    ).rejects.toThrow("acknowledgement");
    db.close();
    db = new DatabaseSync(path);
    const restored = queue(db);
    expect(restored.list()).toEqual([reply]);
    expect(reply.replyToMessageId).toBe("message-to-quote");
    expect(restored.getDraft("conversation").body).toBe("");
    const post = vi.fn(async (record: typeof reply) => {
      committed.add(record.clientId);
    });
    await Promise.all([restored.deliver(reply, post), restored.deliver(reply, post)]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(committed.size).toBe(1);
    expect(restored.list()).toEqual([]);
  } finally {
    db.close();
    rmSync(directory, { recursive: true });
  }
});

test("another operator, workspace or instance cannot see or deliver the reply", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const reply = queue(db).enqueue("conversation", "Account-specific message");
    const post = vi.fn(async () => {});
    for (const account of [
      { ...scope, operatorId: "jo" },
      { ...scope, workspaceId: "sales" },
      { ...scope, origin: "https://team.example" },
    ]) {
      const other = queue(db, account);
      expect(other.list()).toEqual([]);
      await other.deliver(reply, post);
      other.discard(reply);
    }
    expect(post).not.toHaveBeenCalled();
    expect(queue(db).list("conversation")).toEqual([reply]);
    expect(queue(db).discard(reply)).toBe(true);
    expect(queue(db).list()).toEqual([]);
  } finally {
    db.close();
  }
});

test("an unsent draft and its removed cards survive remount, scoped to the conversation and account", () => {
  const directory = mkdtempSync(join(tmpdir(), "dinghy-draft-"));
  const path = join(directory, "outbox.db");
  let db = new DatabaseSync(path);
  try {
    const removed = ["https://docs.example/reset"];
    queue(db).saveDraft("conversation", draft("See https://docs.example/reset", removed));
    db.close();
    db = new DatabaseSync(path);

    expect(queue(db).getDraft("conversation")).toEqual(
      draft("See https://docs.example/reset", removed),
    );
    expect(queue(db).getDraft("other-conversation").body).toBe("");
    for (const account of [
      { ...scope, operatorId: "jo" },
      { ...scope, workspaceId: "sales" },
      { ...scope, origin: "https://team.example" },
    ]) {
      expect(queue(db, account).getDraft("conversation").body).toBe("");
    }
  } finally {
    db.close();
    rmSync(directory, { recursive: true });
  }
});

test("enqueue stores the reply and clears its draft in one transaction", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("Draft reply"));

    const reply = outbox.enqueue("conversation", "Draft reply");

    expect(outbox.list()).toEqual([reply]);
    expect(outbox.getDraft("conversation").body).toBe("");
  } finally {
    db.close();
  }
});

test("a reply typed in an alert leaves the draft in the reply box alone", () => {
  const db = new DatabaseSync(":memory:");
  const outbox = queue(db);
  outbox.saveDraft("conversation", draft("A longer answer"));
  const reply = outbox.enqueueFromAlert("conversation", "On it");
  expect(outbox.list()).toEqual([reply]);
  expect(outbox.getDraft("conversation").body).toBe("A longer answer");
});

test("a failed enqueue rolls back without losing the draft", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("Do not lose this"));
    db.exec(`CREATE TRIGGER reject_draft_delete
      BEFORE DELETE ON public_reply_draft
      BEGIN
        SELECT RAISE(ABORT, 'simulated clear failure');
      END`);

    expect(() => outbox.enqueue("conversation", "Do not lose this")).toThrow(
      "simulated clear failure",
    );
    expect(outbox.getDraft("conversation").body).toBe("Do not lose this");
    expect(outbox.list()).toEqual([]);
  } finally {
    db.close();
  }
});

test("a new edit after enqueue becomes the next durable draft", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("First reply"));
    outbox.enqueue("conversation", "First reply");

    outbox.saveDraft("conversation", draft("Follow-up written while delivery finishes"));

    expect(outbox.getDraft("conversation").body).toBe("Follow-up written while delivery finishes");
  } finally {
    db.close();
  }
});

test("clearing a draft is durable", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("Temporary text"));
    outbox.saveDraft("conversation", draft(""));

    expect(queue(db).getDraft("conversation").body).toBe("");
  } finally {
    db.close();
  }
});

test("a failed draft update keeps the last durable text", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    outbox.saveDraft("conversation", draft("Last durable text"));
    db.exec(`CREATE TRIGGER reject_draft_update
      BEFORE UPDATE ON public_reply_draft
      BEGIN
        SELECT RAISE(ABORT, 'simulated storage failure');
      END`);

    expect(() =>
      outbox.saveDraft("conversation", draft("Text still visible in the composer")),
    ).toThrow("simulated storage failure");
    expect(outbox.getDraft("conversation").body).toBe("Last durable text");
  } finally {
    db.close();
  }
});

test("an existing outbox adds the reply relation and the card without losing queued messages", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE pending_reply (
      sequence INTEGER PRIMARY KEY,
      account TEXT NOT NULL,
      conversationId TEXT NOT NULL,
      clientId TEXT NOT NULL UNIQUE,
      body TEXT NOT NULL
    )`);
    const account = JSON.stringify([scope.origin, scope.workspaceId, scope.operatorId]);
    db.prepare(
      "INSERT INTO pending_reply (account, conversationId, clientId, body) VALUES (?, ?, ?, ?)",
    ).run(account, "conversation", "old-client", "Already queued");

    expect(queue(db).list()).toEqual([
      {
        conversationId: "conversation",
        clientId: "old-client",
        body: "Already queued",
        replyToMessageId: null,
        linkPreview: null,
        deliveryIssue: null,
      },
    ]);
  } finally {
    db.close();
  }
});

test("a reply's link card survives a restart and goes with the retry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dinghy-outbox-"));
  const path = join(directory, "outbox.db");
  let db = new DatabaseSync(path);
  try {
    const card = {
      url: "https://docs.example/reset",
      title: "Reset your password",
      image: { data: "data:image/webp;base64,AAAA", width: 112, height: 112 },
      token: "signed",
    };
    const reply = queue(db).enqueue("conversation", "See https://docs.example/reset", null, card);
    db.close();
    db = new DatabaseSync(path);
    const restored = queue(db);
    expect(restored.list()).toEqual([{ ...reply, linkPreview: card }]);
    const post = vi.fn(async (_record: typeof reply) => {});
    await restored.deliver(reply, post);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ linkPreview: card }));
  } finally {
    db.close();
    rmSync(directory, { recursive: true });
  }
});

test("a draft saved before removed cards were kept opens with none", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE public_reply_draft (
    account TEXT NOT NULL,
    conversationId TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (account, conversationId)
  )`);
  db.prepare("INSERT INTO public_reply_draft VALUES (?, ?, ?)").run(
    JSON.stringify([scope.origin, scope.workspaceId, scope.operatorId]),
    "conversation",
    "Older text",
  );
  expect(queue(db).getDraft("conversation")).toEqual(draft("Older text"));
});

test("a reply that needs manual attention keeps that state when the app reopens", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const outbox = queue(db);
    const reply = outbox.enqueue("conversation", "Check this reply");
    const next = outbox.enqueue("conversation", "This one can send automatically");
    outbox.setDeliveryIssue(reply, "retry");

    expect(queue(db).list()).toEqual([{ ...reply, deliveryIssue: "retry" }, next]);
    outbox.setDeliveryIssue(reply, null);
    expect(queue(db).list()).toEqual([reply, next]);
  } finally {
    db.close();
  }
});

test("a draft's write does not wait for the disk, and a queued reply's does", () => {
  const directory = mkdtempSync(join(tmpdir(), "dinghy-outbox-"));
  const db = new DatabaseSync(join(directory, "outbox.db"));
  try {
    tuneDatabase(phone(db));
    const outbox = queue(db);
    const level = () => db.prepare("PRAGMA synchronous").get() as { synchronous: number };
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(level().synchronous).toBe(1);
    const ran = vi.spyOn(db, "exec");
    outbox.enqueue("conversation", "Kept");
    expect(ran.mock.calls[0]).toEqual(["PRAGMA synchronous = FULL"]);
    expect(level().synchronous).toBe(1);
  } finally {
    db.close();
    rmSync(directory, { recursive: true });
  }
});

test("signing out deletes the operator's replies, drafts and cache in every workspace, and nobody else's", () => {
  const db = new DatabaseSync(":memory:");
  const accounts = {
    support: scope,
    sales: { ...scope, workspaceId: "sales" },
    other: { ...scope, operatorId: "ben" },
  };
  const left = (account: typeof scope) => ({
    pending: queue(db, account).list().length,
    draft: queue(db, account).getDraft("chat").body,
    inbox: openLocalCache(phone(db), account).inbox(),
  });
  for (const account of Object.values(accounts)) {
    queue(db, account).enqueue("chat", "Unsent");
    queue(db, account).saveDraft("chat", draft("Half"));
    openLocalCache(phone(db), account).saveInbox({ rows: 1 });
  }
  const kept = { pending: 1, draft: "Half", inbox: { rows: 1 } };
  const none = { pending: 0, draft: "", inbox: null };

  // Leaving one workspace takes only its rows.
  expect(forgetLeftWorkspaces(phone(db), scope, ["support", "new"])).toBe(true);
  expect(forgetLeftWorkspaces(phone(db), scope, ["support", "new"])).toBe(false);
  expect(left(accounts.sales)).toEqual(none);
  expect(left(accounts.support)).toEqual(kept);
  expect(left(accounts.other)).toEqual(kept);

  // A session that ended by itself keeps what the operator wrote.
  forgetOperator(phone(db), scope, { keepsReplies: true });
  expect(left(accounts.support)).toEqual({ ...kept, inbox: null });
  expect(left(accounts.other)).toEqual(kept);

  forgetOperator(phone(db), scope, { keepsReplies: false });
  expect(left(accounts.support)).toEqual(none);
  expect(left(accounts.sales)).toEqual(none);
  expect(left(accounts.other)).toEqual(kept);
});

test("the queue knows after a restart which workspaces have replies to send", () => {
  const db = new DatabaseSync(":memory:");
  const sales = { ...scope, workspaceId: "sales" };
  queue(db).enqueue("chat", "Waits");
  queue(db, sales).enqueueFromAlert("chat", "Waits too");
  queue(db, { ...scope, operatorId: "ben" }).enqueue("chat", "Not Kim's");
  expect(waitingWorkspaces(phone(db), scope).sort()).toEqual(["sales", "support"]);
  // One that the server refused waits for the operator, not for the connection.
  for (const reply of queue(db, sales).list()) queue(db, sales).setDeliveryIssue(reply, "rejected");
  expect(waitingWorkspaces(phone(db), scope)).toEqual(["support"]);
});

test("the cache keeps the twenty threads opened last, and drops one the server refuses", () => {
  vi.useFakeTimers();
  try {
    const cache = openLocalCache(phone(new DatabaseSync(":memory:")), scope);
    cache.saveInbox({ rows: 1 });
    for (let n = 0; n < 22; n += 1) {
      vi.setSystemTime(n * 1000);
      cache.saveThread(`chat-${n}`, { n });
    }
    expect(cache.thread("chat-1")).toBeNull();
    expect(cache.thread("chat-2")).toEqual({ n: 2 });
    expect(cache.inbox()).toEqual({ rows: 1 });
    cache.dropThread("chat-21");
    expect(cache.thread("chat-21")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
