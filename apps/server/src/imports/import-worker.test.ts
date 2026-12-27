import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { AUTH_SECRET, PUBLIC_URL } from "../../test/env.ts";
import type { ToolAnswer } from "../../test/import-tool.ts";
import {
  conversationsOnly,
  crisp,
  database,
  db,
  logger,
  owner,
  PDF,
  queued,
  routes,
  rowsOf,
  runAll,
  runner,
  store,
  team,
  tool,
  WEBSITE,
} from "../../test/imports.ts";
import { importJob, importStagedFile } from "../db/schema.ts";
import type { ObjectStore } from "../storage.ts";
import { startWorker, type Worker } from "../worker.ts";

describe("an object stored before its page commits", () => {
  const stagedKeys = async (workspaceId: string) =>
    (
      await owner
        .select({ key: importStagedFile.storageKey })
        .from(importStagedFile)
        .where(eq(importStagedFile.workspaceId, workspaceId))
    ).map((row) => row.key);

  test("is queued when its upload stores it and then fails, even on the job's last attempt", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const keys: string[] = [];
    const failing: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        await store.put(key, data, type);
        keys.push(key);
        throw new Error("The connection dropped after the upload");
      },
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runAll(runner({ store: failing }));
      await owner
        .update(importJob)
        .set({ cursor: sql`${importJob.cursor} - 'retryAt'` })
        .where(eq(importJob.id, started.id));
    }
    expect((await job(started.id)).status).toBe("failed");
    expect(keys).toHaveLength(3);
    expect(await queued(space.id)).toEqual(expect.arrayContaining(keys));
    expect(await stagedKeys(space.id)).toEqual([]);
  });

  test("a cancel during its upload leaves it to the upload, which queues it once it ends", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const seenDuringUpload: { staged: string[]; queued: string[] }[] = [];
    const slow: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        expect((await call("POST", `/imports/${started.id}/cancel`)).status).toBe(200);
        seenDuringUpload.push({
          staged: await stagedKeys(space.id),
          queued: await queued(space.id),
        });
        await store.put(key, data, type);
      },
    };
    await runAll(runner({ store: slow }));
    const [during] = seenDuringUpload;
    expect(during?.staged).toHaveLength(1);
    expect(during?.queued).toEqual([]);
    expect(await queued(space.id)).toEqual(during?.staged);
    expect(await stagedKeys(space.id)).toEqual([]);
  });

  test("a settled key a stopped worker left on a running job is deleted when its next page is claimed, and a recent one waits", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const [left, uploading] = [randomUUID(), randomUUID()].map((id) => `${space.id}/import-${id}`);
    await owner.insert(importStagedFile).values([
      {
        workspaceId: space.id,
        storageKey: left ?? "",
        jobId: started.id,
        createdAt: new Date(Date.now() - 11 * 60_000),
      },
      { workspaceId: space.id, storageKey: uploading ?? "", jobId: started.id },
    ]);
    await runAll();
    expect((await job(started.id)).status).toBe("done");
    expect(await queued(space.id)).toEqual([left]);
    expect(await stagedKeys(space.id)).toEqual([uploading]);
  });

  test("an upload that outlasts the sweep of its key deletes its object once stored", async () => {
    const { email, start } = await team();
    crisp(email);
    await start(conversationsOnly);
    const keys: string[] = [];
    const slow: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        keys.push(key);
        await owner.delete(importStagedFile).where(eq(importStagedFile.storageKey, key));
        await store.put(key, data, type);
      },
    };
    await runAll(runner({ store: slow }));
    expect(keys).toHaveLength(1);
    expect(await store.get(keys[0] ?? "")).toBeNull();
  });

  test("a worker that stopped leaves keys the sweep of ended jobs deletes once no upload can run", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    expect((await call("POST", `/imports/${started.id}/cancel`)).status).toBe(200);
    const [old, recent] = [randomUUID(), randomUUID()].map((id) => `${space.id}/import-${id}`);
    await owner.insert(importStagedFile).values([
      {
        workspaceId: space.id,
        storageKey: old ?? "",
        jobId: started.id,
        createdAt: new Date(Date.now() - 11 * 60_000),
      },
      { workspaceId: space.id, storageKey: recent ?? "", jobId: started.id },
    ]);
    await runAll();
    expect(await queued(space.id)).toEqual([old]);
    expect(await stagedKeys(space.id)).toEqual([recent]);
  });
});

