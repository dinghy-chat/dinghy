// Prints bench.sh results side by side. With no labels, it prints every run in the file.
// Usage: node apps/server/load/bench-report.ts [label ...]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Run {
  label: string;
  sha: string;
  assets: Record<string, { bytes: number; revalidateBytes: number; cache: string }>;
  idle: { streams: number; streamsOpenMs: number; valkeyCommandsPerSecond: number };
  steady: {
    rate: number;
    deliveryMs: { p50: number | null; p99: number | null };
    sqlStatementsPerMessage: number;
  };
  saturated: {
    rate: number;
    sentPerSecond: number;
    deliveryMs: { p50: number | null; p99: number | null };
  };
  // Runs before the fan-out and noisy neighbour steps have neither.
  operatorFanout?: {
    operators: number;
    operatorConversationsLeftOut?: number;
    operatorDeliveryMs: { p50: number | null; p99: number | null };
  } | null;
  noisyNeighbour?: {
    quiet: {
      streamsOpen?: number;
      sent: number;
      delivered?: number;
      deliveryMs: { p50: number | null; p99: number | null };
    };
    noisy: { sentPerSecond: number };
  } | null;
}

const file = fileURLToPath(new URL("../../../.dev/bench/results.jsonl", import.meta.url));
const runs = readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Run);
const labels = process.argv.slice(2);
// The latest run of each label.
const chosen =
  labels.length === 0
    ? runs
    : labels.map((label) => {
        const run = runs.findLast((candidate) => candidate.label === label);
        if (run === undefined) throw new Error(`No run labelled ${label}`);
        return run;
      });

const rows: [string, (run: Run) => string | number | null][] = [
  ["commit", (run) => run.sha],
  ["idle Valkey commands/s", (run) => run.idle.valkeyCommandsPerSecond],
  ["streams open (ms)", (run) => run.idle.streamsOpenMs],
  ["SQL statements per message", (run) => run.steady.sqlStatementsPerMessage],
  ["steady delivery p50 (ms)", (run) => run.steady.deliveryMs.p50],
  ["steady delivery p99 (ms)", (run) => run.steady.deliveryMs.p99],
  ["saturated sends/s", (run) => run.saturated.sentPerSecond],
  ["saturated delivery p50 (ms)", (run) => run.saturated.deliveryMs.p50],
  ["saturated delivery p99 (ms)", (run) => run.saturated.deliveryMs.p99],
  ["operator streams", (run) => run.operatorFanout?.operators ?? null],
  [
    "operator conversations left out",
    (run) => run.operatorFanout?.operatorConversationsLeftOut ?? null,
  ],
  ["operator delivery p50 (ms)", (run) => run.operatorFanout?.operatorDeliveryMs.p50 ?? null],
  ["operator delivery p99 (ms)", (run) => run.operatorFanout?.operatorDeliveryMs.p99 ?? null],
  ["noisy neighbour sends/s", (run) => run.noisyNeighbour?.noisy.sentPerSecond ?? null],
  // A quiet result from fewer streams than it asked for, or with lost messages, shows here.
  ["quiet streams open", (run) => run.noisyNeighbour?.quiet.streamsOpen ?? null],
  [
    "quiet delivered / sent",
    (run) =>
      run.noisyNeighbour === undefined || run.noisyNeighbour === null
        ? null
        : `${run.noisyNeighbour.quiet.delivered ?? "?"} / ${run.noisyNeighbour.quiet.sent}`,
  ],
  ["quiet delivery p50 (ms)", (run) => run.noisyNeighbour?.quiet.deliveryMs.p50 ?? null],
  ["quiet delivery p99 (ms)", (run) => run.noisyNeighbour?.quiet.deliveryMs.p99 ?? null],
  ...Object.keys(chosen[0]?.assets ?? {}).flatMap(
    (path): [string, (run: Run) => string | number | null][] => [
      [`${path} bytes`, (run) => run.assets[path]?.bytes ?? null],
      [`${path} revalidate bytes`, (run) => run.assets[path]?.revalidateBytes ?? null],
    ],
  ),
];
const table = [
  ["metric", ...chosen.map((run) => run.label)],
  ...rows.map(([name, read]) => [name, ...chosen.map((run) => String(read(run) ?? ""))]),
];
const widths =
  table[0]?.map((_, column) => Math.max(...table.map((row) => row[column]?.length ?? 0))) ?? [];
for (const row of table)
  console.log(row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  "));
