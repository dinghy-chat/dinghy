import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  ALL,
  app,
  auth,
  conversationsOnly,
  crisp,
  crispKey,
  fullCrisp,
  owner,
  PDF,
  queued,
  routes,
  rowsOf,
  runAll,
  runner,
  store,
  tawkBody,
  tawkExport,
  team,
  tool,
  WEBSITE,
} from "../../test/imports.ts";
import { signedInOperator } from "../../test/operators.ts";
import { asOperator } from "../../test/requests.ts";
import {
  importedContact,
  importedFile,
  importedMessage,
  importJob,
  importStagedFile,
  label,
  savedReply,
  workspace,
} from "../db/schema.ts";
import { NO_LIMITS } from "../limits.ts";
import { runImportPage } from "./runner.ts";

describe("an import from a file", () => {
  test("Check counts, the worker writes contacts and saved replies, and the files are not kept", async () => {
    const { space, call, start, job } = await team();
    const contacts =
      "email,name,user_id,plan\njo@example.com,Jo,u-1,pro\nann@example.com,Ann,,\n,,";
    const savedReplies = "shortcut,text\nrefund,Refunds take 5 days\nbad shortcut!,x";
    const credential = { contacts, savedReplies };
    const checked = await call("POST", "/imports/check", { source: "csv", credential });
    expect(await checked.json()).toEqual({
      counts: { contacts: 2, savedReplies: 2 },
      sampleAppUserIds: ["u-1"],
      teammates: [],
    });
    const before = await rowsOf(space.id);
    const started = await start({
      source: "csv",
      credential,
      bring: ["contacts", "savedReplies"],
      appUserIdsConfirmed: false,
    });
    expect(JSON.stringify(started)).not.toContain("jo@example.com");
    await runAll();
    const done = await job(started.id);
    expect(done).toMatchObject({ status: "done", counts: { contacts: 2, savedReplies: 1 } });
    expect(done.skipped).toEqual([{ name: "bad-shortcut!", reason: "shortcut_invalid" }]);
    const [row] = await owner.select().from(importJob).where(eq(importJob.id, started.id));
    expect(row?.secret).toBeNull();
    const people = await owner
      .select()
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(people.map((one) => [one.email, one.appUserId, one.attributes])).toEqual(
      expect.arrayContaining([
        ["jo@example.com", null, { plan: "pro" }],
        ["ann@example.com", null, {}],
      ]),
    );
    const replies = await owner
      .select()
      .from(savedReply)
      .where(eq(savedReply.workspaceId, space.id));
    expect(replies.map((one) => one.shortcut)).toEqual(["refund"]);
    const after = await rowsOf(space.id);
    expect([after.visitors, after.liveMessages, after.events]).toEqual([
      before.visitors,
      before.liveMessages,
      before.events,
    ]);

    const again = await start({
      source: "csv",
      credential,
      bring: ["contacts", "savedReplies"],
      appUserIdsConfirmed: true,
    });
    await runAll();
    expect(await job(again.id)).toEqual(
      expect.objectContaining({
        status: "done",
        counts: {},
      }),
    );
    const [jo] = await owner
      .select()
      .from(importedContact)
      .where(
        and(eq(importedContact.workspaceId, space.id), eq(importedContact.email, "jo@example.com")),
      );
    expect(jo?.appUserId).toBe("u-1");
  });

  test("only owners and admins import, one job runs at a time, and a bad file is refused", async () => {
    const { space, call, start } = await team();
    const member = await signedInOperator({
      app,
      auth,
      owner,
      workspaceId: space.id,
      role: "member",
    });

    const credential = { contacts: "email\na@b.co" };
    const asMember = await asOperator(
      app,
      member.cookie,
      "POST",
      `/v1/operator/workspaces/${space.id}/imports/check`,
      { source: "csv", credential },
    );
    expect(asMember.status).toBe(403);
    const refused = await call("POST", "/imports/check", {
      source: "csv",
      credential: { contacts: "name\nJo" },
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "source_refused" } });
    const body = { source: "csv", credential, bring: ["contacts"], appUserIdsConfirmed: false };
    await start(body);
    const second = await call("POST", "/imports", body);
    expect(second.status).toBe(409);
    await runAll();
    expect((await call("POST", "/imports", body)).status).toBe(201);
    await runAll();
  });
});

