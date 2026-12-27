import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { NODE_COMPILE_CACHE } from "./env.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/** Run chat with just the settings supplied by the test. */
export function runCli(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, NODE_COMPILE_CACHE, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
