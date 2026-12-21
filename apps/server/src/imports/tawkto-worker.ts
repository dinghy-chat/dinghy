import { parentPort, workerData } from "node:worker_threads";
import { SourceError } from "./source.ts";
import type { ExportAnswer, ExportTask } from "./tawkto.ts";
import { checkExport, exportPage } from "./tawkto-export.ts";

function answer(task: ExportTask): ExportAnswer {
  try {
    return task.kind === "check"
      ? { preview: checkExport(task.credential) }
      : { page: exportPage(task) };
  } catch (error) {
    if (error instanceof SourceError) return { refused: error.message };
    throw error;
  }
}

parentPort?.postMessage(answer(workerData as ExportTask));
