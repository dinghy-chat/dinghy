import { Worker } from "node:worker_threads";
import { MINUTE_MS } from "../time.ts";
import { type ImportSource, type Preview, SourceError, type SourcePage } from "./source.ts";
import { TawkCredential } from "./tawkto-export.ts";
import type { ImportKind, SourceCursor } from "./types.ts";
import { tooMuch } from "./zip.ts";

/** Room for the largest export's text and its parsed chats. Past it, only the thread ends. */
const WORKER_HEAP_MB = 768;
const WORKER_TIMEOUT_MS = MINUTE_MS;

export type ExportTask =
  | { kind: "check"; credential: TawkCredential }
  | {
      kind: "page";
      credential: TawkCredential;
      cursor: SourceCursor | null;
      bring: ReadonlySet<ImportKind>;
    };
export type ExportAnswer = { preview: Preview } | { page: SourcePage } | { refused: string };

function runWorker(task: ExportTask): Promise<ExportAnswer> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./tawkto-worker.ts", import.meta.url), {
      workerData: task,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    const timer = setTimeout(() => {
      reject(tooMuch());
      void worker.terminate();
    }, WORKER_TIMEOUT_MS);
    worker.once("message", resolve);
    worker.once("error", (error: Error & { code?: string }) =>
      reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? tooMuch() : error),
    );
    worker.once("exit", () => {
      clearTimeout(timer);
      // Changes nothing after an answer.
      reject(new Error("The export's reader stopped without an answer"));
    });
  });
}

// One export at a time in this process, because each can take WORKER_HEAP_MB.
let turn: Promise<unknown> = Promise.resolve();

/**
 * Reads the export in a thread. Unzipping and parsing up to 100 MB takes a second or more, and in
 * the main thread every other request of the server would wait for it.
 */
async function readExport(task: ExportTask) {
  const run = turn.then(() => runWorker(task));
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
    const answer = await readExport({ kind: "check", credential });
    if (!("preview" in answer)) throw new Error("The export's reader gave no preview");
    return answer.preview;
  },
  async page({ cursor, credential, bring }) {
    const answer = await readExport({ kind: "page", cursor, credential, bring });
    if (!("page" in answer)) throw new Error("The export's reader gave no page");
    return answer.page;
  },
};
