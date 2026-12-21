import { parentPort, workerData } from "node:worker_threads";
import { SourceError } from "./source.ts";
import type { ExportAnswer, ExportQuestion } from "./tawkto.ts";
import {
  checkExport,
  exportPage,
  readChats,
  type TawkChat,
  type TawkCredential,
} from "./tawkto-export.ts";

// Parsed at the first question and kept for the next ones, so an import's pages read the export once.
let chats: TawkChat[] | undefined;

function answer(question: ExportQuestion): ExportAnswer {
  try {
    chats ??= readChats(workerData as TawkCredential);
    return question.kind === "check"
      ? { preview: checkExport(chats) }
      : { page: exportPage(chats, question) };
  } catch (error) {
    if (error instanceof SourceError) return { refused: error.message };
    throw error;
  }
}

parentPort?.on("message", (question: ExportQuestion) => parentPort?.postMessage(answer(question)));
