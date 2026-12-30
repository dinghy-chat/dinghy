import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { importedFile, importJob, importStagedFile, storageDeletion } from "../db/schema.ts";
import {
  type Database,
  type Transaction,
  withWorkspace,
  workspaceAccess,
  writable,
} from "../db/tenant.ts";
import { allowedFileName, FILE_TYPE } from "../files.ts";
import { lockHelpCenter } from "../help/center.ts";
import { checkImage, keepImage } from "../help/images.ts";
import { decodeEntities } from "../html-entities.ts";
import type { Limits } from "../limits.ts";
import type { ObjectStore } from "../storage.ts";
import { MINUTE_MS } from "../time.ts";
import { createTurns } from "../turns.ts";
import { imageFormat, MAX_BYTES, MAX_FILE_BYTES, processImage } from "../uploads.ts";
import { imageSource, imageUrlsIn, knownImages } from "./help-writer.ts";
import { sourceHttp, type Transport } from "./http.ts";
import { openCredential } from "./secret.ts";
import {
  type Imported,
  type ImportedFileRef,
  RetryLater,
  SourceError,
  type SourcePage,
} from "./source.ts";
import { sourceOf } from "./sources.ts";
import type { ImportCounts, ImportCursor, Skipped, SourceCursor } from "./types.ts";
import { type JobScope, knownFiles, type StagedFile, skippedEntry, writePage } from "./writer.ts";

/** A worker holds a job this long while it fetches a page, which may hold many files. */
const CLAIM_MS = 10 * MINUTE_MS;
/** What one page may bring, so one job cannot hold a slot that every workspace's imports share. */
const FILES_PER_MESSAGE_MAX = 50;
/** How many of one message's files a lookup asks about at once. */
const FILES_PER_LOOKUP = 200;
const FILES_PER_PAGE_MAX = 200;
const FILE_BYTES_PER_PAGE_MAX = 200 * 1024 * 1024;
/** Well under CLAIM_MS, as a download that started just before it still has to end. */
const PAGE_FILES_MS = 4 * MINUTE_MS;
/** Three failures in a row on one page end the job with the tool's message. */
const MAX_FAILURES = 3;
const RETRY_BASE_MS = 30_000;
/** The summary lists at most this many distinct skipped things. */
const SKIPPED_MAX = 200;
const SKIPPED_NAME_MAX = 200;
/** A tool's error is shown up to this length, which the workspace export also allows. */
const ERROR_MAX = 1000;

export interface ImportRunner {
  /** The app's role, which reads and writes jobs and archive rows under the tenant policies. */
  db: Database;
  /** The worker's role, which may call only `import_jobs_due()` on jobs. */
  finder: Database;
  store: ObjectStore | undefined;
  limits: Limits;
  authSecret: string;
  logger: Logger;
  /** Where requests go. Tests replace it, because the tools are on the internet. */
  transport?: Transport | undefined;
}

interface Claimed extends JobScope {
  id: string;
  cursor: ImportCursor;
  secret: Uint8Array | null;
}

const jobRow = (workspaceId: string, jobId: string) =>
  and(eq(importJob.workspaceId, workspaceId), eq(importJob.id, jobId));

/** The same source position, so a page fetched from it may be written. */
const samePosition = (a: SourceCursor | null | undefined, b: SourceCursor | null | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const due = sql`(${importJob.cursor}->>'retryAt' is null or (${importJob.cursor}->>'retryAt')::timestamptz <= now())`;

/** Takes a due job for CLAIM_MS and commits, so no transaction stays open during the fetch. */
async function claim(db: Database, workspaceId: string, jobId: string): Promise<Claimed | null> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(importJob)
      .where(
        and(
          jobRow(workspaceId, jobId),
          eq(importJob.status, "running"),
          or(isNull(importJob.claimedUntil), lt(importJob.claimedUntil, sql`now()`)),
          due,
        ),
      )
      .for("update", { skipLocked: true });
    if (row === undefined) return null;
    await tx
      .update(importJob)
      .set({ claimedUntil: sql`now() + ${CLAIM_MS}::float8 * interval '1 millisecond'` })
      .where(jobRow(workspaceId, jobId));
    return {
      id: row.id,
      workspaceId,
      source: row.source,
      sourceAccount: row.sourceAccount,
      options: row.options,
      cursor: row.cursor,
      secret: row.secret,
    };
  });
}

/** Ends a job: its credential goes, whatever the outcome. */
export const endedJob = (status: "done" | "failed" | "cancelled", error: string | null = null) => ({
  status,
  error: error?.slice(0, ERROR_MAX) ?? null,
  secret: null,
  claimedUntil: null,
  finishedAt: sql`now()`,
});