describe("an import from Crisp", () => {
  test("brings the thread with its teammate, note and file, and Import again adds only what is new", async () => {
    const { space, boss, email, start, job, call } = await team();
    crisp(email);
    const checked = (await (
      await call("POST", "/imports/check", { source: "crisp", credential: crispKey() })
    ).json()) as { teammates: { operatorId: string | null }[] };
    expect(checked.teammates[0]?.operatorId).toBe(boss.id);
    const first = await start(fullCrisp);
    await runAll();
    expect(await job(first.id)).toMatchObject({
      status: "done",
      counts: { contacts: 1, conversations: 1, labels: 1, messages: 4, files: 1 },
    });
    const thread = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id))
      .orderBy(importedMessage.position);
    expect(thread.map((one) => [one.side, one.note, one.body, one.operatorId !== null])).toEqual([
      ["visitor", false, "Where is my refund?", false],
      ["teammate", false, "On its way.", true],
      ["teammate", true, "Refunded in Stripe", true],
      ["visitor", false, "", false],
    ]);
    const [file] = await owner
      .select()
      .from(importedFile)
      .where(eq(importedFile.workspaceId, space.id));
    expect(file).toMatchObject({ name: "receipt.pdf", byteSize: PDF.byteLength });
    expect(await store.get(file?.storageKey ?? "")).not.toBeNull();
    const labels = await owner.select().from(label).where(eq(label.workspaceId, space.id));
    expect(labels.map((one) => one.name)).toEqual(["vip"]);
    expect(
      tool.seen.some(
        (one) => one.url.startsWith("https://files.crisp.test") && one.headers.authorization,
      ),
    ).toBe(false);

    crisp(email, WEBSITE, [
      {
        type: "text",
        from: "user",
        origin: "chat",
        content: "Thanks!",
        timestamp: 5_000,
        fingerprint: 5_000,
      },
    ]);
    const again = await start(fullCrisp);
    await runAll();
    expect(await job(again.id)).toEqual(
      expect.objectContaining({
        status: "done",
        counts: { messages: 1 },
      }),
    );
    expect((await rowsOf(space.id)).messages).toBe(5);
  });

  test("two Crisp websites with the same session IDs keep separate threads", async () => {
    const { space, email, start } = await team();
    const other = "11111111-2222-4333-8444-555555555555";
    for (const websiteId of [WEBSITE, other]) {
      crisp(email, websiteId);
      await start({
        source: "crisp",
        credential: crispKey(websiteId),
        bring: ALL,
        appUserIdsConfirmed: false,
      });
      await runAll();
    }
    expect(await rowsOf(space.id)).toMatchObject({ conversations: 2, messages: 8, files: 2 });
  });

  test("Check reports an unreachable tool and gives the requested retry time", async () => {
    const { call } = await team();
    const url = `https://api.crisp.chat/v1/website/${WEBSITE}/operators/list`;
    const check = () => call("POST", "/imports/check", { source: "crisp", credential: crispKey() });
    routes.set(url, () => {
      throw new Error("ENOTFOUND");
    });
    const unreachable = await check();
    expect(unreachable.status).toBe(422);
    expect(await unreachable.json()).toMatchObject({
      error: {
        code: "source_refused",
        message: expect.stringContaining("could not reach api.crisp.chat"),
      },
    });
    const deadline = new Date(Date.now() + 1_800_000);
    deadline.setMilliseconds(0);
    routes.set(url, { status: 429, retryAfter: deadline.toUTCString() });
    const limited = await check();
    expect(limited.status).toBe(422);
    expect(await limited.json()).toMatchObject({
      error: { code: "source_refused", message: expect.stringContaining(deadline.toISOString()) },
    });
  });

  test("a rate limit waits for Retry-After, and three failures in a row end with the tool's words", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const people = `https://api.crisp.chat/v1/website/${WEBSITE}/people/profiles/1?per_page=50`;
    routes.set(people, { status: 429, retryAfter: "3600" });
    const limited = await start(fullCrisp);
    await runAll();
    const waiting = await job(limited.id);
    expect(waiting.status).toBe("running");
    expect(Date.parse(waiting.retryAt ?? "")).toBeGreaterThan(Date.now() + 3_500_000);

    routes.set(people, { status: 500, json: { reason: "server_error" } });
    for (let failures = 0; failures < 3; failures += 1) {
      await owner
        .update(importJob)
        .set({ cursor: sql`${importJob.cursor} - 'retryAt'` })
        .where(eq(importJob.id, limited.id));
      await runAll();
    }
    expect(await job(limited.id)).toMatchObject({
      status: "failed",
      error: "api.crisp.chat answered 500: server_error",
    });
  });

  test("a cancel during a fetch drops the page and queues its files, and Import again finishes", async () => {
    const { space, email, start, job, call } = await team();
    crisp(email);
    let id = "";
    routes.set("https://files.crisp.test/r.pdf", async () => {
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
      return { bytes: PDF };
    });
    id = (await start(conversationsOnly)).id;
    await runAll();
    const cancelled = await job(id);
    expect(cancelled.status).toBe("cancelled");
    expect((await rowsOf(space.id)).files).toBe(0);
    expect(await queued(space.id)).toHaveLength(1);

    crisp(email);
    const again = await start(conversationsOnly);
    await runAll();
    expect((await job(again.id)).status).toBe("done");
    expect(await rowsOf(space.id)).toMatchObject({ messages: 4, files: 1 });
  });

  test("a full plan skips files, and a write that fails queues only the files it staged", async () => {
    const { space, email, start, job, call } = await team();
    crisp(email);
    const full = await start(conversationsOnly);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect(await job(full.id)).toMatchObject({
      status: "done",
      skipped: [{ name: "receipt.pdf", reason: "storage_full" }],
    });
    // Refused before it was stored, so there is nothing to delete.
    expect(await queued(space.id)).toHaveLength(0);

    await owner.delete(importedMessage).where(eq(importedMessage.workspaceId, space.id));
    const failing = await start(conversationsOnly);
    let asked = 0;
    const broken = runner({
      limits: {
        ...NO_LIMITS,
        // Yes before the file is stored, then a failure in the page's write.
        mayStore: async () => {
          asked += 1;
          if (asked === 2) throw new Error("The database went away");
          return true;
        },
      },
    });
    try {
      await runAll(broken);
      const [row] = await owner.select().from(importJob).where(eq(importJob.id, failing.id));
      expect(row?.cursor.failures).toBe(1);
      expect(await queued(space.id)).toHaveLength(1);
      expect((await rowsOf(space.id)).files).toBe(0);
    } finally {
      // Its retry would take a worker slot when a later test stalls the same file.
      expect((await call("POST", `/imports/${failing.id}/cancel`)).status).toBe(200);
    }
  });

  test("a message with very many files brings 50, lists the others, and Import again brings them", async () => {
    const { space, start, job } = await team();
    const [exports] = tawkExport(60);
    const { id } = await start(tawkBody(exports));
    await runAll();
    const done = await job(id);
    expect(done).toMatchObject({ status: "done", counts: { files: 50 } });
    expect(done.skipped).toHaveLength(10);
    expect(done.skipped[0]).toEqual({ name: "50.pdf", reason: "too_many_files" });
    expect((await rowsOf(space.id)).files).toBe(50);

    const again = await start(tawkBody(exports));
    await runAll();
    expect(await job(again.id)).toMatchObject({
      status: "done",
      counts: { files: 10 },
      skipped: [],
    });
    expect((await rowsOf(space.id)).files).toBe(60);
  });

  test("Import again brings the files far down a long list, 50 at a time", async () => {
    const { space, start, job } = await team();
    const [exports] = tawkExport(510);
    for (let run = 0; run < 10; run += 1) {
      await start(tawkBody(exports));
      await runAll();
    }
    expect((await rowsOf(space.id)).files).toBe(500);
    const last = await start(tawkBody(exports));
    await runAll();
    expect(await job(last.id)).toMatchObject({
      status: "done",
      counts: { files: 10 },
      skipped: [],
    });
    expect((await rowsOf(space.id)).files).toBe(510);
  }, 60_000);

  test("a cancel stops the downloads that are left on the page", async () => {
    const { start, job, call } = await team();
    const [exports, urls] = tawkExport(5);
    let id = "";
    routes.set(urls[1] ?? "", async () => {
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
      return { bytes: PDF };
    });
    id = (await start(tawkBody(exports))).id;
    await runAll();
    expect((await job(id)).status).toBe("cancelled");
    expect(tool.seen.filter((one) => urls.includes(one.url)).map((one) => one.url)).toEqual(
      urls.slice(0, 2),
    );
  });

  test("a suspended workspace ends its job and keeps nothing it fetched", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    await runAll();
    await owner.update(workspace).set({ suspendedAt: null }).where(eq(workspace.id, space.id));
    expect(await job(started.id)).toMatchObject({ status: "failed", error: "workspace_closed" });
    expect((await rowsOf(space.id)).messages).toBe(0);
  });

  test("a cancellation during the staged file sweep survives an unreadable key", async () => {
    const { space, email, start, call, job } = await team();
    crisp(email);
    const { id } = await start(fullCrisp);
    const key = `${space.id}/import-${randomUUID()}`;
    await owner
      .insert(importStagedFile)
      .values({ workspaceId: space.id, jobId: id, storageKey: key, createdAt: new Date(0) });
    let work: Promise<boolean> | undefined;
    await owner.transaction(async (tx) => {
      // Hold the sweep between the claim and the credential read.
      await tx
        .select()
        .from(importStagedFile)
        .where(eq(importStagedFile.storageKey, key))
        .for("update");
      work = runImportPage(runner({ authSecret: "another-secret-with-at-least-32-characters" }), {
        workspaceId: space.id,
        jobId: id,
      });
      await expect
        .poll(async () => {
          const [row] = await owner
            .select({ until: importJob.claimedUntil })
            .from(importJob)
            .where(eq(importJob.id, id));
          return row?.until;
        })
        .toBeInstanceOf(Date);
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
    });
    expect(await work).toBe(true);
    expect(await job(id)).toMatchObject({ status: "cancelled", error: null });
  });

  test("a key sealed under another AUTH_SECRET ends the job without a request", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const started = await start(fullCrisp);
    const requests = tool.seen.length;
    await runAll(runner({ authSecret: "another-secret-with-at-least-32-characters" }));
    expect(await job(started.id)).toMatchObject({ status: "failed", error: "key_unreadable" });
    expect(tool.seen.length).toBe(requests);
  });
});