describe("imports side by side", () => {
  /** Far above what a page takes, for a slow machine. */
  const WAIT = { timeout: 20_000 };
  const workers: Worker[] = [];
  const work = () => {
    const worker = startWorker({
      db: database.connect("worker").db,
      appDb: db,
      logger,
      store,
      importTransport: tool.transport,
      publicUrl: PUBLIC_URL,
      secret: AUTH_SECRET,
      pollMs: 20,
    });
    workers.push(worker);
  };
  const stopWorkers = async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  };
  /** Contacts from a file, which needs no tool. A page reads 1,000 of them. */
  const contactsFile = (rows: number) => ({
    source: "csv",
    credential: {
      contacts: `email\n${Array.from({ length: rows }, (_, n) => `c${n}@example.com`).join("\n")}`,
    },
    bring: ["contacts"],
    appUserIdsConfirmed: false,
  });

  test("an import that waits for a file holds up no other workspace's import", async () => {
    const slow = await team();
    crisp(slow.email);
    const asked = Promise.withResolvers<void>();
    const file = Promise.withResolvers<ToolAnswer>();
    routes.set("https://files.crisp.test/r.pdf", () => {
      asked.resolve();
      return file.promise;
    });
    const waiting = await slow.start(conversationsOnly);
    try {
      work();
      await asked.promise;
      const quick = await team();
      const { id } = await quick.start(contactsFile(3));
      await expect.poll(async () => (await quick.job(id)).status, WAIT).toBe("done");
      expect((await slow.job(waiting.id)).status).toBe("running");
      file.resolve({ bytes: PDF });
      await expect.poll(async () => (await slow.job(waiting.id)).status, WAIT).toBe("done");
      expect((await rowsOf(slow.space.id)).files).toBe(1);
    } finally {
      file.resolve({ bytes: PDF });
      await stopWorkers();
    }
  }, 60_000);

  test("more imports than slots take turns, so a long one does not keep a later one waiting", async () => {
    const teams = [await team(), await team(), await team()];
    const ids: string[] = [];
    for (const [index, one] of teams.entries()) {
      ids.push((await one.start(contactsFile(index === 2 ? 1 : 12_000))).id);
    }
    try {
      work();
      for (const [index, one] of teams.entries()) {
        const id = ids[index] ?? "";
        await expect.poll(async () => (await one.job(id)).status, WAIT).toBe("done");
      }
      const ended = await owner
        .select({ id: importJob.id })
        .from(importJob)
        .where(inArray(importJob.id, ids))
        .orderBy(importJob.finishedAt);
      expect(ended[0]?.id).toBe(ids[2]);
    } finally {
      await stopWorkers();
    }
  }, 90_000);

  test("an import that cannot even be claimed stops no other import", async () => {
    const broken = await team();
    const healthy = await team();
    const { id } = await broken.start(contactsFile(3));
    const other = await healthy.start(contactsFile(3));
    await owner.execute(sql`
      create function refuse_claim() returns trigger language plpgsql as $$
        begin raise exception 'refused'; end $$`);
    await owner.execute(sql`
      create trigger refuse_claim before update on import_job
        for each row when (old.id = ${sql.raw(`'${id}'`)}) execute function refuse_claim()`);
    try {
      work();
      await expect.poll(async () => (await healthy.job(other.id)).status, WAIT).toBe("done");
      expect((await broken.job(id)).status).toBe("running");
    } finally {
      await owner.execute(sql`drop function refuse_claim() cascade`);
      await expect.poll(async () => (await broken.job(id)).status, WAIT).toBe("done");
      await stopWorkers();
    }
  }, 60_000);

  test("two workers never read the same page twice", async () => {
    const one = await team();
    crisp(one.email);
    const two = await team();
    const talks = await one.start(conversationsOnly);
    const people = await two.start(contactsFile(5000));
    const seen = tool.seen.length;
    try {
      work();
      work();
      await expect.poll(async () => (await one.job(talks.id)).status, WAIT).toBe("done");
      await expect.poll(async () => (await two.job(people.id)).status, WAIT).toBe("done");
    } finally {
      await stopWorkers();
    }
    const urls = tool.seen.slice(seen).map((request) => request.url);
    const site = `https://api.crisp.chat/v1/website/${WEBSITE}`;
    expect(urls).toEqual([
      `${site}/conversations/1?per_page=20`,
      `${site}/conversation/session_aa/messages`,
      "https://files.crisp.test/r.pdf",
      `${site}/conversation/session_aa/messages?timestamp_before=1000`,
    ]);
    expect((await two.job(people.id)).counts).toEqual({ contacts: 5000 });
    expect(await rowsOf(one.space.id)).toMatchObject({ conversations: 1, messages: 4, files: 1 });
  }, 60_000);
});