/** Queues stored objects for the worker's deletions, in the caller's transaction. */
export async function queueDeletions(tx: Transaction, workspaceId: string, keys: string[]) {
  if (keys.length > 0) {
    await tx
      .insert(storageDeletion)
      .values(keys.map((storageKey) => ({ workspaceId, storageKey })));
  }
}

/** The keys of stored objects that no imported file row holds. */
async function withoutRows(tx: Transaction, workspaceId: string, keys: string[]) {
  if (keys.length === 0) return [];
  const kept = await tx
    .select({ storageKey: importedFile.storageKey })
    .from(importedFile)
    .where(and(eq(importedFile.workspaceId, workspaceId), inArray(importedFile.storageKey, keys)));
  const keptKeys = new Set(kept.map((row) => row.storageKey));
  return keys.filter((key) => !keptKeys.has(key));
}

/**
 * Queues the objects a job staged for a page that never committed, such as one a stopped worker
 * left. A worker still writing that page then finds its rows gone and drops the page.
 */
async function sweepStaged(tx: Transaction, workspaceId: string, which: SQL | undefined) {
  const left = await tx
    .delete(importStagedFile)
    .where(and(eq(importStagedFile.workspaceId, workspaceId), which))
    .returning({ storageKey: importStagedFile.storageKey });
  const keys = left.map((row) => row.storageKey);
  await queueDeletions(tx, workspaceId, await withoutRows(tx, workspaceId, keys));
}

const aClaimAgo = sql`now() - ${CLAIM_MS}::float8 * interval '1 millisecond'`;
/** Staged keys older than a claim, whose upload ended even if its worker never came back. */
const settled = sql`${importStagedFile.createdAt} < ${aClaimAgo}`;

/** The staged objects of ended jobs, which no next page will sweep. True when it found some. */
export async function sweepEndedJobs(runner: ImportRunner, limit: number): Promise<boolean> {
  const found = await runner.finder.execute<{ workspace_id: string; job_id: string }>(
    sql`select workspace_id, job_id from import_staged_ended(${aClaimAgo}, ${limit})`,
  );
  for (const row of found.rows) {
    await withWorkspace(runner.db, row.workspace_id, (tx) =>
      sweepStaged(tx, row.workspace_id, and(eq(importStagedFile.jobId, row.job_id), settled)),
    );
  }
  return found.rows.length > 0;
}

/** A sweep took this key's staged row, so no page will keep its object. */
async function isSwept(runner: ImportRunner, workspaceId: string, storageKey: string) {
  const [row] = await withWorkspace(runner.db, workspaceId, (tx) =>
    tx
      .select({ storageKey: importStagedFile.storageKey })
      .from(importStagedFile)
      .where(
        and(
          eq(importStagedFile.workspaceId, workspaceId),
          eq(importStagedFile.storageKey, storageKey),
        ),
      ),
  );
  return row === undefined;
}

/** Takes the staged rows of these keys. False when one is gone, because a sweep queued it. */
async function takeStaged(tx: Transaction, workspaceId: string, keys: string[]) {
  if (keys.length === 0) return true;
  const taken = await tx
    .delete(importStagedFile)
    .where(
      and(
        eq(importStagedFile.workspaceId, workspaceId),
        inArray(importStagedFile.storageKey, keys),
      ),
    )
    .returning({ storageKey: importStagedFile.storageKey });
  return taken.length === keys.length;
}

/** A failed page waits and is tried again, until MAX_FAILURES in a row end the job. */
async function recordFailure(runner: ImportRunner, job: Claimed, error: unknown) {
  const message = error instanceof SourceError ? error.message : "write_failed";
  if (!(error instanceof SourceError) && !(error instanceof RetryLater)) {
    runner.logger.warn({ err: error, importJobId: job.id }, "an import page failed");
  }
  await withWorkspace(runner.db, job.workspaceId, async (tx) => {
    const [row] = await tx
      .select({ status: importJob.status, cursor: importJob.cursor })
      .from(importJob)
      .where(jobRow(job.workspaceId, job.id))
      .for("update");
    if (row?.status !== "running" || !samePosition(row.cursor.at, job.cursor.at)) return;
    if (error instanceof RetryLater) {
      const cursor = { ...row.cursor, retryAt: error.at.toISOString() };
      await tx
        .update(importJob)
        .set({ cursor, claimedUntil: null })
        .where(jobRow(job.workspaceId, job.id));
      return;
    }
    const failures = (row.cursor.failures ?? 0) + 1;
    if (failures >= MAX_FAILURES) {
      await tx
        .update(importJob)
        .set(endedJob("failed", message))
        .where(jobRow(job.workspaceId, job.id));
      return;
    }
    const retryAt = new Date(Date.now() + RETRY_BASE_MS * failures).toISOString();
    await tx
      .update(importJob)
      .set({ cursor: { ...row.cursor, failures, retryAt }, claimedUntil: null })
      .where(jobRow(job.workspaceId, job.id));
  });
}

