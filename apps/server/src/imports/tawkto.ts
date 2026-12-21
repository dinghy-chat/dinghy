import { Worker } from "node:worker_threads";
import { MINUTE_MS } from "../time.ts";
import {
  type ImportSource,
  type Preview,
  RetryLater,
  SourceError,
  type SourcePage,
} from "./source.ts";
import { TawkCredential } from "./tawkto-export.ts";
import type { ImportKind, SourceCursor } from "./types.ts";
import { tooMuch } from "./zip.ts";

/** Room for the largest export's text and its parsed chats. Past it, only the thread ends. */
const WORKER_HEAP_MB = 768;
const WORKER_TIMEOUT_MS = MINUTE_MS;
/**
 * How long a parsed export waits for its import's next page. Pages come seconds apart. One with
 * many files takes longer, and its next page reads the export again, once.
 */
const HOLD_MS = MINUTE_MS;
/** When a page asks again after it found another import's export in the thread. */
const BUSY_RETRY_MS = 30_000;

export type ExportQuestion =
  | { kind: "check" }
  | { kind: "page"; cursor: SourceCursor | null; bring: ReadonlySet<ImportKind> };
export type ExportAnswer = { preview: Preview } | { page: SourcePage } | { refused: string };

/** The thread that holds one parsed export, between the questions about it. */
let reader: { exports: string; worker: Worker; idle?: NodeJS.Timeout } | null = null;

function closeReader() {
  clearTimeout(reader?.idle);
  void reader?.worker.terminate();
  reader = null;
}

function ask(worker: Worker, question: ExportQuestion): Promise<ExportAnswer> {
  let settle = () => {};
  return new Promise<ExportAnswer>((resolve, reject) => {
    const failed = (error: Error & { code?: string }) =>
      reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? tooMuch() : error);
    const stopped = () => reject(new Error("The export's reader stopped without an answer"));
    const timer = setTimeout(() => reject(tooMuch()), WORKER_TIMEOUT_MS);
    worker.once("message", resolve).once("error", failed).once("exit", stopped);
    settle = () => {
      clearTimeout(timer);
      worker.off("message", resolve).off("error", failed).off("exit", stopped);
      // A thread that only waits must not keep the process from ending.
      worker.unref();
    };
    worker.ref();
    worker.postMessage(question);
  }).finally(() => settle());
}

/**
 * Asks the thread that holds this export, or starts it. One export at a time in this process,
 * because each can take WORKER_HEAP_MB. A page of another import waits for the thread, or two
 * imports would each read their export again for every page. A check is a person waiting, so it
 * takes the thread for a reading of its own, and an import that held it reads its export once
 * more. Only a page keeps the thread, so checks cannot hold it from an import that waits.
 */
async function answerFrom(
  credential: TawkCredential,
  question: ExportQuestion,
): Promise<ExportAnswer> {
  if (question.kind === "check" || reader?.exports !== credential.exports) {
    if (reader !== null && question.kind === "page") {
      throw new RetryLater(new Date(Date.now() + BUSY_RETRY_MS));
    }
    closeReader();
    const worker = new Worker(new URL("./tawkto-worker.ts", import.meta.url), {
      workerData: credential,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    // Each question handles its own failure. This one keeps a failure between two questions from
    // ending the process, and a thread that ended holds nothing.
    worker.on("error", () => {});
    worker.once("exit", () => {
      if (reader?.worker === worker) closeReader();
    });
    reader = { exports: credential.exports, worker };
  }
  const held = reader;
  if (held === null) throw new Error("The export has no reader");
  clearTimeout(held.idle);
  try {
    const answer = await ask(held.worker, question);
    // Only an import with pages left asks again.
    if ("page" in answer && answer.page.next !== null) {
      held.idle = setTimeout(closeReader, HOLD_MS).unref();
    } else closeReader();
    return answer;
  } catch (error) {
    closeReader();
    throw error;
  }
}

let turn: Promise<unknown> = Promise.resolve();

/**
 * Reads the export in a thread. Unzipping and parsing up to 100 MB takes a second or more, and in
 * the main thread every other request of the server would wait for it.
 */
async function readExport(credential: TawkCredential, question: ExportQuestion) {
  const run = turn.then(() => answerFrom(credential, question));
  turn = run.catch(() => undefined);
  const answer = await run;
  if ("refused" in answer) throw new SourceError(answer.refused);
  return answer;
}

/**
 * tawk.to's Inbox export: ZIP files of JSON chats, read in the chat shape tawk.to documents for its
 * REST API. Visitors, chats with their messages, whispers as notes and files, and tags as labels.
 * The files travel as the credential, so they are sealed and deleted with it.
 */
export const tawktoSource: ImportSource<TawkCredential> = {
  credential: TawkCredential,
  account: () => "file",
  api: () => null,
  async check(credential) {
    const answer = await readExport(credential, { kind: "check" });
    if (!("preview" in answer)) throw new Error("The export's reader gave no preview");
    return answer.preview;
  },
  async page({ cursor, credential, bring }) {
    const answer = await readExport(credential, { kind: "page", cursor, bring });
    if (!("page" in answer)) throw new Error("The export's reader gave no page");
    return answer.page;
  },
};