// One imported image decodes at a time, however many imports run, so they leave the CPU to the chats.
const inTurn = createTurns();

/** One file as an upload stores it: an image encoded again, a file of an allowed type as it came. */
async function checkedFile(bytes: Uint8Array, name: string) {
  if (imageFormat(bytes) !== null) {
    if (bytes.byteLength > MAX_BYTES) return null;
    const image = await inTurn(() => processImage(bytes));
    return typeof image === "string"
      ? null
      : { data: image.data, contentType: image.contentType, name: null };
  }
  const allowed = allowedFileName(name, bytes);
  return allowed === null ? null : { data: bytes, contentType: FILE_TYPE, name: allowed };
}

/** One row for each name and reason, so a reason a tool repeats on every page is listed once. */
const uniqueSkips = (rows: Skipped[]) => [
  ...new Map(rows.map((row) => [`${row.reason}\n${row.name}`, row])).values(),
];

type Download = (url: string, maxBytes: number) => Promise<Uint8Array>;

/** Whether the job still runs, so a cancel stops a page between two files. */
async function isRunning(runner: ImportRunner, job: Claimed): Promise<boolean> {
  const [row] = await withWorkspace(runner.db, job.workspaceId, (tx) =>
    tx.select({ status: importJob.status }).from(importJob).where(jobRow(job.workspaceId, job.id)),
  );
  return row?.status === "running";
}

/**
 * Downloads, checks and stores the page's files that are not in yet, before the write. A file that
 * cannot come, or that is past what one page may bring, is skipped and listed, and the next Import
 * again tries it again. Each key is recorded
 * under the workspace and goes into `stored` before its upload, so a failed upload that stored the
 * object anyway is queued too, and a stopped worker's keys are swept later.
 */
async function stageFiles(
  runner: ImportRunner,
  job: Claimed,
  items: Imported[],
  download: Download,
  stored: StagedFile[],
): Promise<Skipped[]> {
  const { store } = runner;
  const messages = items.filter(
    (item): item is Extract<Imported, { kind: "message" }> =>
      item.kind === "message" && item.files.length > 0,
  );
  if (store === undefined || messages.length === 0) return [];
  const lookup = (files: ImportedFileRef[]) =>
    withWorkspace(runner.db, job.workspaceId, (tx) =>
      knownFiles(
        tx,
        job,
        files.map((ref) => ref.sourceId),
      ),
    );
  const known = await lookup(messages.flatMap(({ files }) => files.slice(0, FILES_PER_LOOKUP)));
  const skipped: Skipped[] = [];
  const refs: { ref: ImportedFileRef; messageSourceId: string }[] = [];
  for (const { files, sourceId: messageSourceId } of messages) {
    // The limit counts only the files that are not in yet, so Import again brings the next ones.
    let missing = files.slice(0, FILES_PER_LOOKUP).filter((ref) => !known.has(ref.sourceId));
    const wanted = FILES_PER_MESSAGE_MAX + SKIPPED_MAX - skipped.length;
    // A longer list is read on until it gave the files to bring and the rest of the skipped list.
    // Only files that are in already make that take longer, and earlier imports stored those.
    for (
      let at = FILES_PER_LOOKUP;
      missing.length < wanted && at < files.length;
      at += FILES_PER_LOOKUP
    ) {
      const more = files.slice(at, at + FILES_PER_LOOKUP);
      const alsoKnown = await lookup(more);
      missing = missing.concat(more.filter((ref) => !alsoKnown.has(ref.sourceId)));
    }
    for (const ref of missing.slice(FILES_PER_MESSAGE_MAX)) {
      if (skipped.length === SKIPPED_MAX) break;
      skipped.push(skippedEntry(ref.name, "too_many_files"));
    }
    for (const ref of missing.slice(0, FILES_PER_MESSAGE_MAX)) refs.push({ ref, messageSourceId });
  }
  const deadline = Date.now() + PAGE_FILES_MS;
  let tried = 0;
  let storedBytes = 0;
  for (const { ref, messageSourceId } of refs) {
    if (
      tried === FILES_PER_PAGE_MAX ||
      storedBytes >= FILE_BYTES_PER_PAGE_MAX ||
      Date.now() > deadline
    ) {
      skipped.push(skippedEntry(ref.name, "too_many_files"));
      continue;
    }
    if (!(await isRunning(runner, job))) return skipped;
    tried += 1;
    const bytes = await download(ref.url, MAX_FILE_BYTES).catch(() => null);
    const checked = bytes === null ? null : await checkedFile(bytes, ref.name);
    if (checked === null) {
      skipped.push(
        skippedEntry(ref.name, bytes === null ? "file_unavailable" : "file_not_allowed"),
      );
      continue;
    }
    const byteSize = checked.data.byteLength;
    const storageKey = `${job.workspaceId}/import-${randomUUID()}`;
    const fits = await withWorkspace(runner.db, job.workspaceId, async (tx) => {
      // The page's earlier files have no row yet, so they count here.
      if (!(await runner.limits.mayStore(tx, job.workspaceId, storedBytes + byteSize))) {
        return false;
      }
      await tx
        .insert(importStagedFile)
        .values({ workspaceId: job.workspaceId, storageKey, jobId: job.id });
      return true;
    });
    if (!fits) {
      skipped.push(skippedEntry(ref.name, "storage_full"));
      continue;
    }
    storedBytes += byteSize;
    stored.push({
      ref,
      messageSourceId,
      storageKey,
      contentType: checked.contentType,
      byteSize,
      name: checked.name,
    });
    await store.put(storageKey, checked.data, checked.contentType);
    // A sweep that took the key during a slow upload may have deleted the object before it existed.
    if (await isSwept(runner, job.workspaceId, storageKey)) await store.delete(storageKey);
  }
  return skipped;
}

/**
 * Stores the images of the page's help articles before the write, and answers their IDs by the
 * address each came from. An image is kept as soon as it is here, so a page that runs again finds it.
 * One that cannot come stays at its old address, and the next Import again tries it again.
 */
async function storeHelpImages(
  runner: ImportRunner,
  job: Claimed,
  items: Imported[],
  download: Download,
): Promise<{ images: Map<string, string>; skipped: Skipped[] }> {
  const { store } = runner;
  const skipped: Skipped[] = [];
  const urls = [
    ...new Set(
      items.flatMap((item) => (item.kind === "helpArticle" ? imageUrlsIn(item.body) : [])),
    ),
  ];
  if (store === undefined || urls.length === 0) return { images: new Map(), skipped };
  const images = await withWorkspace(runner.db, job.workspaceId, (tx) =>
    knownImages(tx, job.workspaceId, urls),
  );
  const deadline = Date.now() + PAGE_FILES_MS;
  let tried = 0;
  for (const url of urls) {
    if (images.has(url)) continue;
    const name = url.slice(0, SKIPPED_NAME_MAX);
    if (tried === FILES_PER_PAGE_MAX || Date.now() > deadline) {
      skipped.push(skippedEntry(name, "too_many_files"));
      continue;
    }
    if (!(await isRunning(runner, job))) break;
    tried += 1;
    // An address in Markdown may hold characters that a request cannot, such as an entity.
    const bytes = await download(decodeEntities(url), MAX_BYTES).catch(() => null);
    const checked = bytes === null ? null : await inTurn(() => checkImage(bytes));
    if (checked === null || typeof checked === "string") {
      skipped.push(skippedEntry(name, checked === null ? "file_unavailable" : "file_not_allowed"));
      continue;
    }
    const source = imageSource(url);
    const kept = await keepImage(runner.db, store, runner.limits, job.workspaceId, checked, source);
    if (kept === null) {
      skipped.push(skippedEntry(name, "storage_full"));
      continue;
    }
    images.set(url, kept.id);
    // Another article or language may show the same image, with a signature of its own.
    for (const other of urls) {
      if (source !== null && imageSource(other) === source) images.set(other, kept.id);
    }
  }
  return { images, skipped };
}

const added = (counts: ImportCounts, more: ImportCounts): ImportCounts => {
  const sum: ImportCounts = { ...counts };
  for (const [kind, value] of Object.entries(more) as [keyof ImportCounts, number][]) {
    sum[kind] = (sum[kind] ?? 0) + value;
  }
  return sum;
};

/**
 * Writes the page in one short transaction, only while the job still runs at the position it was
 * fetched from and the workspace takes writes. Otherwise the page goes and its files are queued.
 */
async function commitPage(
  runner: ImportRunner,
  job: Claimed,
  page: SourcePage,
  staged: StagedFile[],
  images: Map<string, string>,
  fileSkips: Skipped[],
) {
  const { workspaceId } = job;
  const isHelp = page.items.some((item) => item.kind.startsWith("help"));
  await withWorkspace(runner.db, workspaceId, async (tx) => {
    if (isHelp) await lockHelpCenter(tx, workspaceId);
    await tx.execute(sql`select 1 from workspace where id = ${workspaceId} for share`);
    const access = await workspaceAccess(tx, workspaceId);
    const [row] = await tx
      .select()
      .from(importJob)
      .where(jobRow(workspaceId, job.id))
      .for("update", { skipLocked: true });
    const keys = staged.map((file) => file.storageKey);
    const isStillStaged = await takeStaged(tx, workspaceId, keys);
    if (
      row?.status !== "running" ||
      !samePosition(row.cursor.at, job.cursor.at) ||
      !isStillStaged
    ) {
      await queueDeletions(tx, workspaceId, keys);
      return;
    }
    if (!writable(access)) {
      await queueDeletions(tx, workspaceId, keys);
      await tx
        .update(importJob)
        .set(endedJob("failed", "workspace_closed"))
        .where(jobRow(workspaceId, job.id));
      return;
    }
    const written = await writePage(tx, job, page.items, staged, runner.limits, images);
    await queueDeletions(tx, workspaceId, written.unused);
    const skipped = uniqueSkips([...row.skipped, ...fileSkips, ...written.skipped]).slice(
      0,
      SKIPPED_MAX,
    );
    await tx
      .update(importJob)
      .set({
        cursor: { at: page.next },
        counts: added(row.counts, written.counts),
        skipped,
        claimedUntil: null,
        ...(page.next === null && endedJob("done")),
      })
      .where(jobRow(workspaceId, job.id));
  });
}

/**
 * After a write or an upload that failed, its reply may have been lost after a commit that worked.
 * Only the objects with no row are queued, so a committed file is never deleted.
 */
async function releaseStaged(runner: ImportRunner, workspaceId: string, staged: StagedFile[]) {
  if (staged.length === 0) return;
  const keys = staged.map((file) => file.storageKey);
  await withWorkspace(runner.db, workspaceId, async (tx) => {
    await takeStaged(tx, workspaceId, keys);
    await queueDeletions(tx, workspaceId, await withoutRows(tx, workspaceId, keys));
  });
}

export interface DueImport {
  workspaceId: string;
  jobId: string;
}

/** The due jobs that no worker holds, oldest first. A workspace runs one job at a time. */
export async function dueImports(runner: ImportRunner, limit: number): Promise<DueImport[]> {
  const found = await runner.finder.execute<{ workspace_id: string; id: string }>(
    sql`select workspace_id, id from import_jobs_due(${limit})`,
  );
  return found.rows.map((row) => ({ workspaceId: row.workspace_id, jobId: row.id }));
}

/**
 * One page of one job. True when it found the job due. The claim decides that again, so two workers
 * that found the same job never run it together.
 */
export async function runImportPage(
  runner: ImportRunner,
  { workspaceId, jobId }: DueImport,
): Promise<boolean> {
  const job = await claim(runner.db, workspaceId, jobId);
  if (job === null) return false;
  await withWorkspace(runner.db, workspaceId, (tx) =>
    sweepStaged(tx, workspaceId, and(eq(importStagedFile.jobId, jobId), settled)),
  );
  const source = sourceOf(job.source);
  const opened = job.secret === null ? null : openCredential(runner.authSecret, job.id, job.secret);
  const credential = source?.credential.safeParse(opened);
  if (source === undefined || credential === undefined || !credential.success) {
    await withWorkspace(runner.db, workspaceId, (tx) =>
      tx
        .update(importJob)
        .set(endedJob("failed", "key_unreadable"))
        .where(
          and(
            jobRow(workspaceId, jobId),
            eq(importJob.status, "running"),
            eq(importJob.cursor, job.cursor),
          ),
        ),
    );
    return true;
  }
  const staged: StagedFile[] = [];
  try {
    const http = await sourceHttp(source, credential.data, runner.transport);
    const page = await source.page({
      cursor: job.cursor.at ?? null,
      credential: credential.data,
      bring: new Set(job.options.bring),
      http,
    });
    const fileSkips = await stageFiles(runner, job, page.items, http.file, staged);
    const help = await storeHelpImages(runner, job, page.items, http.file);
    await commitPage(runner, job, page, staged, help.images, [...fileSkips, ...help.skipped]);
  } catch (error) {
    await releaseStaged(runner, workspaceId, staged);
    await recordFailure(runner, job, error);
  }
  return true;
}
